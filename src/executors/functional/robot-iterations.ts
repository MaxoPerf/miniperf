import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { reserveArtifact } from '../../artifacts.js';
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

// The wrapper accepts literal space-delimited name/value pairs for Robot's Python API.
export function robotCommandLine(value: unknown): Record<string,string> {
  if (value === undefined) return {};
  if (typeof value !== 'string') throw new Error('Robot cmdline must be a string');
  const words = value.replaceAll('-', '').replaceAll('=', ' ').split(' ');
  const options = Object.create(null) as Record<string,string>;
  for (let i = 0; i + 1 < words.length; i += 2) options[words[i]!] = words[i + 1]!;
  return options;
}

// Keep the configured launcher’s Python environment while the authored suites run.
const bootstrap = `*** Settings ***
Library    launch_driver.py
*** Test Cases ***
Run configured suites
    Launch Driver
`;

const launcher = `import json
import os
import subprocess
import sys

def launch_driver():
    args = [sys.executable, os.environ["MINIPERF_ROBOT_DRIVER"], json.dumps(sys.path)]
    if os.name == 'nt':
        # The Windows C runtime cannot replace a process in place. Wait for the
        # driver and let subprocess quote the JSON argument on the command line.
        os._exit(subprocess.call(args))
    os.execv(sys.executable, args)
`;

const driver = `import json
import os
import sys
import time
from pathlib import Path
from xml.sax.saxutils import quoteattr

if len(sys.argv) > 1:
    sys.path[:] = json.loads(sys.argv[1])
os.environ.pop('MINIPERF_ROBOT_DRIVER', None)
from robot import run
from robot.output.logger import LOGGER
from robot.output.loglevel import LogLevel
from robot.output.outputfile import OutputFile
from robot.output.xmllogger import XmlLogger

directory = Path(__file__).parent
stop = directory / 'stop'
config = json.loads((directory / 'iterations.json').read_text(encoding='utf-8'))
# The wrapper uses its listener's count to decide whether it executed tests.
# A caller can replace that listener. The independent XML still records native events.
class CaseCounter:
    ROBOT_LISTENER_API_VERSION = 3

    def __init__(self):
        self.tests = 0

    def end_test(self, data, result):
        self.tests += 1

# Publish one closed native test at a time, independently of public output
# settings. No in-progress keyword or unfinished test reaches the reader.
class CaseOutput(OutputFile):
    def __init__(self, published):
        super().__init__(None, LogLevel('DEBUG'))
        self.idle = self.logger
        self.stream = None
        self.published = published

    def start_test(self, data, result):
        self.stream = pending.open('w', encoding='utf-8')
        self.stream.write('<robot><suite name=' + quoteattr(result.parent.full_name) + '>')
        self.logger = self.real_logger = XmlLogger(self.stream, suite_only=True)
        super().start_test(data, result)

    def end_test(self, data, result):
        super().end_test(data, result)
        self.stream.write('</suite></robot>')
        self.stream.close()
        self.stream = None
        self.logger = self.real_logger = self.idle
        # The parent creates this marker before signalling the process. Robot
        # calls end_test even for interrupted and never-started cases on SIGTERM.
        # Leave earlier published files available for the final drain.
        if stop.exists():
            return
        self.published += 1
        os.replace(pending, directory / f'case-{self.published}.xml')

    def close(self):
        if self.stream:
            self.stream.close()
        else:
            super().close()

counter = CaseCounter()
options = {'listener': counter, **config['options']}
started = int(time.time())
iteration = published = 0
pending = directory / 'case.pending.xml'
while not stop.exists():
    iteration += 1
    output = CaseOutput(published)
    LOGGER.register_logger(output)
    code = run(config['script'], **options)
    if stop.exists():
        break
    # Robot reserves 1..250 for completed cases when statusrc is enabled.
    if code > 250:
        sys.exit(code)
    if output.published == published:
        sys.exit('Robot produced no native test cases')
    published = output.published
    if config['iterations'] and iteration >= config['iterations']:
        break
    if config['holdSeconds'] and int(time.time()) - started > config['holdSeconds']:
        break
if not stop.exists():
    if not counter.tests:
        sys.exit('Robot wrapper result listener received no test cases')
    if counter.tests != published:
        sys.exit('Incomplete Robot case reports')
    (directory / 'completed').write_text(str(published), encoding='ascii')
`;

export async function prepareRobotIterations(dir: string, script: string, load: ReturnType<typeof robotLoad>,
  variables: string | undefined, tags: string[], identity: FunctionalIdentity,
  wrapper: {cmdline: unknown; interpreter?: string; artifactsDir?: string}) {
  const runner = join(dir,'robot-iterations.py'), suite = join(dir,'iterations.robot');
  await writeFile(runner,driver,{mode:0o600});
  await writeFile(suite,bootstrap,{mode:0o600});
  await writeFile(join(dir,'launch_driver.py'),launcher,{mode:0o600});
  const overrides = robotCommandLine(wrapper.cmdline);
  const reserved: string[] = [];
  function outputPath(key: string, prefix: string, suffix: string) {
    if (!wrapper.artifactsDir || Object.hasOwn(overrides,key)) return null;
    const path = reserveArtifact(wrapper.artifactsDir,prefix,suffix);
    reserved.push(path);
    return path;
  }
  async function releaseEmptyFiles() {
    for (const path of reserved) {
      const file = await stat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (file?.size === 0) await rm(path,{force:true});
    }
  }
  try {
    const options = {output:outputPath('output','output','.xml'), log:outputPath('log','log','.html'),
      report:null, statusrc:false, include:tags, variablefile:variables ? [variables] : [], ...overrides};
    await writeFile(join(dir,'iterations.json'),JSON.stringify({...load,script,options}),{mode:0o600});
  } catch (error) {
    await releaseEmptyFiles();
    throw error;
  }
  let next = 1;
  return {
    releaseEmptyFiles,
    args:wrapper.interpreter ? [runner] : ['--output','NONE','--log','NONE','--report','NONE','--console','none',suite],
    env:{MINIPERF_ROBOT_DRIVER:runner},
    async drain(context:LifecycleContext) {
      for (;;) {
        const path = join(dir,`case-${next}.xml`);
        let size: number;
        try { size = (await stat(path)).size; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        if (size > 16 * 1024 * 1024) throw new Error('Robot report exceeds 16 MiB processing budget');
        const cases = readRobotCases(await readFile(path,'utf8'));
        if (cases.length !== 1) throw new Error('Expected one completed Robot case');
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
      if (next === 1 || completed !== String(next - 1)) throw new Error('Incomplete Robot case reports');
    },
  };
}
