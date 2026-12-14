import { createReadStream } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { NativeApiCounts, NativeApiHost } from './api-host.js';
import { JmeterXmlReader } from './jmeter-xml.js';

// The API launcher needs outcomes only. Do not retain response or request
// content even when the local JMeter installation enables failure capture.
const settings = [
  'output_format=xml', 'timestamp_format=ms', 'time=true', 'successful=true',
  'response_data=false', 'response_data.on_error=false', 'response_message=false',
  'samplerData=false', 'responseHeaders=false', 'requestHeaders=false', 'url=false',
  'assertions=false', 'assertion_results=none', 'assertion_results_failure_message=false',
  'subresults=false',
].map(value => '-Jjmeter.save.saveservice.' + value);

export async function jmeterApiLaunch(host: NativeApiHost): Promise<NativeApiCounts> {
  const { signal, summary } = host;
  signal.throwIfAborted();
  const labels = new Set(host.requestIds);
  if (host.sample && !labels.size) throw Error('JMeter telemetry requires request IDs');
  const file = 'results.jtl';
  const path = join(host.cwd, file);
  const grant = summary.runtimeCalls > 0;
  const assets = ['main.jmx'];
  if (grant) assets.push('runtime.groovy');
  if (summary.files.includes('correlation.groovy')) assets.push('correlation.groovy');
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
  let code: number;
  try {
    code = await host.run(process.env.MINIPERF_JMETER_PATH || 'jmeter', [
      '-n', '-t', 'main.jmx', '-l', file, '-j', 'jmeter.log', ...settings,
      // Record the end of each request regardless of local JMeter preferences.
      ...(host.sample ? ['-Jsampleresult.timestamp.start=false',
        '-Jjmeter.save.saveservice.label=true', '-Jjmeter.save.saveservice.response_code=true'] : []),
    ], { grant });
  } catch {
    signal.throwIfAborted();
    throw Error('JMeter launch failed. Check MINIPERF_JMETER_PATH and JAVA_HOME');
  }
  signal.throwIfAborted();
  if (code !== 0) throw Error('JMeter exited unsuccessfully');

  const reader = new JmeterXmlReader(false);
  let requests = 0, failed = 0;
  function consume(chunk: string, final = false) {
    for (const sample of reader.write(chunk, final)) {
      requests++;
      if (!sample.httpSample || requests > summary.requests) throw Error('Unexpected JMeter sample');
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
  try {
    if (!(await lstat(path)).isFile()) throw Error();
    for await (const chunk of createReadStream(path, { encoding: 'utf8', signal })) consume(chunk);
    consume('', true);
  } catch {
    signal.throwIfAborted();
    throw Error('Invalid JMeter API results');
  }
  signal.throwIfAborted();
  // An assertion failure can skip the rest of the iteration.
  if (!requests || (!failed && requests !== summary.requests)) throw Error('Incomplete JMeter API results');
  return { requests, failed };
}
