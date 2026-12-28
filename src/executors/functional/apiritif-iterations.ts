import { mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseStrictJson } from '../../journey/strict-json.js';
import { platformResults, pythonMask } from '../../result-profile.js';
import type { FunctionalCase } from './readers.js';
import { compileApiritifScenario } from './apiritif-expressions.js';

// Python source of the helpers that only a load run needs: one row per request, a watermark thread,
// and masking of the values named in MINIPERF_REDACT_ENV before anything reaches a file.
const loadHelpers = `
from urllib.parse import urlsplit

original_program = loadgen.ApiritifTestProgram.__init__
original_writer = loadgen.LDJSONSampleWriter.__init__

def local_writer(writer, output_file):
    # Apiritif's cross-process queue can look empty while its last row is still in
    # transit, and the writer then stops without it. All users here share one process.
    original_writer(writer, output_file)
    writer._samples_queue = queue.Queue()

# The start of each unfinished iteration, and the users running at that moment.
active = {}
running = {}

def run_program(program, **kwargs):
    user = thread.get_index()
    active[user] = time.time()
    running[user] = loadgen.store.writer.concurrency
    try:
        original_program(program, **kwargs)
    finally:
        active.pop(user, None)

def publish_watermarks():
    # No later row can be older than this line. Rows and marks share one queue.
    while True:
        time.sleep(1)
        writer = loadgen.store.writer
        if writer is not None and writer._writing:
            before = min([time.time(), *list(active.values())])
            writer._samples_queue.put_nowait(({"watermark": int(before * 1000)}, 0, 0))

# Hide the values of the variables named in MINIPERF_REDACT_ENV.
${pythonMask}
class RequestRows(loadgen.JTLSampleWriter):
    # Apiritif's own load writer decides which samples are rows and what they say.
    def __init__(self, concurrency):
        self.concurrency = concurrency
        self.writer = self.out_stream = self
        self.rows = []

    def _write_request_subsamples(self, sample):
        start = len(self.rows)
        super()._write_request_subsamples(sample)
        rows = self.rows[start:]
        # assertRegex and other unittest checks fail the transaction or the test, never the request
        # they read. The last request before the failure is the one they checked.
        if sample.status == "FAILED" and rows and all(row["success"] == "true" for row in rows):
            rows[-1].update(success="false", responseMessage=mask(str(sample.error_msg or "")))

    def _write_single_sample(self, sample):
        super()._write_single_sample(sample)
        if self._get_sample_type(sample) == "request":
            self.rows[-1]["Latency"] = sample.extras.get("latency", 0)

    def writerow(self, row):
        # A request is labelled with its address, without credentials, query or fragment.
        parts = urlsplit(str(row["label"] or ""))
        if parts.scheme in ("http", "https"):
            row["label"] = parts._replace(netloc=parts.netloc.rpartition("@")[2], query="", fragment="").geturl()
        for key in ("label", "responseMessage"):
            row[key] = mask(str(row[key] or ""))
        row["responseCode"] = "" if row["responseCode"] is None else str(row["responseCode"])
        self.rows.append(row)

    def flush(self):
        pass`;

