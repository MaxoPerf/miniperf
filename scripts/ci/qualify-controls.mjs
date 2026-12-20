// Exercise the archive as a consumer. Only the explicit live evaluation command
// opts into a model. CI uses the fixture provider and real installed drivers.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {packCli} from '../cli-archive.mjs';

export async function qualifyControls(live=false){
  const dir=await mkdtemp(join(tmpdir(),'installed-controls-'));
  try{
    const {archives:[archive]}=await packCli(dir);
    const digest=createHash('sha256').update(await readFile(archive)).digest('hex');
    execFileSync('npm',['install','--prefix',dir,'--no-save','--no-package-lock','--no-audit',
      '--no-fund','--ignore-scripts','--prefer-offline',archive],{
        cwd:dir,stdio:'inherit',timeout:180000,
        env:{PATH:process.env.PATH,HOME:dir,TMPDIR:dir,npm_config_cache:process.env.npm_config_cache,
          npm_config_userconfig:join(dir,'empty.npmrc'),npm_config_globalconfig:join(dir,'empty-global.npmrc')},
      });
    const cli=join(dir,'node_modules/@maxoperf/miniperf/dist/cli.js');
    const revision=(await readFile('scripts/runtime-plugins.rev','utf8')).trim();
    assert.match(revision,/^[0-9a-f]{40}$/);
    const module=await readFile(join(cli,'../executors/runtime-plugins-revision.js'),'utf8');
    assert.ok(module.includes("'"+revision+"'"),'The installed package has a stale plugin revision');
    console.log(JSON.stringify({sha256:digest,pluginRevision:revision,platform:process.platform,arch:process.arch,
      drivers:process.env.MINIPERF_CONTROL_DRIVERS??'all',provider:live?'codex':'fixture'}));
    execFileSync(process.execPath,['--test','--test-concurrency=1','--test-reporter=./scripts/ci/require-all-tests.mjs',
      'test/qualify-control-effects.mjs','test/control-parity.test.mjs'],{
      stdio:'inherit',env:{...process.env,MINIPERF_CONTROL_CLI:cli,MINIPERF_LIVE_CONTROLS:live?'codex':''},
    });
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await qualifyControls();
