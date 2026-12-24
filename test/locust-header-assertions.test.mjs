// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {locustPlan,locustTask} from '../dist/executors/load/locust.js';

const header=(contains,options={})=>({subject:'headers',contains,...options});

test('Locust plans keep response header patterns in the request data',async()=>{
  const patterns=['X-Tag: a+b','X-Literal: "quoted"'];
  const plan=await locustPlan({},{requests:[{url:'https://example.invalid/',assert:[
    header(patterns,{regexp:false}),header('private-pattern',{not:true})
  ]}]},'.');
  assert.deepEqual(plan.requests[0].checks,[
    {subject:'headers',patterns,exclude:false,regexp:false},
    {subject:'headers',patterns:['private-pattern'],exclude:true,regexp:true}
  ]);
  assert.doesNotMatch(locustTask,/private-pattern|X-Literal/);
});

test('Locust generated header assertions isolate response headers, preserve status and redact failure evidence',
  {skip:!process.env.MINIPERF_LOCUST_PATH,timeout:45000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'locust-headers-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const hits=[];
    const server=createServer((req,res)=>{
      hits.push(req.url);
      res.writeHead(200,{'X-Tag':'a+b','X-Trace':'abc123','Set-Cookie':'session=private-cookie'});
      res.end('body-only');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const requests=[
      {url:'/pass',assert:[
        {subject:'http-code',contains:200},'^body-only$',
        header(['X-Tag: a+b','X-Trace: abc123'],{regexp:false}),
        header('(?im)^x-trace: abc\\d{3}$'),
        header(['body-only','X-Sent-Only: request'],{not:true,regexp:false})
      ]},
      {url:'/missing',assert:[header(['X-Trace','private-pattern'],{regexp:false})]},
      {url:'/excluded',assert:[header(['never-matches','(?i)set-cookie: session='],{not:true})]},
      {url:'/body',assert:[header('body-only')]},
      {url:'/request',assert:[header('X-Sent-Only: request',{regexp:false})]}
    ];
    const out=join(dir,'out');
    const config={settings:{'artifacts-dir':out,captureErrorBodies:true},
      execution:{executor:'locust',iterations:requests.length,scenario:'shop'},
      scenarios:{shop:{'default-address':'http://127.0.0.1:'+server.address().port,
        headers:{'X-Sent-Only':'request'},requests}}};
    const run=async(rejects=false)=>{
      await writeFile(join(dir,'run.json'),JSON.stringify(config));
      const launch=promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],
        {cwd:dir,env:{...process.env,HOME:dir},signal:t.signal});
      // Owner decision 2026-12-15: failed scenario assertions exit zero like the reference; an invalid pattern still rejects.
      if(!rejects){const {stdout,stderr}=await launch;assert.doesNotMatch(stdout+stderr,/private-cookie|private-pattern/);return;}
      await assert.rejects(launch,error=>{
        assert.equal(error.code,1);
        assert.doesNotMatch(error.stdout+error.stderr,/private-cookie|private-pattern/);
        return true;
      });
    };
    await run();
    assert.deepEqual(hits,requests.map(r=>r.url));
    const kpis=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    for(const {url} of requests){
      const outcome=url==='/pass'?'passed':'failed_assertion';
      assert.ok(kpis.some(k=>k.label===url&&k.outcome===outcome&&k.count===1&&k.response_code_counts['200']===1),url);
    }
    const errors=await readFile(join(out,'maxoperf-errors.ldjson'),'utf8');
    const captured=(await readdir(out)).find(name=>name.startsWith('miniperf-scoped-error-bodies.v1.'));
    const evidence=await readFile(join(out,captured),'utf8');
    assert.match(errors,/Assertion failed on headers/);
    assert.doesNotMatch(errors+evidence+JSON.stringify(kpis),/private-cookie|private-pattern/);
    const failures=JSON.parse(evidence).filter(e=>e.role==='first');
    assert.equal(failures.length,requests.length-1);
    for(const entry of failures){
      assert.equal(entry.sample_kind,'request');
      assert.equal(entry.response.status,200);
      assert.equal(entry.response.headers['Set-Cookie'],'[REDACTED]');
    }

    // Python regex errors can include the original value. Reject before traffic.
    const rejected=join(dir,'rejected');
    config.settings['artifacts-dir']=rejected;
    config.scenarios.shop.requests=[{url:'/never',assert:[header('(?P<private-pattern>x)')]}];
    await run(true);
    assert.equal(hits.length,requests.length);
    const worker=(await readdir(rejected)).find(name=>name.startsWith('locust-'));
    const stderr=await readFile(join(rejected,worker,'stderr.log'),'utf8');
    assert.doesNotMatch(stderr,/private-pattern/);
    assert.match(stderr,/Invalid Locust assertion regular expression/);
  });