export async function prepareApiritif(dir: string, scenario: Record<string, unknown>, users: number, iterations?: number,
  ramp = 0, hold = 0, authored?: string, functionalMode = false, artifactsDir?: string) {
  if (!Number.isSafeInteger(ramp + hold)) throw new Error('Invalid Apiritif duration');
  const timed = ramp + hold > 0;
  iterations ??= timed ? 0 : 1;
  const platform = platformResults();
  const performance = platform && !functionalMode;
  const compiled = authored ? undefined : compileApiritifScenario(scenario, {performance, host: platform});
  const journey = authored ?? join(dir, 'journey.py');
  if (compiled) await writeFile(journey, compiled.script);
  const runtimeNames = compiled?.runtimeNames ?? [];
  const sensitive = runtimeNames.length > 0;
  const sources = scenario['data-sources'];
  const transactionLog = performance && artifactsDir && Array.isArray(sources) && sources.length
    ? join(await mkdtemp(join(artifactsDir, 'apiritif-')), 'stdout.log') : undefined;
  const script = join(dir, 'test_generated.py');
  const report = join(dir, 'iterations.ldjson');
  // The configured pytest command selects the Python environment. Apiritif owns the worker
  // threads, iteration loop and native timing. Persist only top-level case observations.
  await writeFile(script, `import json
import os
${performance ? 'import queue\nimport threading\nimport time\n' : ''}import requests
from apiritif import loadgen, thread

def run_user(worker, params):
    if os.environ.get("MAXOPERF_APIRITIF_SESSION_REUSE") == "0" and not ${scenario['store-cookie']===true?'True':'False'}:
        return original_user(worker, params)
    with requests.Session() as session:
        thread.put_into_thread_store(miniperf_session=session)
        try:
            return original_user(worker, params)
        finally:
            thread.put_into_thread_store(miniperf_session=None)

original_user = loadgen.Worker.run_nose
original_add = loadgen.LDJSONSampleWriter.add${performance ? loadHelpers : ''}

def enqueue_case(writer, sample, test_count, success_count):
    # Drop request and response trees before multiprocessing serializes the sample.
    fields = {key: getattr(sample, key) for key in ("test_case", "status", "start_time", "duration", "error_msg")}
${performance ? `    if True:
        fields["error_msg"] = mask(fields["error_msg"]) if fields["error_msg"] else None
        rows = RequestRows(running.get(thread.get_index(), writer.concurrency))
        rows._write_sample(sample, test_count, success_count)
        fields["rows"] = rows.rows
    elif` : '    if'} ${sensitive ? 'True' : 'False'} and fields["error_msg"]:
        missing = [key for key in ${JSON.stringify(runtimeNames)} if key not in os.environ and key in fields["error_msg"]]
        fields["error_msg"] = "Missing runtime variable " + missing[0] if missing else "Apiritif iteration failed"
${transactionLog ? `    fields["transactions"] = [child.test_case for child in sample.subsamples
                              if child.path and child.path[-1].type == 'transaction']
` : ''}    original_add(writer, fields, test_count, success_count)

def write_case(writer, fields, test_count, success_count):
${transactionLog ? '    names = fields.pop("transactions", [])\n' : ''}    writer.out_stream.write((json.dumps(fields) + "\\n").encode())
    writer.out_stream.flush()
${transactionLog ? `    with open(${JSON.stringify(transactionLog)}, 'a', encoding='utf-8') as log:
        for name in names:
            if log.tell() >= 16 * 1024 * 1024:
                break
            print("Transaction completed:: name=" + json.dumps(mask(name)), file=log)
` : ''}
def test_requests(monkeypatch):
    monkeypatch.setattr(loadgen.Worker, "run_nose", run_user)
${performance ? `    monkeypatch.setattr(loadgen.ApiritifTestProgram, "__init__", run_program)
    monkeypatch.setattr(loadgen.LDJSONSampleWriter, "__init__", local_writer)
    threading.Thread(target=publish_watermarks, daemon=True).start()
` : ''}    monkeypatch.setattr(loadgen.LDJSONSampleWriter, "add", enqueue_case)
    monkeypatch.setattr(loadgen.LDJSONSampleWriter, "_write_sample", write_case)
    params = loadgen.Params()
    params.concurrency = ${users}
    params.iterations = ${iterations}
${timed ? `    params.ramp_up = ${ramp / 1000}
    params.hold_for = ${hold / 1000}
    params.steps = ${users}` : '    params.steps = 1'}
    params.tests = [${JSON.stringify(journey)}]
    params.report = ${JSON.stringify(report)}
    thread.set_total(params.concurrency)
    loadgen.spawn_worker(params)
`);
  const requests = Array.isArray(scenario.requests) ? scenario.requests.length : 1;
  return {script, report, performance, authored:!!authored, offset:0, sent:0, before:0, sensitive,
    count:!compiled || timed || compiled.finite || sensitive ? null : users * iterations * (compiled.transactions ? requests : 1)};
}

export type ApiritifRun = Awaited<ReturnType<typeof prepareApiritif>>;

// Generated Apiritif writes only the top-level iteration fields, without
// the suite, worker or request tree of the standard functional report.
const iteration = z.strictObject({
  test_case: z.literal('test_requests'),
  status: z.enum(['PASSED', 'FAILED', 'BROKEN', 'SKIPPED']),
  start_time: z.number().nonnegative().refine(value => Number.isSafeInteger(Math.round(value * 1000))),
  duration: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1000),
  error_msg: z.string().nullable(),
});

