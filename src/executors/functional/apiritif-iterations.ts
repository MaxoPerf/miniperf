import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseStrictJson } from '../../journey/strict-json.js';
import type { FunctionalCase } from './readers.js';
import { compileApiritifScenario } from './apiritif-expressions.js';

export async function prepareApiritif(dir: string, scenario: Record<string, unknown>, users: number, iterations: number) {
  const journey = join(dir, 'journey.py');
  const generated = compileApiritifScenario(scenario);
  await writeFile(journey, generated.script);
  const sensitive = generated.runtimeNames.length > 0;
  const script = join(dir, 'test_generated.py');
  const report = join(dir, 'iterations.ldjson');
  // The configured pytest command selects the Python environment. Apiritif owns the worker
  // threads, iteration loop and native timing. Persist only top-level case observations.
  await writeFile(script, `import json
import os
import requests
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
original_add = loadgen.LDJSONSampleWriter.add

def enqueue_case(writer, sample, test_count, success_count):
    # Drop request and response trees before multiprocessing serializes the sample.
    fields = {key: getattr(sample, key) for key in ("test_case", "status", "start_time", "duration", "error_msg")}
    if ${sensitive ? 'True' : 'False'} and fields["error_msg"]:
        missing = [key for key in ${JSON.stringify(generated.runtimeNames)} if key not in os.environ and key in fields["error_msg"]]
        fields["error_msg"] = "Missing runtime variable " + missing[0] if missing else "Apiritif iteration failed"
    original_add(writer, fields, test_count, success_count)

def write_case(writer, fields, test_count, success_count):
    writer.out_stream.write((json.dumps(fields) + "\\n").encode())
    writer.out_stream.flush()

def test_requests(monkeypatch):
    monkeypatch.setattr(loadgen.Worker, "run_nose", run_user)
    monkeypatch.setattr(loadgen.LDJSONSampleWriter, "add", enqueue_case)
    monkeypatch.setattr(loadgen.LDJSONSampleWriter, "_write_sample", write_case)
    params = loadgen.Params()
    params.concurrency = ${users}
    params.iterations = ${iterations}
    params.steps = 1
    params.tests = [${JSON.stringify(journey)}]
    params.report = ${JSON.stringify(report)}
    thread.set_total(params.concurrency)
    loadgen.spawn_worker(params)
`);
  return {script, report, count:users * iterations, sensitive};
}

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

export async function apiritifCases(report: string, expected: number): Promise<FunctionalCase[]> {
  if ((await stat(report)).size > 16 * 1024 * 1024) throw new Error('Apiritif iteration report exceeds 16 MiB processing budget');
  const text = (await readFile(report, 'utf8')).trim();
  const cases = (text ? text.split('\n') : []).map(readApiritifCase);
  if (cases.length !== expected) throw new Error(`Apiritif recorded ${cases.length} of ${expected} iterations`);
  return cases;
}
