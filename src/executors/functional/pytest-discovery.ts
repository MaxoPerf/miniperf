import { functionalCommand } from '../../prerequisites/functional.js';
import { pythonChildEnvironment } from '../../prerequisites/python-environment.js';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';

export type PytestFramework = 'pytest' | 'selenium' | 'apiritif';
export interface PytestCase { id:string; selector:string; root:string }
const plugin = 'miniperf_case_selection';

const python = `import json
import os
import pytest


started = False


def reject(reason):
    # A rejected admission must never publish JUnit's own collection-error row as a user case.
    try:
        os.unlink(os.environ['MINIPERF_CASE_MANIFEST'])
    except FileNotFoundError:
        pass
    raise pytest.UsageError(reason)


def check_scope(name, scope):
    if scope != 'function':
        reject("fixture %s has %s scope; use whole-suite execution" % (name, scope))


@pytest.hookimpl(tryfirst=True)
def pytest_fixture_setup(fixturedef, request):
    if os.environ.get('MINIPERF_INDEPENDENT_FIXTURES') == '1':
        check_scope(fixturedef.argname, request.scope)


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_protocol(item):
    global started
    expected = os.environ.get('MINIPERF_SELECTED_NODE')
    if expected:
        if started or item.nodeid != expected:
            reject("pytest attempted to run a different or repeated case")
        started = True


def pytest_collection_finish(session):
    strict = os.environ.get('MINIPERF_INDEPENDENT_FIXTURES') == '1'
    options = session.config.option
    nested_or_retry = any(getattr(options, name, None) for name in ('numprocesses', 'reruns', 'force_reruns', 'force_flaky'))
    if strict and nested_or_retry:
        reject("nested workers and retries require whole-suite execution")
    cases = []
    for item in session.items:
        if strict:
            if not isinstance(item, pytest.Function):
                reject("custom pytest items require whole-suite execution")
            if item.get_closest_marker('flaky') and (session.config.pluginmanager.hasplugin('rerunfailures') or session.config.pluginmanager.hasplugin('flaky')):
                reject("case retries require whole-suite execution")
            for name, definitions in item._fixtureinfo.name2fixturedefs.items():
                if definitions:
                    check_scope(name, definitions[-1].scope)
            for name, scope in getattr(getattr(item, 'callspec', None), '_arg2scope', {}).items():
                check_scope(name, scope.value)
        path, sep, suffix = item.nodeid.partition('::')
        cases.append(dict(id=item.nodeid, selector=str(item.path) + sep + suffix))
    expected = os.environ.get('MINIPERF_SELECTED_NODE')
    if expected and [case['id'] for case in cases] != [expected]:
        reject("selected pytest case differs from its native discovery result")
    with open(os.environ['MINIPERF_CASE_MANIFEST'], 'w', encoding='utf-8') as stream:
        json.dump(dict(root=str(session.config.rootpath), cases=cases), stream)
`;

export function preparePytestSelection(dir: string) {
  return writeFile(join(dir, plugin+'.py'), python, {mode:0o600});
}
export function pytestSelectionEnv(dir: string, framework: PytestFramework, expected = '', env:NodeJS.ProcessEnv=process.env) {
  return {
    PYTHONPATH:[dir, env.PYTHONPATH].filter(Boolean).join(delimiter),
    MINIPERF_CASE_MANIFEST:join(dir,'collection.json'),
    MINIPERF_SELECTED_NODE:expected,
    MINIPERF_INDEPENDENT_FIXTURES:framework === 'pytest' ? '' : '1',
  };
}
export const selectionPluginArgs = ['-p', plugin];

export async function discoverPytest(command: string, cwd: string, script: string, framework:PytestFramework, signal:AbortSignal): Promise<PytestCase[]> {
  signal.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-collect-'));
  try {
    await preparePytestSelection(dir);
    const env=await pythonChildEnvironment(command,cwd,process.env,signal);
    signal.throwIfAborted();
    const invocation = functionalCommand('pytest',command,[resolve(cwd,script),'--collect-only','-q',...selectionPluginArgs],env);
    const child = spawn(invocation.file,invocation.args,{
      cwd,env:{...invocation.env,...pytestSelectionEnv(dir,framework,'',invocation.env)},stdio:['ignore','pipe','pipe'],detached:process.platform !== 'win32',
    });
    let diagnostics = '', timer: ReturnType<typeof setTimeout> | undefined;
    for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk => {diagnostics=(diagnostics+chunk).slice(-8192);});
    const kill = (sig:NodeJS.Signals) => {
      if (!child.pid) return;
      try { if (process.platform !== 'win32') process.kill(-child.pid,sig); else child.kill(sig); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    };
    const abort = () => { kill('SIGTERM'); timer=setTimeout(()=>kill('SIGKILL'),3000); };
    signal.addEventListener('abort',abort,{once:true});
    try {
      const code = await new Promise<number|null>((done,reject) => {
        child.once('error',reject); child.once('close',done);
        if (signal.aborted) abort();
      });
      signal.throwIfAborted();
      if (code !== 0) throw new Error(`${framework} pytest discovery exited ${code}: ${diagnostics.trim()}`);
    } finally { signal.removeEventListener('abort',abort); clearTimeout(timer); }

    const manifest = join(dir,'collection.json');
    if ((await stat(manifest)).size > 16 * 1024 * 1024) throw new Error('pytest discovery exceeds 16 MiB');
    const {root,cases} = JSON.parse(await readFile(manifest,'utf8'));
    if (typeof root !== 'string' || !isAbsolute(root) || !Array.isArray(cases) || !cases.length ||
        cases.some(item => !item || typeof item.id !== 'string' || !item.id || typeof item.selector !== 'string' || !isAbsolute(item.selector)) ||
        new Set(cases.map(item => item.id)).size !== cases.length) throw new Error('pytest discovery returned invalid or duplicate case IDs');
    return cases.map(({id,selector}) => ({root,id,selector}));
  } finally { await rm(dir,{recursive:true,force:true}); }
}