export function readApiritifCase(line: string): FunctionalCase {
  const parsed = iteration.safeParse(parseStrictJson(line));
  if (!parsed.success) throw new Error('Invalid native Apiritif case');
  const row = parsed.data;
  const status = row.status.toLowerCase() as FunctionalCase['status'];
  return {label:'test_generated::test_requests', caseName:'test_generated.test_requests', status,
    timestampMs:Math.round(row.start_time * 1000), elapsedMs:row.duration * 1000, message:row.error_msg ?? undefined,
    ...(status === 'failed' && {failureKind:'assertion' as const})};
}

const loadedIteration = iteration.extend({
  test_case: z.string().min(1),
  rows: z.array(z.strictObject({
    timeStamp: z.number().int().nonnegative(), elapsed: z.number().int().nonnegative(), Latency: z.number().nonnegative(),
    label: z.string(), bytes: z.number().int().nonnegative(), responseCode: z.string(), responseMessage: z.string(),
    allThreads: z.number().int().nonnegative(), success: z.enum(['true', 'false']) })).optional(),
});
const watermark = z.strictObject({watermark: z.number().int().nonnegative()});

// A load run names its own cases, one per request, and may carry the request rows.
export function readLoadedApiritifCase(line: string): FunctionalCase {
  const parsed = loadedIteration.safeParse(parseStrictJson(line));
  if (!parsed.success) throw new Error('Invalid native Apiritif case');
  const row = parsed.data;
  const status = row.status.toLowerCase() as FunctionalCase['status'];
  return {label:'test_generated::' + row.test_case, caseName:'test_generated.' + row.test_case, status,
    timestampMs:Math.round(row.start_time * 1000), elapsedMs:row.duration * 1000, message:row.error_msg ?? undefined,
    ...(status === 'failed' && {failureKind:'assertion' as const}), ...(row.rows && {rows:row.rows})};
}

const block = 4 * 1024 * 1024;

/** Read the whole lines that the run has added since the last call. A half line waits for the next call. */
export async function drainApiritif(run: ApiritifRun): Promise<FunctionalCase[]> {
  let file;
  try { file = await open(run.report, 'r'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const cases: FunctionalCase[] = [];
  try {
    const buffer = Buffer.alloc(block);
    for (;;) {
      const {bytesRead} = await file.read(buffer, 0, block, run.offset);
      const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
      if (end < 0) {
        if (bytesRead === block) throw new Error('Oversized Apiritif iteration');
        break;
      }
      for (const line of buffer.toString('utf8', 0, end).split('\n')) {
        if (line.startsWith('{"watermark"')) {
          const parsed = watermark.safeParse(parseStrictJson(line));
          if (!parsed.success) throw new Error('Invalid native Apiritif case');
          run.before = Math.floor(parsed.data.watermark / 1000) * 1000;
        } else {
          cases.push(readLoadedApiritifCase(line));
          run.sent++;
        }
        run.offset += Buffer.byteLength(line) + 1;
      }
    }
  } finally { await file.close(); }
  return cases;
}

/** Read what is left, then require a complete report. */
export async function finishApiritif(run: ApiritifRun): Promise<FunctionalCase[]> {
  const cases = await drainApiritif(run);
  const size = await stat(run.report).then(info => info.size, () => 0);
  if (run.sent === 0 || (run.count !== null && run.sent !== run.count) || size !== run.offset)
    throw new Error(`Apiritif recorded ${run.sent} of ${run.count ?? 'an unknown number of'} iterations`);
  return cases;
}

export async function apiritifCases(report: string, expected: number | null, authored = false): Promise<FunctionalCase[]> {
  if ((await stat(report)).size > 16 * 1024 * 1024) throw new Error('Apiritif iteration report exceeds 16 MiB processing budget');
  const text = (await readFile(report, 'utf8')).trim();
  const cases = (text ? text.split('\n') : []).map(authored ? readLoadedApiritifCase : readApiritifCase);
  if (expected === null ? cases.length === 0 : cases.length !== expected) throw new Error(expected === null ? 'Apiritif recorded 0 iterations' : `Apiritif recorded ${cases.length} of ${expected} iterations`);
  return cases;
}
