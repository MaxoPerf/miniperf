// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const tree = request => jmeterRequestTree({requests:[request]});

test('JMeter emits the native once controller and thread action codes', () => {
  for (const [action,code] of [['stop',0],['pause',1],['stop-now',2],['continue',3]]) {
    for (const [target,id] of [[undefined,0],['current-thread',0],['all-threads',2]]) {
      const xml = tree({once:[{action,target}]});
      assert.match(xml, /^<OnceOnlyController .*<hashTree><TestAction /);
      assert.ok(xml.includes('<intProp name="ActionProcessor.action">'+code+'</intProp>'));
      assert.ok(xml.includes('<intProp name="ActionProcessor.target">'+id+'</intProp>'));
      assert.ok(xml.includes('<stringProp name="ActionProcessor.duration">0</stringProp>'));
    }
  }
  const pause = tree({action:'pause','pause-duration':'1s250ms'});
  assert.match(pause, /ActionProcessor.duration">1250</);
  assert.equal(pause,tree({action:'pause',pauseDuration:1.25}));
});

test('JMeter validates nested once requests and rejects invalid or ambiguous thread actions', () => {
  for (const bad of [
    {once:true}, {once:['http://localhost'],do:[]}, {once:[{action:'skip'}]},
    {action:null}, {action:'constructor'}, {action:'stop',target:'group'},
    {action:'pause',target:null}, {action:'pause','pause-duration':'-1s'},
    {action:'pause',pauseDuration:1,'pause-duration':2}, {action:'pause',pauseDuration:1e25},
    {action:'pause',url:'http://localhost'}, {action:'pause',jsr223:[]},
  ]) assert.throws(()=>tree(bad),/once|action|duration|target/i);
  const root = {requests:[{once:[{'include-scenario':'root'}]}]};
  assert.throws(()=>jmeterRequestTree(root,{root}),/Recursive JMeter include-scenario/);
});

const live = {skip:!process.env.MINIPERF_JMETER_PATH, timeout:45000};
async function replay(t,requests) {
  const cwd = await mkdtemp(join(tmpdir(),'jmeter-reuse-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const traces = new Map();
  const server = createServer((req,res)=>{
    const user = req.headers['x-user'];
    if (!traces.has(user)) traces.set(user,[]);
    traces.get(user).push({url:req.url,at:performance.now()});
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const config = {
    settings:{'artifacts-dir':join(cwd,'out')},
    execution:[{executor:'jmeter',scenario:'shop',iterations:3,concurrency:2}],
    scenarios:{
      shop:{'default-address':'http://127.0.0.1:'+server.address().port,headers:{'X-User':'${__threadNum}'},requests},
      setup:{requests:[{'set-variables':{session:'user-${__threadNum}'}},'/init/${session}']},
    },
  };
  await writeFile(join(cwd,'requests.yml'),stringify(config));
  await promisify(execFile)(process.execPath,[cli,'-n','requests.yml'],{
    cwd,env:{...process.env,HOME:cwd},signal:t.signal,timeout:35000,
  });
  const rows = (await readFile(join(cwd,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const count = rows.filter(row=>row.label==='COMBINED' && row.outcome==='all' && row.sample_kind==='transaction')
    .reduce((n,row)=>n+row.count,0);
  assert.equal(traces.size,2);
  return {traces,count};
}

test('native JMeter initializes each user once and continues to the next iteration without action samples', live, async t=>{
  const {traces,count} = await replay(t,[
    {once:[{'include-scenario':'setup'}]},
    {action:'pause','pause-duration':'100ms'},
    '/work/${session}',
    {action:'continue'},
    '/unreachable',
  ]);
  assert.equal(count,8);
  for (const user of ['1','2']) {
    const trace = traces.get(user);
    assert.deepEqual(trace.map(row=>row.url),['/init/user-'+user,...Array(3).fill('/work/user-'+user)]);
    assert.ok(trace.at(-1).at-trace[0].at>=270,'three 100ms pauses should separate setup and the final request');
  }
});

test('native JMeter stops each thread before subsequent samplers and repetitions', live, async t=>{
  const {traces,count} = await replay(t,['/first',{action:'stop',target:'current-thread'},'/unreachable']);
  assert.equal(count,2);
  for (const trace of traces.values()) assert.deepEqual(trace.map(row=>row.url),['/first']);
});
