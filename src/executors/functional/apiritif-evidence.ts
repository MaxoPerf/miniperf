import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {Readable} from 'node:stream';
import {StringDecoder} from 'node:string_decoder';
import type {LifecycleContext} from '@maxoperf/miniperf-sdk';
import {emitFailedExchange, type ExchangeScope} from '../load/failed-exchange.js';
import {pythonEvidenceFields} from '../load/python-evidence.js';

export const apiritifPlugin = 'miniperf_apiritif_capture';
const hook = pythonEvidenceFields + String.raw`
import functools
import json
import os
import sys
import threading
import time

def pytest_configure(config):
    # The plugin only exists in a selected capture worker. Close the private descriptor on exec.
    os.set_inheritable(3, False)
    output = os.fdopen(3, 'wb', closefd=False)
    lock = threading.Lock()
    def write(event):
        data = (json.dumps(event, ensure_ascii=True) + '\n').encode('ascii')
        if len(data) <= 2 * 1024 * 1024:
            with lock:
                try:
                    output.write(data)
                    output.flush()
                except OSError:
                    pass  # The host may have shut down first.
    try:
        from requests.sessions import Session
        from requests.exceptions import RequestException
    except ImportError:
        write({'unavailable': 'requests is not installed'})
        return
    original = Session.send
    active = threading.local()

    def capture(prepared, response, error, streamed):
        # Apiritif's request address is the native request label, even across redirects.
        label = None
        auto_assert = False
        frame = sys._getframe()
        while frame:
            if frame.f_globals.get('__name__') == 'apiritif.http' and frame.f_code.co_name == 'request':
                if label is None:
                    label = frame.f_locals.get('address')
                target = frame.f_locals.get('self')
                auto_assert = auto_assert or getattr(target, '_auto_assert_ok', False)
            frame = frame.f_back
        status = response.status_code if response is not None else None
        if error is not None:
            code = '999' if label else ''
            message = str(error).split('\n',1)[0]
        else:
            code = str(status)
            message = ("Request to %s didn't succeed (%s)" % (response.url, status)) if auto_assert else str(response.reason or '')
        if PRIVATE_RUNTIME_VALUES:
            # Generated runtime bindings can occupy arbitrary substrings or be echoed in a response.
            # Only the owning generated case and non-payload transport metadata are safe to publish.
            write(dict(timestamp=time.time_ns()//1000000, label='test_generated::test_requests', method=str(prepared.method),
                       url=None, code=code, status=status, message=('HTTP '+code if status is not None else 'Transport failure'),
                       requestHeaders={}, responseHeaders={}, requestBody=None, responseBody=None))
            return
        # Access the existing cache only. A streaming caller owns the response stream.
        cached = None if streamed or response is None else getattr(response, '_content', None)
        write(dict(timestamp=time.time_ns()//1000000, label=str(label or prepared.url), method=str(prepared.method),
                   url=str(prepared.url), code=code, message=message[:4096], status=status,
                   requestHeaders=_headers(prepared.headers), requestBody=_body(prepared.body),
                   responseHeaders=_headers(response.headers if response is not None else {}), responseBody=_body(cached)))
    def observe(*args):
        try:
            capture(*args)
        except Exception:
            if not getattr(active, 'warned', False):
                active.warned = True
                write({'unavailable': 'exchange metadata unreadable'})

    @functools.wraps(original)
    def send(self, request, **kwargs):
        if getattr(active, 'sending', False):
            return original(self, request, **kwargs)
        active.sending = True
        try:
            try:
                response = original(self, request, **kwargs)
            except RequestException as error:
                observe(request, None, error, kwargs.get('stream'))
                raise
            if response.status_code >= 400:
                observe(request, response, None, kwargs.get('stream'))
            return response
        finally:
            active.sending = False
    Session.send = send
`;

export function prepareApiritifCapture(dir: string, privateRuntimeValues: boolean) {
  return writeFile(join(dir,apiritifPlugin+'.py'),hook.replace('PRIVATE_RUNTIME_VALUES',privateRuntimeValues?'True':'False'),{mode:0o600});
}

type WireBody = {prefix:string,length:number} | null;
function decode(body:WireBody) {
  if (body === null) return null;
  if (!body || !Number.isSafeInteger(body.length) || body.length < 0 || typeof body.prefix !== 'string')
    throw new Error('Invalid Apiritif evidence body');
  const data = Buffer.from(body.prefix,'base64');
  if (data.length !== Math.min(body.length,262144) || data.toString('base64') !== body.prefix)
    throw new Error('Invalid Apiritif evidence prefix');
  return data;
}

export async function collectApiritifCapture(stream:Readable,context:LifecycleContext,scope:ExchangeScope) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  for await (const chunk of stream) {
    pending += decoder.write(chunk);
    let at;
    while ((at=pending.indexOf('\n')) !== -1) {
      if (at > 2 * 1024 * 1024) throw new Error('Oversized Apiritif exchange');
      const event = JSON.parse(pending.slice(0,at)); pending=pending.slice(at+1);
      if (['requests is not installed','exchange metadata unreadable'].includes(event.unavailable)) {
        await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'apiritif',scenarioId:scope.scenarioId,
          message:'Apiritif transport evidence unavailable: '+event.unavailable});
        continue;
      }
      if (!Number.isSafeInteger(event.timestamp) || event.timestamp <= 0 ||
          [event.label,event.method,event.message,event.code].some(s=>typeof s !== 'string') ||
          (event.url !== null && typeof event.url !== 'string') ||
          (event.status !== null && (!Number.isInteger(event.status) || event.status < 400 || event.status > 599)))
        throw new Error('Invalid Apiritif exchange');
      await emitFailedExchange(context,scope,{...event,duration:null,source:'apiritif-hook',
        requestBody:decode(event.requestBody),requestBodyBytes:event.requestBody?.length,
        responseBody:decode(event.responseBody),responseBodyBytes:event.responseBody?.length});
    }
    if (pending.length > 2 * 1024 * 1024) throw new Error('Oversized Apiritif exchange');
  }
  if ((pending || decoder.end()) && !context.signal.aborted) throw new Error('Incomplete Apiritif exchange');
}
