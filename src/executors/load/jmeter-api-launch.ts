import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { NativeApiCounts, NativeApiHost } from './api-host.js';
import {completeRequests,mostRequests} from './api-host.js';
import { JmeterXmlReader } from './jmeter-xml.js';
import { appendedBytes, whileRunning } from './native-tail.js';

// The API launcher needs outcomes only. Do not retain response or request
// content even when the local JMeter installation enables failure capture.
const settings = [
  'output_format=xml', 'timestamp_format=ms', 'time=true', 'successful=true',
  'response_data=false', 'response_data.on_error=false', 'response_message=false',
  'samplerData=false', 'responseHeaders=false', 'requestHeaders=false', 'url=false',
  'assertions=false', 'assertion_results=none', 'assertion_results_failure_message=false',
  'subresults=false', 'autoflush=true',
].map(value => '-Jjmeter.save.saveservice.' + value);

// SIGTERM closes the results file while users still send requests. JMeter's own
// shutdown message lets them finish first. It only accepts loopback senders.
async function shutdownPort() {
  const socket = createSocket('udp4').bind(0);
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise<void>(done => socket.close(done));
  return port;
}
function askShutdown(port: number) {
  const socket = createSocket('udp4');
  return new Promise<void>(done => socket.send('Shutdown', port, '127.0.0.1', () => socket.close(() => done())));
}

export async function jmeterApiLaunch(host: NativeApiHost): Promise<NativeApiCounts> {
  const { signal, summary } = host;
  signal.throwIfAborted();
  const labels = new Set(host.requestIds);
  if (host.sample && !labels.size) throw Error('JMeter telemetry requires request IDs');
  const file = 'results.jtl';
  const path = join(host.cwd, file);
  const grant = summary.runtimeCalls > 0 || host.controlBridge === true;
  const assets = ['main.jmx'];
  if (grant) assets.push('runtime.groovy');
  if (summary.files.includes('correlation.groovy')) assets.push('correlation.groovy');
  if (summary.files.includes('datasets.json')) assets.push('datasets.json');
  try {
    if (summary.executor !== 'jmeter' || summary.files.length !== assets.length) throw Error();
    for (const asset of assets) {
      if (!summary.files.includes(asset) || !(await lstat(join(host.cwd, asset))).isFile()) throw Error();
    }
    // JMeter can append to a previous run's results.
    const empty = await open(path, 'wx', 0o600);
    await empty.close();
  } catch {
    throw Error('Expected a fresh JMeter API export');
  }
  signal.throwIfAborted();
  const reader = new JmeterXmlReader(false);
  let requests = 0, failed = 0;
  function consume(chunk: string, final = false) {
    for (const sample of reader.write(chunk, final)) {
      requests++;
      if (!sample.httpSample || requests > mostRequests(host)) throw Error('Unexpected JMeter sample');
      if (!sample.success) failed++;
      if (host.sample) {
        const { timestampMs, elapsedMs, label, success, code } = sample;
        if (!labels.has(label) || !Number.isSafeInteger(timestampMs) || timestampMs <= 0 ||
            !Number.isSafeInteger(elapsedMs)) throw Error('Invalid JMeter telemetry');
        // Transport errors can put exception details in the response code.
        host.sample({ timestampMs, elapsedMs, label, passed: success,
          ...(/^[1-5][0-9]{2}$/.test(code) ? { responseCode: code } : {}) });
      }
    }
  }
  const read = appendedBytes(path, signal), decoder = new StringDecoder('utf8');
  const next = () => read(chunk => consume(decoder.write(chunk)));
  const port = await shutdownPort();
  let run: Awaited<ReturnType<typeof whileRunning>>;
  try {
    run = await whileRunning(host.run(process.env.MINIPERF_JMETER_PATH || 'jmeter', [
      '-n', '-t', 'main.jmx', '-l', file, '-j', 'jmeter.log', ...settings,
      // Record the end of each request regardless of local JMeter preferences.
      ...(host.sample ? ['-Jsampleresult.timestamp.start=false',
        '-Jjmeter.save.saveservice.label=true', '-Jjmeter.save.saveservice.response_code=true'] : []),
      '-Jjmeterengine.nongui.port=' + port, '-Jjmeterengine.nongui.maxport=' + port,
    ], { grant, stop: () => askShutdown(port), flushed: true }), next);
  } catch {
    signal.throwIfAborted();
    throw Error('JMeter launch failed. Check MINIPERF_JMETER_PATH and JAVA_HOME');
  }
  const stopped = !!host.stopping?.aborted;
  signal.throwIfAborted();
  if (!stopped && run.code !== 0) throw Error('JMeter exited unsuccessfully');

  try {
    if (run.error) throw run.error;
    if (!(await lstat(path)).isFile()) throw Error();
    await next();
    // A stopped JMeter leaves its results element open. Keep the complete samples.
    if (!stopped) consume(decoder.end(), true);
  } catch {
    signal.throwIfAborted();
    throw Error('Invalid JMeter API results');
  }
  signal.throwIfAborted();
  // An assertion failure can skip the rest of the iteration.
  if (!stopped && (!requests || (!failed && !completeRequests(host, requests)))) throw Error('Incomplete JMeter API results');
  return { requests, failed };
}
