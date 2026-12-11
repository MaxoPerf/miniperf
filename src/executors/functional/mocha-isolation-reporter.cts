import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {relative, resolve, sep} from 'node:path';
import type {EventEmitter} from 'node:events';

interface Test {
  file: string;
  type: string;
  titlePath(): string[];
  fullTitle(): string;
  retries(): number;
  isPending(): boolean;
}
interface Suite {
  tests: Test[];
  suites: Suite[];
  hasOnly(): boolean;
  getHooks(name: string): unknown[];
}

// Mocha constructs its reporter after loading declarations and before running hooks or tests.
class IsolatedMochaReporter {
  constructor(runner: EventEmitter & {suite: Suite; abort(): void}, options: {reporterOption: Record<string,string>}) {
    const {manifest, output, fingerprint, caseId} = options.reporterOption;
    const cases: {id:string; title:string; pending:boolean}[] = [];
    const titles = new Set<string>();
    const visit = (suite: Suite) => {
      if (suite.hasOnly() || suite.getHooks('beforeAll').length || suite.getHooks('afterAll').length) {
        throw new Error('Mocha exclusive cases and shared before/after hooks require whole-suite execution');
      }
      for (const test of suite.tests) {
        const title = test.fullTitle();
        const file = relative(process.cwd(), resolve(test.file)).split(sep).join('/');
        const id = createHash('sha256').update(JSON.stringify([file, ...test.titlePath()])).digest('hex');
        if (!title || titles.has(title) || test.retries() > 0) throw new Error('Mocha duplicate titles and retries require whole-suite execution');
        titles.add(title);
        cases.push({id,title,pending:test.isPending()});
      }
      suite.suites.forEach(visit);
    };
    visit(runner.suite);
    const digest = createHash('sha256').update(JSON.stringify(cases)).digest('hex');
    if (manifest) {
      writeFileSync(Buffer.from(manifest,'base64url').toString(), JSON.stringify({cases,fingerprint:digest}), {mode:0o600});
      return;
    }
    const selected = cases.find(item => item.id === caseId);
    if (!selected || fingerprint !== digest) throw new Error('Mocha selection differs from native discovery');
    let status: 'passed'|'failed'|'skipped'|undefined;
    let failure: Error & {code?:string} | undefined;
    let timestampMs: number | undefined, started: number | undefined, invalid = false, failures = 0;
    runner.on('test', (test:Test) => {
      if (test.fullTitle() !== selected.title || started !== undefined) throw new Error('Mocha attempted an unexpected or repeated test');
      timestampMs = Date.now();
      started = performance.now();
    });
    runner.on('pass', () => { status = 'passed'; });
    runner.on('pending', (test:Test) => {
      if (test.fullTitle() !== selected.title) throw new Error('Mocha reported an unexpected pending test');
      status = 'skipped';
    });
    runner.on('fail', (_:Test, error:Error) => { status = 'failed'; failures++; failure ??= error; });
    runner.on('retry', () => { invalid = true; runner.abort(); });
    runner.once('end', () => {
      if (invalid || !status) throw new Error('Mocha isolated case retried or returned no native verdict');
      const sample = {label:selected.title,status,timestampMs:timestampMs ?? Date.now(),
        elapsedMs:started === undefined ? null : performance.now()-started,
        ...(failure && {message:failure.message, stacktrace:failure.stack,
          failureKind: failure.name === 'AssertionError' || failure.code === 'ERR_ASSERTION' ? 'assertion' : 'unknown'})};
      writeFileSync(Buffer.from(output,'base64url').toString(), JSON.stringify({caseId, failures, sample}), {mode:0o600});
    });
  }
}
export = IsolatedMochaReporter;
