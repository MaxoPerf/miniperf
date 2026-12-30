// Exercise the archive as a consumer. Only the explicit live evaluation command
// opts into a model. CI uses the fixture provider and real installed drivers.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {stopChild} from '../../dist/stop-child.js';

export function requireLiveProvider(env) {
  if (env.LIVE_PROVIDER !== 'codex' || !env.LIVE_MODEL?.trim() || env.LIVE_ENDPOINT)
    throw Error('Set LIVE_PROVIDER=codex and LIVE_MODEL with LIVE_ENDPOINT unset for --controls');
}

// Engine hosts and the Codex provider can start their own process groups.
// Capture those before terminating the runner, while the parent links still exist.
function detachedGroups(root) {
  const rows=execFileSync('ps',['-A','-o','pid=,ppid=,pgid='],{encoding:'utf8',timeout:3000})
    .trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number));
  const descendants=new Set([root]);
  for (const parent of descendants)
    for (const [pid,ppid] of rows) if (parent===ppid) descendants.add(pid);
  return rows.filter(([pid,,pgid])=>pid!==root && pid===pgid && descendants.has(pid)).map(([pid])=>pid);
}

export async function runQualificationCommand(file,args,options,signal) {
  signal.throwIfAborted();
  const child=spawn(file,args,{stdio:'inherit',detached:process.platform!=='win32',...options});
  const closed=once(child,'close');
  let stopping;
  const abort=()=>{
    stopping=(async()=>{
      let detached=[];
      try {
        if (child.pid && process.platform!=='win32')
          detached=detachedGroups(child.pid).map(pid=>stopChild({pid},Promise.resolve(),1000));
      } finally {
        await Promise.all([...detached,stopChild(child,closed,1000)]);
      }
    })();
    // The child can close while detached groups are still terminating.
    stopping.catch(()=>{});
  };
  signal.addEventListener('abort',abort,{once:true});
  try {
    const [code,reason]=await closed;
    signal.throwIfAborted();
    if(code!==0) throw Error(file+' exited with '+(reason??code));
  } finally {
    signal.removeEventListener('abort',abort);
    await stopping;
  }
}

export async function qualifyControls(live=false) {
  if(live) requireLiveProvider(process.env);
  const root=join(process.env.RUNNER_TEMP || process.env.XDG_CACHE_HOME || join(homedir(),'.cache'),'miniperf');
  await mkdir(root,{recursive:true});
  const interrupted=new AbortController();
  const cancel=signal=>interrupted.abort(Error('Qualification interrupted by '+signal));
  const signals=['SIGTERM','SIGINT','SIGHUP'];
  for(const name of signals) process.on(name,cancel);
  let dir;
  try {
    dir=await mkdtemp(join(root,'q-'));
    const env={...process.env,TMPDIR:dir,TEMP:dir,TMP:dir};
    const cache=env.npm_config_cache || join(dir,'npm-cache');
    const run=(file,args,options,timeout)=>runQualificationCommand(file,args,options,
      AbortSignal.any([interrupted.signal,AbortSignal.timeout(timeout)]));
    await run(process.execPath,['--input-type=module','-e',
      "import {packCli} from './scripts/cli-archive.mjs'; await packCli(process.argv[1])",dir],
      {env:{...env,npm_config_cache:cache}},180000);
    const archives=(await readdir(dir)).filter(name=>name.endsWith('.tgz'));
    assert.equal(archives.length,1,'Expected one CLI archive');
    const archive=join(dir,archives[0]);
    const digest=createHash('sha256').update(await readFile(archive)).digest('hex');
    await run('npm',['install','--prefix',dir,'--no-save','--no-package-lock','--no-audit',
      '--no-fund','--ignore-scripts','--prefer-offline',archive],{
        cwd:dir,env:{PATH:env.PATH,NODE_EXTRA_CA_CERTS:env.NODE_EXTRA_CA_CERTS,HOME:dir,TMPDIR:dir,TEMP:dir,TMP:dir,npm_config_cache:cache,
          npm_config_userconfig:join(dir,'empty.npmrc'),npm_config_globalconfig:join(dir,'empty-global.npmrc')},
      },180000);
    const cli=join(dir,'node_modules/@maxoperf/miniperf/dist/cli.js');
    const revision=(await readFile('scripts/runtime-plugins.rev','utf8')).trim();
    assert.match(revision,/^[0-9a-f]{40}$/);
    const module=await readFile(join(cli,'../executors/runtime-plugins-revision.js'),'utf8');
    assert.ok(module.includes("'"+revision+"'"),'The installed package has a stale plugin revision');
    console.log(JSON.stringify({sha256:digest,pluginRevision:revision,platform:process.platform,arch:process.arch,
      drivers:env.MINIPERF_CONTROL_DRIVERS??'all',provider:live?'codex':'fixture'}));
    await run(process.execPath,['--test','--test-concurrency=1','--test-reporter=./scripts/ci/require-all-tests.mjs',
      'test/qualify-control-effects.mjs','test/qualify-control-shop.mjs',
      'test/qualify-mode-parity-standalone.mjs',
      'test/control-parity.test.mjs','test/control-native-extensions.test.mjs',
      ...(live ? ['test/qualify-control-compiled.mjs'] : [])],{
      env:{...env,MINIPERF_CONTROL_CLI:cli,MINIPERF_LIVE_CONTROLS:live?'codex':''},
    },40*60*1000);
  } finally {
    try { if(dir) await rm(dir,{recursive:true,force:true}); }
    finally { for(const name of signals) process.off(name,cancel); }
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await qualifyControls();
