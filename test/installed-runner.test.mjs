// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
test('installed runner discovers an independent plugin, schedules work and flushes its reporter', {timeout: 180000}, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'miniperf-install-'));
  t.after(() => rm(temp, {recursive:true, force:true}));
  const project = join(temp, 'project'), fixture = join(temp, 'fixture'), home = join(temp, 'home');
  for (const dir of [project, fixture, home]) await mkdir(dir);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  function pack(dir) {
    const data = execFileSync(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], {cwd:dir, encoding:'utf8'});
    return join(temp, JSON.parse(data)[0].filename);
  }
  await writeFile(join(project,'package.json'), '{"name":"example-project","version":"1.0.0","private":true}');
  await writeFile(join(fixture,'package.json'), JSON.stringify({name:'sample-instrument',version:'1.0.0',type:'module',main:'index.js'}));
  await writeFile(join(fixture,'index.js'), `
    import {appendFileSync} from 'node:fs';
    import {join} from 'node:path';
    const record = (line) => appendFileSync(join(process.env.MINIPERF_EVIDENCE, 'observed'), line + '\\n');
    export default {
      manifest:{id:'instrument',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
        hooks:[],sampleKinds:['case'],controls:[],capabilities:[]},
      contributions:{
        executors:{case:{create(config) {
          const label=config.scenario.label;
          let timer;
          return {
            prepare(){record('prepare '+label)},
            startup(){record('start '+label); timer=setInterval(()=>{},1000); if(config.scenario.startFail) throw new Error('startup refused '+label)},
            async check(ctx){
              if(config.scenario.hang) { record('inflight '+label); await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true})); return true }
              if(config.scenario.fail) throw new Error('hook refused '+label);
              await ctx.emit({kind:'case',timestamp:Date.now(),label}); return true},
            shutdown(){clearInterval(timer);record('stop '+label)},
            postProcess(){record('post '+label)}
          };
        }}},
        reporters:{trace:{onSample(s){record('sample '+s.label)},flush(){record('flush')}}}
      }
    };
  `);
  const packed = [pack(join(root, 'packages/sdk')), pack(root), pack(fixture)];
  // A fresh npm ci can cache tarballs without the registry metadata needed to resolve
  // a new consumer's dependency ranges. Resolve once, then install offline from its lock.
  const prepare = join(temp, 'prepare');
  await mkdir(prepare);
  await copyFile(join(project,'package.json'),join(prepare,'package.json'));
  execFileSync(npm,['install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',...packed],{cwd:prepare,stdio:'pipe'});
  for (const name of ['package.json','package-lock.json']) await copyFile(join(prepare,name),join(project,name));
  execFileSync(npm,['ci','--ignore-scripts','--no-audit','--no-fund','--offline'],{cwd:project,stdio:'pipe'});
  const config = {settings:{plugins:['sample-instrument'],pluginTrust:{allowUnsigned:true},'artifacts-dir':join(project,'artifacts')},
    execution:[{executor:'instrument:case',scenario:'first'}, {executor:'instrument:case',scenario:'later',delay:'20ms'}],
    scenarios:{first:{label:'first'},later:{label:'later'}}, reporting:['instrument:trace']};
  await writeFile(join(project,'test.yml'),stringify(config));
  const executable=join(project, 'node_modules', '.bin', process.platform==='win32'?'miniperf.cmd':'miniperf');
  const child = spawn(executable,['-n', 'test.yml'],{shell:process.platform==='win32',
    cwd:project,env:{...process.env,HOME:home,MINIPERF_EVIDENCE:project},stdio:['ignore','pipe','pipe']});
  let stdout = '', stderr = '';
  child.stdout.on('data', v => {stdout += v}); child.stderr.on('data', v => {stderr += v});
  const [code] = await once(child,'close');
  assert.equal(code,0,stdout+stderr);
  assert.match(stdout,/Completed · 2 samples/);
  const lines = (await readFile(join(project,'observed'),'utf8')).trim().split('\n');
  assert.ok(lines.indexOf('prepare later') < lines.indexOf('start first'));
  assert.ok(lines.indexOf('start first') < lines.indexOf('start later'));
  for (const label of ['first','later']) for (const step of ['prepare','start','sample','stop','post']) {
    assert.equal(lines.filter(line => line === step+' '+label).length,1);
  }
  assert.equal(lines.at(-1),'flush');
  assert.equal(JSON.parse(await readFile(join(project,'artifacts','effective.json'),'utf8')).execution.length,2);

  // A hook of the installed executor throws: cleanup still runs in order and the process exits by itself,
  // although the plugin holds a timer that only shutdown releases.
  await rm(join(project,'observed'));
  await writeFile(join(project,'fail.yml'),stringify({...config,
    execution:[{executor:'instrument:case',scenario:'first'}],scenarios:{first:{label:'first',fail:true}}}));
  const failed = spawnSync(executable,['-n','fail.yml'],{shell:process.platform==='win32',timeout:30000,
    cwd:project,env:{...process.env,HOME:home,MINIPERF_EVIDENCE:project},encoding:'utf8'});
  assert.equal(failed.signal,null,'the run did not exit on its own');
  assert.equal(failed.status,1,failed.stdout+failed.stderr);
  assert.match(failed.stdout,/ERROR: hook refused first[\s\S]*Done performing with code: 1/);
  assert.deepEqual((await readFile(join(project,'observed'),'utf8')).trim().split('\n'),
    ['prepare first','start first','stop first','post first','flush']);

  const observed = async () => (await readFile(join(project,'observed'),'utf8')).trim().split('\n');
  const assertCleanedOnce = lines => {
    for (const label of ['first','second']) for (const step of ['stop','post'])
      assert.equal(lines.filter(line => line === step+' '+label).length, 1, step+' '+label);
    assert.equal(lines.filter(line => line === 'flush').length, 1);
    assert.equal(lines.at(-1), 'flush');
  };
  const pair = (first, second) => stringify({...config, execution:[{executor:'instrument:case',scenario:'first'},{executor:'instrument:case',scenario:'second'}],
    scenarios:{first:{label:'first',...first},second:{label:'second',...second}}});

  // One of two overlapping children fails at startup: both are cleaned up and the first error wins.
  await rm(join(project,'observed'));
  await writeFile(join(project,'startup.yml'), pair({startFail:true}, {}));
  const refused = spawnSync(executable,['-n','startup.yml'],{shell:process.platform==='win32',timeout:30000,
    cwd:project,env:{...process.env,HOME:home,MINIPERF_EVIDENCE:project},encoding:'utf8'});
  assert.equal(refused.status,1,refused.stdout+refused.stderr);
  assert.match(refused.stdout,/startup refused first/);
  assertCleanedOnce(await observed());

  // Sequential mode admits the delayed second group only after the first has been checked.
  await rm(join(project,'observed'));
  await writeFile(join(project,'sequential.yml'), stringify({...config, modules:{local:{sequential:true}}}));
  const ordered = spawnSync(executable,['-n','sequential.yml'],{shell:process.platform==='win32',timeout:30000,
    cwd:project,env:{...process.env,HOME:home,MINIPERF_EVIDENCE:project},encoding:'utf8'});
  assert.equal(ordered.status,0,ordered.stdout+ordered.stderr);
  const order = await observed();
  assert.ok(order.indexOf('prepare later') < order.indexOf('start first'));
  assert.ok(order.indexOf('sample first') < order.indexOf('start later'));
  assert.equal(order.filter(line => line === 'flush').length, 1);

  // SIGINT while both children have a sample in flight: they stop before post-processing and one flush.
  if (process.platform !== 'win32') {
    await rm(join(project,'observed'));
    await writeFile(join(project,'signal.yml'), pair({hang:true}, {hang:true}));
    const running = spawn(executable,['-n','signal.yml'],{cwd:project,env:{...process.env,HOME:home,MINIPERF_EVIDENCE:project},stdio:'ignore'});
    const closed = once(running,'close');
    t.after(() => running.kill('SIGKILL'));
    for (let i = 0; i < 300 && !(await observed().catch(() => [])).includes('inflight second'); i++)
      await new Promise(resolve => setTimeout(resolve, 100));
    running.kill('SIGINT');
    const [signalled] = await closed;
    assert.notEqual(signalled, 0);
    const lines = await observed();
    assertCleanedOnce(lines);
    assert.ok(lines.indexOf('inflight first') < lines.indexOf('stop first'));
  }
});
