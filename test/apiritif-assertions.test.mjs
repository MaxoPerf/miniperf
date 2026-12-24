// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {compileApiritifScenario} from '../dist/executors/functional/apiritif-expressions.js';
import {apiritifCases,prepareApiritif} from '../dist/executors/functional/apiritif-iterations.js';

const pytest=process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const native={skip:!pytest&&'requires native pytest with Apiritif',timeout:45000};
const url='http://127.0.0.1/';
const generate=checks=>compileApiritifScenario({requests:[{url,assert:checks}]});

test('reject malformed checks and unsupported fields before generating a script',()=>{
  for(const checks of [null,{},'text',[],[null],[{}],[false],[['nested']],[[]],[{contains:[]}],
    [{contains:[true]}],[{contains:''}],[{contains:[{}]}],[{contains:Infinity}],
    [{subject:'headers',contains:'a'}],[{subject:null,contains:'a'}],
    [{contains:'a',not:1}],[{contains:'a',regexp:'false'}],[{contains:'a',custom:true}],
    [{subject:'http-code',contains:5000,regexp:false}],[{subject:'http-code',contains:'^4',regexp:false}],
  ])assert.throws(()=>generate(checks),/Apiritif assertion/i);
});

test('collect runtime names used only in checks and keep literal values quoted',()=>{
  const text='quote " and newline\n# second line';
  const {script,runtimeNames}=generate([{contains:[text,'${MAXOPERF_RUNTIME__EXPECTED}'],regexp:false}]);
  assert.deepEqual(runtimeNames,['MAXOPERF_RUNTIME__EXPECTED']);
  assert.ok(script.includes(JSON.stringify(text)));
  assert.equal((script.match(/apiritif\.http\.request\(/g)??[]).length,1);
});

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'apiritif-assertion-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(req.url==='/missing'?404:200,{'content-type':'text/plain'});
    res.end('ready [ok] id=42');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function prepare(requests){
    const dir=await mkdtemp(join(root,'case-'));
    const run=await prepareApiritif(dir,{variables:{id:42},requests:requests.map(
      ([path,checks])=>({url:origin+path,assert:checks})
    )},1,1);
    return async value=>{
      const env={...process.env,HOME:dir};
      if(value===undefined)delete env.MAXOPERF_RUNTIME__EXPECTED;
      else env.MAXOPERF_RUNTIME__EXPECTED=value;
      const {stdout,stderr}=await promisify(execFile)(pytest,[run.script,'-q','--rootdir='+dir],
        {cwd:dir,env,signal:t.signal,timeout:15000});
      if(value){
        for(const file of [run.script,run.report,join(dir,'journey.py')])
          assert.ok(!(await readFile(file)).includes(value),file);
        assert.ok(!(stdout+stderr).includes(value));
      }
      return (await apiritifCases(run.report,1))[0];
    };
  }
  return {hits,prepare,root,origin};
}

test('native body and status checks handle lists, interpolation and expected 404 in one iteration',native,async t=>{
  const {hits,prepare}=await setup(t);
  const run=await prepare([
    ['/ok',['^ready', {contains:['[ok]','id=${id}'],regexp:false},
      {contains:['missing','^failed'],not:true},{subject:'http-code',contains:200,regexp:false},
      {subject:'http-code',contains:'^5',not:true}]],
    ['/missing',[{subject:'http-code',contains:'^4\\d{2}$'},{subject:'http-code',contains:200,regexp:false,not:true},
      {contains:'re.dy',not:true,regexp:false}]],
  ]);
  assert.equal((await run()).status,'passed');
  assert.deepEqual(hits,['/ok','/missing']);
});

test('native failures are assertions, stop later traffic and never mask unexpected HTTP errors',native,async t=>{
  const {hits,prepare}=await setup(t);
  for(const [path,checks] of [
    ['/ok',[{contains:['ready','absent'],regexp:false}]],
    ['/ok',[{contains:['absent','id=\\d+'],not:true}]],
    ['/ok',[{subject:'http-code',contains:'^2',not:true}]],
    ['/ok',[{subject:'http-code',contains:201,regexp:false}]],
    ['/missing',['ready']],
    ['/missing',[{subject:'http-code',contains:500,not:true}]],
  ]){
    const run=await prepare([[path,checks],['/unexpected']]);
    const result=await run();
    assert.equal(result.status,'failed',result.message);
    assert.equal(result.failureKind,'assertion');
    assert.deepEqual(hits.splice(0),[path]);
  }
});

test('native worker rejects bad Python regex before traffic and redacts late-bound assertion values',native,async t=>{
  const {hits,prepare}=await setup(t);
  const invalid=await prepare([['/first'],['/bad',['[']]]);
  assert.notEqual((await invalid()).status,'passed');
  assert.deepEqual(hits,[]);
  const status=await prepare([['/ok',[{subject:'http-code',contains:'${MAXOPERF_RUNTIME__EXPECTED}',regexp:false,not:true}]]]);
  assert.notEqual((await status('invalid-status-sentinel')).status,'passed');
  const run=await prepare([['/ok',['${MAXOPERF_RUNTIME__EXPECTED}']]]);
  assert.notEqual((await run('')).status,'passed');
  assert.match((await run()).message,/Missing runtime variable MAXOPERF_RUNTIME__EXPECTED/);
  assert.deepEqual(hits,[]);
  assert.equal((await run('ready')).status,'passed');
  const failure=await run('private-assertion-sentinel');
  assert.equal(failure.status,'failed');
  assert.equal(failure.message,'Apiritif iteration failed');
  assert.deepEqual(hits,['/ok','/ok']);
});

// feature: stepActions/if executors/apiritif
test('CLI reports an assertion failure on HTTP 200 without persisting the expected runtime secret',native,async t=>{
  const {root,origin,hits}=await setup(t);
  const marker='private-cli-assertion-sentinel';
  const config=join(root,'assert.json'),out=join(root,'artifacts');
  await writeFile(config,JSON.stringify({
    settings:{'artifacts-dir':out},
    modules:{apiritif:{command:pytest}},
    execution:{executor:'apiritif',scenario:'shop'},
    scenarios:{shop:{requests:[{url:origin+'/ok',assert:[{contains:'${MAXOPERF_RUNTIME__EXPECTED}',regexp:false}]}]}}
  }));
  await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',config],{
    cwd:root,env:{...process.env,HOME:root,MAXOPERF_RUNTIME__EXPECTED:marker},signal:t.signal,timeout:30000
  }),error=>error.code===1&&!(error.stdout+error.stderr).includes(marker));
  assert.deepEqual(hits,['/ok']);
  const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row=>row.label==='test_generated::test_requests'&&row.outcome==='failed_assertion'&&row.count===1));
  for(const file of await readdir(out,{withFileTypes:true,recursive:true})){
    if(file.isFile())assert.ok(!(await readFile(join(file.parentPath,file.name))).includes(marker),file.name);
  }
});
