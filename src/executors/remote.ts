import {pytestArgs} from './functional/pytest-options.js';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { posix, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LifecycleContext, LifecycleInstance, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { createReplayReader } from './replay.js';
import { Bridge, FileCursor } from './remote/bridge.js';
import { relativeResource, reserved, uploadResources } from './remote/resources.js';
import { caseFilePattern } from './functional/playwright-discovery.js';
import { playwrightOptions } from './functional/playwright-options.js';
import { CaseJournal, pytestReporter, playwrightReporter } from './remote/cases.js';

type Obj = Record<string, unknown>;
const object = (value: unknown): Obj =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : {};
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
function executor(
  id: 'remote-jmeter' | 'remote-pytest' | 'remote-playwright' | 'remote-junit' | 'remote-selenium',
): LifecycleModule {
  return {
    create(value): LifecycleInstance {
      const config = object(value),
        scenario = object(config.scenario),
        settings = object(config.moduleSettings);
      const url = settings['bridge-url'] ?? config['bridge-url'] ?? process.env.BRIDGE_URL;
      if (typeof url !== 'string' || !url) throw new Error(`${id} requires explicit bridge-url`);
      if (typeof scenario.script !== 'string' || !scenario.script) throw new Error(`${id} requires scenario.script`);
      if (typeof config.scenarioId !== 'string' || !config.scenarioId) throw new Error(`${id} requires scenarioId`);
      const extra = Object.keys(scenario).filter(
        (k) =>
          ![
            'script',
            'files',
            ...(id === 'remote-junit' ? ['console-jar'] : []),
            ...(id === 'remote-selenium' ? ['runner'] : []),
            ...(id === 'remote-pytest' ? ['additional-args'] : []),
            ...(id === 'remote-playwright'
              ? ['browser', 'test', 'report-granularity', 'reportGranularity', 'report-exclude-prefix', 'reportExcludePrefix']
              : []),
          ].includes(k),
      );
      if (extra.length) throw new Error(`${id} unsupported scenario settings: ${extra.join(', ')}`);
      if (id === 'remote-junit' && (typeof scenario['console-jar'] !== 'string' || !scenario['console-jar']))
        throw new Error('remote-junit requires a test JAR and console-jar');
      if (id === 'remote-selenium' && scenario.runner !== 'pytest')
        throw new Error(
          'remote-selenium only supports explicit pytest runner; other runners require their native delegate',
        );
      const files: string[] = [];
      for (const value of [scenario.files, config.files]) {
        if (value === undefined) continue;
        if (!Array.isArray(value) || value.some((file) => typeof file !== 'string'))
          throw new Error('Remote files must be a list of relative paths');
        files.push(...value);
      }
      if (id === 'remote-junit') files.push(scenario['console-jar'] as string);
      const selection = id === 'remote-pytest'
        ? pytestArgs(config.concurrency,scenario['additional-args']).map(arg=>' '+quote(arg)).join('')
        : '';
      for (const file of files)
        if (!relativeResource(file)) throw new Error('Remote resources must be relative paths inside the project');
      if (new Set(files).size !== files.length || files.some((file) => reserved.has(file.split('/')[0])))
        throw new Error('Duplicate or reserved remote resource path');
      for (const key of ['concurrency', 'iterations', 'ramp-up', 'hold-for', 'throughput', 'steps', 'distributed'])
        if (config[key] !== undefined && !(id === 'remote-pytest' && key==='concurrency') && !(id === 'remote-playwright' && ['concurrency', 'iterations'].includes(key)))
          throw new Error(`${id} does not yet support execution ${key}`);
      for (const key of ['cmdline', 'properties', 'gui', 'system-properties'])
        if (settings[key] !== undefined) throw new Error(`${id} does not yet support ${key}`);
      if (settings['bridge-token'] !== undefined && typeof settings['bridge-token'] !== 'string')
        throw new Error('bridge-token must be a string');
      const project = typeof config.projectDir === 'string' ? config.projectDir : process.cwd();
      const bridge = new Bridge(url, settings['bridge-token'] as string | undefined);
      const script = resolve(project, scenario.script);
      const remoteOS = settings['remote-os'] ?? process.env.REMOTE_OS;
      if (remoteOS !== undefined && (typeof remoteOS !== 'string' || remoteOS.toLowerCase() !== 'linux'))
        throw new Error('Remote native executors require a Linux worker');
      const python = id === 'remote-pytest' || id === 'remote-selenium',
        playwright = id === 'remote-playwright',
        jmeter = id === 'remote-jmeter';
      const reportName = jmeter
        ? 'kpi.jtl'
        : playwright
          ? 'report.json'
          : id === 'remote-junit'
            ? 'TEST-junit-jupiter.xml'
            : 'report.xml';
      const identity = {
        scenarioId: config.scenarioId,
        ...(typeof config.scenarioName === 'string' ? { scenarioRef: config.scenarioName } : {}),
        executor: id,
      };
      const options = playwright ? playwrightOptions(scenario, { ...config, concurrency: config.concurrency ?? 1 }) : undefined;
      if (options) {
        if (!options.args.includes('--repeat-each')) options.args.push('--repeat-each', '1');
        for (const [key, flag] of [['browser', '--project'], ['test', '--grep']] as const) {
          const value = scenario[key];
          if (value === undefined) continue;
          if (typeof value !== 'string' || !value.trim() || /\p{Cc}/u.test(value))
            throw new Error(`remote-playwright ${key} requires a nonempty string without control characters`);
          options.args.push(flag + '=' + value);
        }
      }
      const reporting = options?.explicit ? options : undefined;
      const journal = new CaseJournal(playwright ? 'playwright-json' : 'junit-xml', identity, reporting);
      const cursor = new FileCursor();
      let dir = '',
        remote = '',
        pid: number | undefined,
        done = false,
        remoteExited = false,
        terminalError: Error | undefined;
      let reader: ReturnType<typeof createReplayReader> | undefined, finalTimeout: AbortSignal | undefined;
      const suiteChunks: Buffer[] = [];
      let junitCases: number | undefined,
        suiteTail = '';
      async function poll(ctx: LifecycleContext, signal: AbortSignal) {
        if (jmeter) {
          const path = join(dir, reportName);
          const eof = await cursor.poll(bridge, remote + '/' + reportName, signal, async (bytes) => {
            await appendFile(path, bytes);
          });
          const routed: LifecycleContext = {
            ...ctx,
            signal,
            emit: async (event: SampleEvent) => ctx.emit({ ...event, executor: id }),
          };
          await reader!.poll(routed, remoteExited && eof && cursor.offset > 0);
          return eof;
        }
        if (python || playwright)
          return cursor.poll(bridge, remote + '/cases.ndjson', signal, (bytes) => journal.append(bytes, ctx));
        const eof = await cursor.poll(bridge, remote + '/' + reportName, signal, async (bytes) => {
          if (junitCases !== undefined) {
            if (bytes.toString().trim()) throw new Error('Remote JUnit report changed after its suite closed');
          } else {
            suiteChunks.push(bytes);
            suiteTail = (suiteTail + bytes.toString('latin1')).slice(-64);
          }
        });
        if (
          eof &&
          junitCases === undefined &&
          (remoteExited || /<\/testsuites?>\s*$/.test(suiteTail)) &&
          cursor.offset
        ) {
          junitCases = (await journal.finish(Buffer.concat(suiteChunks), ctx)).attempts;
          suiteChunks.length = 0;
        }
        return eof;
      }
      return {
        async prepare(context) {
          const info = await bridge.call('/info', { signal: context.signal });
          if (
            info?.os !== 'linux' ||
            typeof info.rootPath !== 'string' ||
            !/^\/[A-Za-z0-9_./-]*$/.test(info.rootPath) ||
            info.rootPath.split('/').includes('..')
          )
            throw new Error('Bridge must provide a safe Linux rootPath');
          remote = `${info.rootPath.replace(/\/$/, '')}/miniperf-${randomUUID()}`;
          dir = await mkdtemp(join(tmpdir(), 'miniperf-remote-'));
          if (jmeter)
            reader = createReplayReader({
              'data-file': join(dir, reportName),
              scenarioId: config.scenarioId,
              scenarioName: config.scenarioName,
            });
          const mkdir = async (path: string) => {
            await bridge.command('mkdir -p ' + quote(path), true, undefined, context.signal);
          };
          const upload = (path: string, data: Buffer) => bridge.upload(remote + '/' + path, data, context.signal);
          await mkdir(remote);
          const { directory, scriptName } = await uploadResources(
            project,
            script,
            files,
            id,
            context.signal,
            (path) => mkdir(remote + '/' + path),
            upload,
          );
          if (id === 'remote-junit' && !directory && !scriptName.endsWith('.jar'))
            throw new Error('remote-junit requires a test JAR or a compiled class directory');
          if (python) await upload('miniperf_cases.py', Buffer.from(pytestReporter));
          if (playwright) await upload('miniperf_cases.cjs', Buffer.from(playwrightReporter(!!reporting)));
          const path = remote + '/' + scriptName;
          const working = playwright ? (directory ? path : posix.dirname(path)) : remote;
          const entry = quote(path),
            report = quote(remote + '/' + reportName);
          let nativeCommand: string;
          if (jmeter) nativeCommand = `jmeter -n -t ${entry} -l ${report} -Jjmeter.save.saveservice.autoflush=true`;
          else if (python)
            nativeCommand = `python -m pytest -p miniperf_cases${selection} ${entry} --junitxml=${report}`;
          else if (playwright) {
            // Playwright treats bare file arguments as case-insensitive regular expressions.
            const spec = directory ? '' : quote('/' + caseFilePattern(path) + '/');
            const args = options?.args.map(quote).join(' ') ?? '';
            nativeCommand = `env PLAYWRIGHT_JSON_OUTPUT_NAME=${report} npx --no-install playwright test ${spec} --reporter=${quote(remote + '/miniperf_cases.cjs,json')} ${args}`;
          } else
            nativeCommand = `java -jar ${quote(remote + '/' + scenario['console-jar'])} execute --class-path ${entry} --scan-class-path --reports-dir ${quote(remote)} --disable-ansi-colors`;
          // Record the actual engine exit status for a separate, explicit final verdict.
          const wrapper = `#!/bin/sh\ncd ${quote(working)} || exit 1\nsetsid ${nativeCommand} &\nchild=$!\nstop_child() {\n  trap '' TERM INT\n  kill -TERM "-$child" 2>/dev/null\n  i=0\n  while kill -0 "-$child" 2>/dev/null; do\n    if [ "$i" -ge 10 ]; then kill -KILL "-$child" 2>/dev/null; break; fi\n    sleep 0.1; i=$((i + 1))\n  done\n  wait "$child"; exit 143\n}\ntrap stop_child TERM INT\nwait "$child"\ncode=$?\nprintf '%s' "$code" > ${quote(`${remote}/exit.status`)}\n`;
          await bridge.upload(`${remote}/run.sh`, Buffer.from(wrapper), context.signal);
        },
        async startup(context) {
          const response = await bridge.command(`sh ${quote(`${remote}/run.sh`)}`, false, remote, context.signal);
          if (!Number.isSafeInteger(response.pid) || Number(response.pid) < 1)
            throw new Error('Bridge did not return a valid process ID');
          pid = Number(response.pid);
        },
        async check(context) {
          if (done) {
            if (terminalError) throw terminalError;
            return true;
          }
          if (pid === undefined) throw new Error('Remote process was not started');
          if (!remoteExited) {
            const status = await bridge.read(
              (attempt) => bridge.command(`ps -p ${pid} -o pid=`, true, remote, attempt),
              context.signal,
            );
            if (
              typeof status.output !== 'string' ||
              (status.output.trim() !== '' && status.output.trim() !== String(pid))
            )
              throw new Error('Invalid bridge process status');
            remoteExited = status.output.trim() === '';
            if (remoteExited) finalTimeout = AbortSignal.timeout(30000);
          }
          const signal = finalTimeout ? AbortSignal.any([context.signal, finalTimeout]) : context.signal;
          if (!(await poll(context, signal)) || !remoteExited) return false;
          const status = (await bridge.pull(remote + '/exit.status', signal, 3)).toString();
          if (!/^\d{1,3}$/.test(status) || Number(status) > 255)
            throw new Error('Remote process exit status unavailable');
          let completedFailure = false;
          if (jmeter) {
            if (!reader!.seen) throw new Error(id + ' result is missing or empty');
          } else if (id === 'remote-junit') {
            if (junitCases === undefined || (junitCases === 0 && Number(status) === 0))
              throw new Error(id + ' result is missing or empty');
          } else {
            const data = await bridge.pull(remote + '/' + reportName, signal);
            if (!data.length) throw new Error(id + ' result is missing');
            const result = await journal.finish(data, context);
            if (!result.attempts && Number(status) === 0) throw new Error(id + ' produced no test cases');
            completedFailure = !!reporting && Number(status) === 1 && result.completed && result.measurements > 0;
          }
          done = true;
          if (Number(status) !== 0 && !completedFailure) {
            terminalError = new Error(id + ' exited ' + status);
            throw terminalError;
          }
          return true;
        },
        async shutdown(context) {
          if (pid === undefined || done || remoteExited) return;
          const signal = AbortSignal.timeout(7000);
          const identity = await bridge.read(
            (attempt) => bridge.command(`ps -p ${pid} -o args=`, true, remote, attempt),
            signal,
          );
          if (typeof identity.output !== 'string') throw new Error('Remote process identity is unavailable');
          if (identity.output.trim()) {
            if (![`sh ${remote}/run.sh`, `/bin/sh ${remote}/run.sh`].includes(identity.output.trim()))
              throw new Error('Remote process identity changed; refusing to signal it');
            await bridge.command(`kill -TERM ${pid}`, true, remote, signal);
            for (;;) {
              const status = await bridge.read(
                (attempt) => bridge.command(`ps -p ${pid} -o pid=`, true, remote, attempt),
                signal,
              );
              if (typeof status.output !== 'string') throw new Error('Invalid bridge process status');
              if (!status.output.trim()) break;
              if (status.output.trim() !== String(pid)) throw new Error('Invalid bridge process status');
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
          if (context.signal.aborted) {
            const flush = AbortSignal.timeout(2000);
            const drained = await poll({ ...context, signal: flush }, flush);
            if (!drained)
              await context.emit({
                kind: 'diagnostic',
                timestamp: Date.now(),
                message: 'Remote cancellation reached its final range-read budget',
              });
          }
        },
        async postProcess() {
          if (dir) await rm(dir, { recursive: true, force: true });
        },
      };
    },
  };
}
export const remoteExecutors: Record<string, LifecycleModule> = {
  'remote-jmeter': executor('remote-jmeter'),
  'remote-junit': executor('remote-junit'),
  'remote-pytest': executor('remote-pytest'),
  'remote-selenium': executor('remote-selenium'),
  'remote-playwright': executor('remote-playwright'),
};
