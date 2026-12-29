// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-shell-verdict-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  await writeFile(join(dir,'raw.jtl'), 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart,200,OK,true\n');
  await writeFile(join(dir,'mark.cjs'), `const fs = require('node:fs');
    const {MINIPERF_EXIT_CODE:code, MINIPERF_STOPPING_REASON:reason} = process.env;
    fs.appendFileSync('events.jsonl', JSON.stringify([process.argv[2],code,reason])+'\\n');
    if (process.argv[3]) process.exit(Number(process.argv[3]));`);
  const command = stage => 'node mark.cjs ' + stage;
  const config = {
    settings:{'artifacts-dir':'out'},
    execution:[{executor:'external-results-loader','data-file':'raw.jtl'}],
    services:[{module:'shellexec', startup:command('startup'), shutdown:command('shutdown'), 'post-process':command('post')}],
  };
  return {dir, config, async run() {
    await writeFile(join(dir,'run.json'), JSON.stringify(config));
    const env = {...process.env, HOME:dir};
    delete env.MINIPERF_EXIT_CODE;
    delete env.MINIPERF_STOPPING_REASON;
    const child = spawn(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,env});
    let log = '', begun = Date.now(), stage = 'start';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { log += text; });
    // A busy machine can need long before the program does anything. Its own work, from the startup command on, takes two seconds.
    const watch = setInterval(() => {
      if (stage === 'start' && existsSync(join(dir,'events.jsonl'))) [begun, stage] = [Date.now(), 'work'];
      if (Date.now() - begun > (stage === 'start' ? 60000 : 15000)) { stage += ' took too long'; child.kill('SIGKILL'); }
    }, 50);
    const [code] = await once(child,'close');
    clearInterval(watch);
    const events = existsSync(join(dir,'events.jsonl')) ? (await readFile(join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse) : [];
    assert.ok(code !== null, `${stage}, after ${JSON.stringify(events)}: ${log}`);
    return {code, events, log};
  }};
}

// feature: modules/passfail modules/shellexec
for (const [name, criteria, code, reason] of [
  ['named failure', ['completed sample witness: hits>0'], 3, 'Failed: completed sample witness'],
  ['unnamed failure', ['avg-rt>20ms'], 3, 'Failed: avg-rt>20ms for 1 sec'],
  ['first failure', ['notice: hits>0, continue as non-failed','first: hits>0','second: hits>0'], 3, 'Failed: first'],
  ['nonfailed action', ['hits>0, stop as non-failed'], 0, 'None'],
  ['untriggered criterion', ['hits>2'], 0, 'None'],
]) {
  test('shell post-process inherits the cumulative verdict for ' + name, async t => {
    const {config,run} = await fixture(t);
    config.reporting = [{module:'passfail',criteria}];
    const result = await run();
    assert.equal(result.code,code,result.log);
    assert.deepEqual(result.events,[['startup',null,null],['shutdown','0','None'],['post',String(code),reason]]);
  });
}

test('shell post-process retains the earlier shutdown failure when a criterion also fails', async t => {
  const {config,run} = await fixture(t);
  config.services[0].shutdown += ' 7';
  config.reporting = [{module:'passfail',criteria:['later: hits>0']}];
  const result = await run();
  assert.equal(result.code,1,result.log);
  assert.deepEqual(result.events.at(-1),['post','1','Shell shutdown command exited 7']);
});

// feature: pluginContributions/services pluginContributions/reporters
test('SDK service and listener post-process observations reach final criteria, observers and saved KPIs', async t => {
  const {dir,config,run} = await fixture(t);
  const pkg = join(dir,'node_modules','final-samples');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'final-samples',version:'1.0.0',type:'module',main:'entry.js'}));
  await writeFile(join(pkg,'entry.js'),`
    import {appendFileSync} from 'node:fs';
    const producer = {create(){return {check(){return false;}, onSample(){}, async postProcess(ctx){
      await ctx.emit({kind:'observation',timestamp:1000,timestampMs:1000,scenarioId:'final',executor:'fixture',sampleKind:'transaction',label:'late',outcome:'passed',elapsedMs:10});
    }}}};
    export default {manifest:{id:'fixture',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:[],sampleKinds:['observation'],controls:[],capabilities:[]},contributions:{
      executors:{idle:{create(){return {check(){return true;}}}}},
      services:{source:producer}, listeners:{source:producer},
      reporters:{log:{onSample(event){appendFileSync('observed',event.label+'\\n');},flush(){appendFileSync('observed','flush\\n');}}}
    }};`);
  config.settings.plugins = ['final-samples'];
  config.settings['sample-listeners'] = ['fixture:source'];
  config.execution = [{executor:'fixture:idle',scenario:{}}];
  config.services.push({module:'fixture:source'});
  config.reporting = [{module:'fixture:log'},{module:'passfail',criteria:['both late observations: hits=2']}];
  const result = await run();
  assert.equal(result.code,3,result.log);
  assert.deepEqual(result.events.at(-1),['post','3','Failed: both late observations']);
  assert.equal(await readFile(join(dir,'observed'),'utf8'),'late\nlate\nflush\n');
  const rows = (await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(r=>r.label==='late' && (!r.outcome || r.outcome==='all')).reduce((n,r)=>n+r.count,0),2);
});

test('an interrupted run still runs shutdown and post-process with the values of that moment', {skip: process.platform === 'win32' && 'SIGINT delivery needs a POSIX host'}, async t => {
  const {dir,config} = await fixture(t);
  config.services[0].prepare = `exec node -e "require('node:fs').writeFileSync('held','');setTimeout(()=>{},20000)"`;
  await writeFile(join(dir,'run.json'), JSON.stringify(config));
  const env = {...process.env, HOME:dir};
  delete env.MINIPERF_EXIT_CODE;
  delete env.MINIPERF_STOPPING_REASON;
  const child = spawn(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,env,stdio:'ignore'});
  t.after(() => child.kill('SIGKILL'));
  const closed = once(child,'close');
  for (let i = 0; !existsSync(join(dir,'out','held')) && !existsSync(join(dir,'held')); i++) {
    assert.ok(i < 200, 'the prepare command never started');
    await new Promise(done => setTimeout(done, 50));
  }
  child.kill('SIGINT');
  const [code] = await closed;
  const events = (await readFile(join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(code,1);
  assert.deepEqual(events,[['shutdown','1','Interrupted'],['post','1','Interrupted']]);
});
