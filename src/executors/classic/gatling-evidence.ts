import { open, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { emitFailedExchange, type ExchangeScope } from '../load/failed-exchange.js';
import { generatedFailure, portableFailure } from './gatling-generated.js';

// A dedicated file prevents the native HTTP dump (including Gatling's Session) reaching Maven output.
// The Logback JSON encoder frames one complete event independently of newlines inside HTTP bodies.
const logging = (portable:boolean) => `<configuration>
  ${portable ? '' : '<appender name="console" class="ch.qos.logback.core.ConsoleAppender"><encoder><pattern>%level %logger - %msg%n</pattern></encoder></appender>'}
  <appender name="file" class="ch.qos.logback.core.rolling.RollingFileAppender">
    <file>\${MINIPERF_GATLING_CAPTURE_DIR}/ko.jsonl</file>
    <rollingPolicy class="ch.qos.logback.core.rolling.FixedWindowRollingPolicy">
      <fileNamePattern>\${MINIPERF_GATLING_CAPTURE_DIR}/ko.%i.jsonl</fileNamePattern>
      <minIndex>1</minIndex><maxIndex>1</maxIndex>
    </rollingPolicy>
    <triggeringPolicy class="ch.qos.logback.core.rolling.SizeBasedTriggeringPolicy"><maxFileSize>20MB</maxFileSize></triggeringPolicy>
    <encoder class="ch.qos.logback.classic.encoder.JsonEncoder">
      <withFormattedMessage>true</withFormattedMessage><withMessage>false</withMessage><withArguments>false</withArguments>
      <withContext>false</withContext><withThrowable>false</withThrowable><withMDC>false</withMDC>
    </encoder>
  </appender>
  <appender name="async" class="ch.qos.logback.classic.AsyncAppender">
    <queueSize>1024</queueSize><discardingThreshold>0</discardingThreshold><neverBlock>true</neverBlock><appender-ref ref="file"/>
  </appender>
  <logger name="io.gatling.http.engine.response" level="DEBUG" additivity="false"><appender-ref ref="async"/></logger>
  ${portable ? '<root level="OFF"/>' : '<root level="WARN"><appender-ref ref="console"/></root>'}
</configuration>\n`;

export async function stageKoLogging(project: string, resources: string, env: NodeJS.ProcessEnv, portable=false) {
  if (env.JAVA_OPTS?.trim() || ['JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS','MAVEN_OPTS','GATLING_JAVA_OPTS']
    .some(key=>env[key]?.includes('logback.configurationFile'))) return false;
  for (const dir of [project, join(project,'src/test/resources'), join(project,'src/main/resources')]) {
    const names = await readdir(dir).catch((e:NodeJS.ErrnoException)=>{
      if (e.code !== 'ENOENT') throw e;
      return [];
    });
    if (names.some(name=>/^logback[\w.-]*\.xml$/i.test(name))) return false;
  }
  await writeFile(join(resources,'logback-test.xml'), logging(portable), {mode:0o600,flag:'wx'});
  return true;
}

function readHeaders(raw: string) {
  const values: Record<string,string> = Object.create(null);
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const field = /^\t([!#$%&'*+.^_`|~\w-]+):\s*(.*)$/.exec(line);
    if (!field) return;
    const key = field[1].toLowerCase();
    values[key] = values[key] === undefined ? field[2] : values[key]+', '+field[2];
  }
  return values;
}

function textBody(text: string | undefined, headers: Record<string,string>) {
  const length = headers['content-length'];
  if (headers['transfer-encoding'] || headers['content-encoding'] && headers['content-encoding'].toLowerCase() !== 'identity') return null;
  if (length === '0' && !text) return '';
  const type = headers['content-type'] ?? '';
  if (text === undefined || !/^\d+$/.test(length ?? '') || Number(length) !== Buffer.byteLength(text) ||
      !/^(?:text\/|application\/(?:[\w.+-]*\+)?(?:json|xml)\b|application\/x-www-form-urlencoded\b)/i.test(type) ||
      (/charset\s*=/i.test(type) && !/charset\s*=\s*["']?utf-8(?:["';\s]|$)/i.test(type)) || text.includes('\uFFFD')) return null;
  return text;
}

// The generated portable Java DSL sends UTF-8 bytes. Gatling prints these as
// Base64, sometimes truncated. Never publish an incomplete or binary decode.
function byteArrayText(payload:string) {
  const encoded = /^ByteArrayRequestBody\{content \(Base64\)=([A-Za-z0-9+/]*={0,2})\}$/.exec(payload)?.[1];
  if (encoded === undefined) return;
  const bytes = Buffer.from(encoded,'base64');
  if (bytes.toString('base64') !== encoded) return;
  return bytes.toString('utf8');
}

export function parseKoDump(line: string) {
  let event;
  try { event = JSON.parse(line); } catch { return; }
  if (!event || !Number.isSafeInteger(event.timestamp) || event.timestamp <= 0 || typeof event.formattedMessage !== 'string') return;
  const message: string = event.formattedMessage;
  const parts = message.split('\n=========================\n');
  if (parts.length !== 4 || !parts[1].startsWith('Session:\n')) return;
  const failure = /^\n?>{26}\nRequest:\n([^\r\n]+?): KO ([^\r\n]+)$/.exec(parts[0]);
  const request = /^HTTP request:\n([A-Z]+) (https?:\/\/[^\s]+)\nheaders:\n([\s\S]*)$/.exec(parts[2]);
  const response = /^HTTP response:\n([\s\S]*?)<{25}\n?$/.exec(parts[3]);
  if (!failure || failure[2].includes(': KO ') || !request || !response) return;
  const reqBoundary = request[3].indexOf('\nbody:');
  // The HTTP header list already carries Cookie. Drop Gatling's additional
  // cookie jar dump, which may contain fields from earlier requests.
  const headerBlock = reqBoundary < 0 ? request[3] : request[3].slice(0,reqBoundary);
  const reqHeaders = readHeaders(headerBlock.replace(/\ncookies:(?:\n\t[^\r\n]*)+$/, ''));
  if (!reqHeaders) return;
  const reqPayload = reqBoundary < 0 ? '' : request[3].slice(reqBoundary+6);
  const reqBody = /^StringChunksRequestBody\{charset=UTF-8, content=([\s\S]*)\}$/.exec(reqPayload)?.[1] ?? byteArrayText(reqPayload);
  let status: number|null = null;
  let responseHeaders: Record<string,string> = {};
  let responseBody: string|null = null;
  if (response[1]) {
    const bodyBoundary = response[1].indexOf('\n\nbody:\n');
    const head = bodyBoundary < 0 ? response[1] : response[1].slice(0,bodyBoundary);
    const fields = /^(?:version:\n\tHTTP\/[\d.]+\n)?status:\n\t([1-5]\d\d)(?: [^\n]*)?\nheaders:\n([\s\S]*)$/.exec(head);
    if (!fields) return;
    const headers = readHeaders(fields[2]);
    if (!headers) return;
    status = Number(fields[1]);
    responseHeaders = headers;
    const text = bodyBoundary < 0 || !response[1].endsWith('\n') ? undefined : response[1].slice(bodyBoundary+8,-1);
    responseBody = textBody(text,headers);
  }
  const [, label, reason] = failure;
  return {timestamp:event.timestamp as number, duration:null, source:'gatling-log', label, message:generatedFailure(reason)?.error.message ?? reason,
    code:generatedFailure(reason)?.error.code ?? '', method:request[1], url:request[2], status,
    requestHeaders:reqHeaders, requestBody:textBody(reqBody,reqHeaders), responseHeaders, responseBody};
}

type Cursor = {offset:number, pending:Buffer[], length:number, oversized:boolean};
const eventLimit = 1024 * 1024;

export class GatlingEvidence {
  private cursors = new Map<string, Cursor>();
  constructor(private readonly dir: string, private readonly scope: ExchangeScope,
    private readonly portableLabels?:ReadonlySet<string>) {}

  async drain(context: LifecycleContext) {
    for (const name of ['ko.1.jsonl','ko.jsonl']) {
      const file = await open(join(this.dir,name),'r').catch((e:NodeJS.ErrnoException)=>{
        if (e.code !== 'ENOENT') throw e;
        return undefined;
      });
      if (!file) continue;
      try {
        const info = await file.stat();
        const key = [info.dev,info.ino,info.birthtimeMs].join(':');
        const cursor = this.cursors.get(key) ?? {offset:0,pending:[],length:0,oversized:false};
        this.cursors.set(key,cursor);
        while (cursor.offset < info.size && !context.signal.aborted) {
          const chunk = Buffer.allocUnsafe(Math.min(65536,info.size-cursor.offset));
          const {bytesRead} = await file.read(chunk,0,chunk.length,cursor.offset);
          if (!bytesRead) break;
          cursor.offset += bytesRead;
          let start = 0;
          while (start < bytesRead) {
            const newline = chunk.subarray(0,bytesRead).indexOf(10,start);
            const end = newline === -1 ? bytesRead : newline;
            cursor.length += end-start;
            if (cursor.length > eventLimit) { cursor.pending=[]; cursor.oversized=true; }
            if (!cursor.oversized) cursor.pending.push(chunk.subarray(start,end));
            if (newline === -1) break;
            if (!cursor.oversized) {
              const data = parseKoDump(Buffer.concat(cursor.pending).toString('utf8'));
              if (data && !this.portableLabels) await emitFailedExchange(context,this.scope,data);
              else if (data && this.portableLabels?.has(data.label)) {
                // A server can echo transformed query values in any field.
                // Keep only route and outcome metadata for these exchanges.
                const query = data.url.indexOf('?');
                const {error} = portableFailure(data.message);
                await emitFailedExchange(context,this.scope,{
                  ...data, ...error, sampleKind:'request',
                  ...(query >= 0 && {url:data.url.slice(0,query)+'?[REDACTED]',
                    requestHeaders:{}, responseHeaders:{}, requestBody:null, responseBody:null}),
                });
              }
            }
            cursor.pending=[]; cursor.length=0; cursor.oversized=false;
            start=newline+1;
          }
        }
      } finally { await file.close(); }
    }
    // A rename between the two opens can make the old active file reappear next poll.
    // Keep its cursor until it has aged beyond the one retained rotation.
    while (this.cursors.size > 4) this.cursors.delete(this.cursors.keys().next().value!);
  }
}
