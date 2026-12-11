import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../../plan.js';
import { caseEvents, type FunctionalIdentity } from './readers.js';
import { readRobotCases } from './robot-results.js';

export function robotLoad(settings: Record<string,unknown>) {
  const value = settings.iterations ?? 0;
  const count = typeof value === 'string' && /^\+?\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new Error('Robot iterations must be a non-negative integer');
  const holdSeconds = durationMs(settings['hold-for'] ?? 0) / 1000;
  if (!Number.isFinite(holdSeconds)) throw new Error('Robot hold duration must be finite');
  return {iterations:count || (holdSeconds ? 0 : 1), holdSeconds};
}

// Enter through the configured Robot command, including its selected interpreter,
// environment and package paths. Replace the bootstrap before any authored suite runs.
const bootstrap = `*** Test Cases ***
Run configured suites
    Evaluate    os.execv(sys.executable, [sys.executable, os.environ["MINIPERF_ROBOT_DRIVER"], json.dumps(sys.path)])    modules=os,sys,json
`;

const driver = `import json
import os
import sys
import time
from pathlib import Path

sys.path[:] = json.loads(sys.argv[1])
os.environ.pop('MINIPERF_ROBOT_DRIVER', None)
from robot import run

directory = Path(__file__).parent
config = json.loads((directory / 'iterations.json').read_text(encoding='utf-8'))
started = int(time.time())
iteration = 0
while not (directory / 'stop').exists():
    iteration += 1
    pending = directory / 'iteration.pending.xml'
    code = run(config['script'], output=str(pending), log=None, report=None, statusrc=False,
               loglevel='DEBUG', include=config['tags'], variablefile=config['variables'])
    if (directory / 'stop').exists():
        break
    if code:
        sys.exit(code)
    os.replace(pending, directory / f'iteration-{iteration}.xml')
    if config['iterations'] and iteration >= config['iterations']:
        break
    if config['holdSeconds'] and int(time.time()) - started > config['holdSeconds']:
        break
if not (directory / 'stop').exists():
    (directory / 'completed').write_text(str(iteration), encoding='ascii')
`;

export async function prepareRobotIterations(dir: string, script: string, load: ReturnType<typeof robotLoad>,
  variables: string | undefined, tags: string[], identity: FunctionalIdentity) {
  const runner = join(dir,'robot-iterations.py'), suite = join(dir,'iterations.robot');
  await writeFile(runner,driver,{mode:0o600});
  await writeFile(suite,bootstrap,{mode:0o600});
  await writeFile(join(dir,'iterations.json'),JSON.stringify({...load,script,variables:variables ? [variables] : [],tags}),{mode:0o600});
  let next = 1;
  return {
    args:['--output','NONE','--log','NONE','--report','NONE','--console','none',suite],
    env:{MINIPERF_ROBOT_DRIVER:runner},
    async drain(context:LifecycleContext) {
      for (;;) {
        const path = join(dir,`iteration-${next}.xml`);
        let size: number;
        try { size = (await stat(path)).size; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        if (size > 16 * 1024 * 1024) throw new Error('Robot report exceeds 16 MiB processing budget');
        const cases = readRobotCases(await readFile(path,'utf8'));
        if (!cases.length) throw new Error('Robot produced no native test cases');
        next++;
        const events = caseEvents(cases,identity).sort((a,b)=>a.timestamp-b.timestamp);
        for (const event of events) await context.emit(event);
        await rm(path);
      }
    },
    requestStop() { return writeFile(join(dir,'stop'),''); },
    async verifyComplete() {
      const completed = await readFile(join(dir,'completed'),'ascii').catch(error => {
        if (error.code === 'ENOENT') throw new Error('Robot exited without completing the suite loop');
        throw error;
      });
      if (next === 1 || completed !== String(next - 1)) throw new Error('Incomplete Robot iteration reports');
    },
  };
}
