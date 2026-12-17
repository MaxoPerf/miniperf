import {pytestArgs} from './functional/pytest-options.js';
import { durationMs } from '../plan.js';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { posix, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LifecycleContext, LifecycleInstance, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { createReplayReader } from './replay.js';
import { Bridge, FileCursor, HttpFailure, MAX_FILE, TransportFailure } from './remote/bridge.js';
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
      const playwright = id === 'remote-playwright';
      let hold = 0;
      if (playwright && (config['hold-for'] !== undefined || config.holdFor !== undefined)) {
        if (config['hold-for'] !== undefined && config.holdFor !== undefined)
          throw Error('Use only one of holdFor and hold-for');
        hold = durationMs(config['hold-for'] !== undefined ? config['hold-for'] : config.holdFor);
        if (!Number.isSafeInteger(hold) || hold < 1 || hold > 2147483647)
          throw Error('Remote Playwright holdFor requires 1..2147483647 whole milliseconds');
        if (config.iterations === null || config.concurrency === null)
          throw Error('Playwright concurrency and iterations must be positive integers');
      }
      const unsupported = ['ramp-up', 'throughput', 'steps', 'distributed'];
      if (playwright) unsupported.push(
        'duration', 'rampUp', 'arrivalRate', 'arrival-rate', 'rampWorkers', 'ramp-workers',
        'initialConcurrency', 'initial-concurrency',
      );
      else unsupported.push('hold-for', 'iterations');
      if (!playwright && id !== 'remote-pytest') unsupported.push('concurrency');
      for (const key of unsupported)
        if (config[key] !== undefined) throw new Error(`${id} does not yet support execution ${key}`);
      const outputs = hold ? new Set([...reserved, 'miniperf_timed.cjs', 'playwright-batch.json']) : reserved;
      for (const file of files)
        if (!relativeResource(file)) throw new Error('Remote resources must be relative paths inside the project');
      if (new Set(files).size !== files.length || files.some((file) => outputs.has(file.split('/')[0])))
        throw new Error('Duplicate or reserved remote resource path');
      for (const key of ['cmdline', 'properties', 'gui', 'system-properties'])
        if (settings[key] !== undefined) throw new Error(`${id} does not yet support ${key}`);
      if (settings['bridge-token'] !== undefined && typeof settings['bridge-token'] !== 'string')
        throw new Error('bridge-token must be a string');
      const project = typeof config.projectDir === 'string' ? config.projectDir : process.cwd();
      // How long a worker waits without hearing from this CLI before it stops its own run and removes it.
      const orphanMs = settings['orphan-timeout'] === undefined ? 120_000 : durationMs(settings['orphan-timeout']);
      if (!Number.isSafeInteger(orphanMs) || orphanMs < 1000 || orphanMs % 1000)
        throw new Error('orphan-timeout requires a whole number of seconds, at least 1');
      const bridge = new Bridge(url, settings['bridge-token'] as string | undefined);
      const script = resolve(project, scenario.script);
      const remoteOS = settings['remote-os'] ?? process.env.REMOTE_OS;
      if (remoteOS !== undefined && (typeof remoteOS !== 'string' || remoteOS.toLowerCase() !== 'linux'))
        throw new Error('Remote native executors require a Linux worker');
      const python = id === 'remote-pytest' || id === 'remote-selenium',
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
        launched = false,
        heartbeat = 0,
        settled = false,
        done = false,
        remoteExited = false,
        terminalError: Error | undefined;
      let reader: ReturnType<typeof createReplayReader> | undefined, finalTimeout: AbortSignal | undefined;
      let launching: Promise<void> | undefined;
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
          // JUnit writes the worker's wall clock without a zone. Stamp the worker's own offset on each suite.
          const zone = await bridge.pull(remote + '/zone.offset', signal, 4096).then(
            (data) => /^([+-]\d\d)(\d\d)\s*$/.exec(data.toString()),
            (error) => {
              if (!(error instanceof HttpFailure && error.status === 404)) throw error;
              return null;
            },
          );
          let report = Buffer.concat(suiteChunks);
          if (zone)
            report = Buffer.from(
              report.toString().replace(/(<testsuite\b[^>]*?\stimestamp="\d{4}-\d\d-\d\dT[\d:.]+)"/g, `$1${zone[1]}:${zone[2]}"`),
            );
          junitCases = (await journal.finish(report, ctx)).attempts;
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
          if (object(value).captureErrorBodies === true)
            await context.emit({kind: 'diagnostic', timestamp: Date.now(), executor: id,
              message: 'Remote bridge results carry no failed-exchange bodies; request observations remain enabled.'});
          const { directory, scriptName } = await uploadResources(
            project,
            script,
            files,
            id,
            context.signal,
            (path) => mkdir(remote + '/' + path),
            upload,
            outputs,
          );
          if (id === 'remote-junit' && !directory && !scriptName.endsWith('.jar'))
            throw new Error('remote-junit requires a test JAR or a compiled class directory');
          if (python) await upload('miniperf_cases.py', Buffer.from(pytestReporter));
          if (playwright) await upload('miniperf_cases.cjs', Buffer.from(playwrightReporter(!!reporting, !!hold)));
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
            const selection = `${spec} --reporter=${quote(remote + '/miniperf_cases.cjs,json')} ${args}`;
            if (hold) {
              await upload('miniperf_timed.cjs', await readFile(new URL('./remote/playwright-timed.cjs', import.meta.url)));
              nativeCommand = `node ${quote(remote + '/miniperf_timed.cjs')} ${hold} ${config.iterations === undefined ? 'repeat' : 'bounded'} ${selection}`;
            } else nativeCommand = `env PLAYWRIGHT_JSON_OUTPUT_NAME=${report} npx --no-install playwright test ${selection}`;
          } else
            nativeCommand = `java -jar ${quote(remote + '/' + scenario['console-jar'])} execute --class-path ${entry} --scan-class-path --reports-dir ${quote(remote)} --disable-ansi-colors`;
          // Record the actual engine exit status for a separate, explicit final verdict.
          // The launch directory makes a duplicated launch request a no-op. The lease watchdog covers a
          // controller that can no longer reach this worker (partition, expired credentials, bridge restart).
          const wrapper = `#!/bin/sh
if ! mkdir ${quote(`${remote}/.miniperf-launch`)} 2>/dev/null; then
  # A repeated launch request. Stand in for the first one, so the bridge may report either process ID.
  owner=; i=0
  while [ -z "$owner" ] && [ "$i" -lt 50 ]; do
    owner=$(cat ${quote(`${remote}/run.pid`)} 2>/dev/null); [ -n "$owner" ] || sleep 0.1; i=$((i + 1))
  done
  [ -n "$owner" ] || exit 0
  trap 'kill -TERM "$owner" 2>/dev/null' TERM INT
  while kill -0 "$owner" 2>/dev/null; do sleep 0.2; done
  exit 0
fi
printf '%s' "$$" > ${quote(`${remote}/run.pid`)}
cd ${quote(working)} || exit 1
date +%z > ${quote(`${remote}/zone.offset`)}
setsid ${nativeCommand} >${quote(`${remote}/worker.log`)} 2>&1 &
child=$!
: > ${quote(`${remote}/.miniperf-lease`)}
(
  while sleep 1; [ -f ${quote(`${remote}/.miniperf-lease`)} ]; do
    seen=$(stat -c %Y ${quote(`${remote}/.miniperf-lease`)} 2>/dev/null) || break
    [ $(($(date +%s) - seen)) -le ${orphanMs / 1000} ] && continue
    if kill -0 "-$child" 2>/dev/null; then
      kill -TERM "-$child" 2>/dev/null; sleep 5; kill -KILL "-$child" 2>/dev/null
    fi
    rm -rf -- ${quote(remote)}
  done
) </dev/null >/dev/null 2>&1 &
stop_child() {
  trap '' TERM INT
  kill -TERM "${hold ? '' : '-'}$child" 2>/dev/null
  i=0
  while kill -0 "-$child" 2>/dev/null; do
    if [ "$i" -ge ${hold ? 40 : 10} ]; then kill -KILL "-$child" 2>/dev/null; break; fi
    sleep 0.1; i=$((i + 1))
  done
  wait "$child"; exit 143
}
trap stop_child TERM INT
wait "$child"
code=$?
printf '%s' "$code" > ${quote(`${remote}/exit.status`)}
`;
          await bridge.upload(`${remote}/run.sh`, Buffer.from(wrapper), context.signal);
        },
        async startup(context) {
          context.signal.throwIfAborted();
          launched = true;
          // A timed worker may be running before the PID response arrives. Keep the
          // bounded launch alive during cancellation so shutdown can verify its owner.
          launching = bridge.command(`sh ${quote(`${remote}/run.sh`)}`, false, remote, hold ? undefined : context.signal)
            .then((response) => {
              if (!Number.isSafeInteger(response.pid) || Number(response.pid) < 1)
                throw new Error('Bridge did not return a valid process ID');
              pid = Number(response.pid);
            });
          await launching;
        },
        async check(context) {
          if (done) {
            if (terminalError) throw terminalError;
            return true;
          }
          if (pid === undefined) throw new Error('Remote process was not started');
          if (!remoteExited) {
            if (Date.now() - heartbeat >= Math.min(orphanMs / 4, 15_000)) {
              // A missed heartbeat is not a run failure; the status query below reports real transport errors.
              if (heartbeat)
                await bridge
                  .command('touch -c ' + quote(remote + '/.miniperf-lease'), true, remote, context.signal)
                  .catch(() => context.signal.throwIfAborted());
              heartbeat = Date.now();
            }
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
          const workerLog = async () => {
            const log = (await bridge.pull(remote + '/worker.log', signal, MAX_FILE).catch(() => Buffer.alloc(0))).toString().trim();
            return log ? ': ' + log.slice(-1500) : '';
          };
          const status = (await bridge.pull(remote + '/exit.status', signal, 3).catch(async (error) => {
            if (!(error instanceof HttpFailure && error.status === 404)) throw error;
            throw new Error(`${id} worker ended without an exit status${await workerLog()}`);
          })).toString();
          if (!/^\d{1,3}$/.test(status) || Number(status) > 255)
            throw new Error('Remote process exit status unavailable');
          if (hold && status === '124')
            throw Error('Remote Playwright finished without a completed test. Check selectors or increase holdFor.');
          if (hold && Number(status) > 1)
            throw Error('Remote Playwright timed worker failed before report reconciliation (exit ' + status + ')');
          let completedFailure = false;
          if (jmeter) {
            if (!reader!.seen) throw new Error(`${id} result is missing or empty (exit ${status})${await workerLog()}`);
          } else if (id === 'remote-junit') {
            if (junitCases === undefined || (junitCases === 0 && Number(status) === 0))
              throw new Error(id + ' result is missing or empty');
          } else {
            const data = await bridge.pull(remote + '/' + reportName, signal).catch(async (error) => {
              if (!(error instanceof HttpFailure && error.status === 404)) throw error;
              // The worker never wrote a report: surface its own launch error instead of the 404.
              throw new Error(`${id} exited ${status} without a result report${await workerLog()}`);
            });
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
          if (hold && launching) await launching;
          // A cancelled or timed-out launch may have started the worker before its reply arrived.
          // The wrapper records its own PID first, so recover it and let the identity check below vouch for it.
          if (pid === undefined && launched) {
            const text = await bridge.pull(remote + '/run.pid', AbortSignal.timeout(3000), 16).then(
              (data) => data.toString(),
              () => '',
            );
            if (/^\d{1,10}$/.test(text) && Number(text) > 0) pid = Number(text);
          }
          if (pid === undefined && launched && !done && !remoteExited) {
            // The worker may still be starting and cannot be signalled; keep its directory.
            process.emitWarning('Remote worker state is unresolved; leaving ' + remote + ' in place');
            return;
          }
          if (pid === undefined || done || remoteExited) {
            settled = true;
            return;
          }
          try {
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
          } catch (error) {
            if (!(error instanceof HttpFailure || error instanceof TransportFailure || error instanceof DOMException)) throw error;
            // Best effort only: never hang or fail the CLI, but tell the operator exactly what to clean.
            process.emitWarning(
              `Could not stop the remote process (pid ${pid}) on ${bridge.origin}: ${(error as Error).message}. ` +
                `The worker stops the run and removes ${remote} (run ${posix.basename(remote)}) after ` +
                `${orphanMs / 1000}s without contact; check there if the worker host itself is unhealthy`,
            );
            return;
          }
          if (context.signal.aborted) {
            const flush = AbortSignal.timeout(2000);
            const finalContext = { ...context, signal: flush };
            const drained = await poll(finalContext, flush);
            // Projects with retries deliberately withhold the live journal. Recover
            // sealed attempts from the same deadline-bound final read on cancellation.
            if (hold && drained) {
              const data = await bridge.pull(remote + '/' + reportName, flush).catch(() => undefined);
              if (data?.length) await journal.finish(data, finalContext);
              else await context.emit({
                kind: 'diagnostic',
                timestamp: Date.now(),
                message: 'Remote Playwright cancellation could not read the final report. Only live results are available.',
              });
            }
            if (!drained)
              await context.emit({
                kind: 'diagnostic',
                timestamp: Date.now(),
                message: 'Remote cancellation reached its final range-read budget',
              });
          }
          settled = true;
        },
        async postProcess() {
          if (dir) await rm(dir, { recursive: true, force: true });
          // The worker's run directory holds uploads and reports of up to 64 MiB. Remove it once the
          // process is known to be gone; a failure is reported, never silently left behind.
          if (remote && (settled || !launched)) {
            try {
              await bridge.command('rm -rf -- ' + quote(remote), true, undefined, AbortSignal.timeout(10000));
            } catch {
              process.emitWarning(`Could not remove the remote run directory ${remote} on ${bridge.origin}`);
            }
          }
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
