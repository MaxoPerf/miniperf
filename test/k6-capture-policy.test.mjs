// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const binary=process.env.MINIPERF_NATIVE_K6_BINARY;
test('capture policy changes only retained k6 evidence, including aliases and CLI overrides',{
  skip:!binary && 'Requires native k6',timeout:180000,
},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'capture-policy-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,signal:t.signal});
  const visits=[];
  const server=createServer((req,res)=>{
    visits.push(req.method+' '+req.url.split('?')[0]);
    const success=req.url==='/ok';
    res.writeHead(success?200:503,{'Content-Type':'application/json','X-Sample':'response','Set-Cookie':'token=private-cookie'});
    res.end(JSON.stringify({reply:success?'only-success':'retry',password:'private-response'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const receipts=[];
  for(const [key,flag,override] of [
    ['capture-error-bodies',false],['captureErrorBodies',false],['capture-error-bodies',true],
    ['captureErrorBodies',true,'capture-error-bodies=false'],['capture-error-bodies',false,'captureErrorBodies=true'],
  ]){
    const enabled=override?override.endsWith('=true'):flag;
    const directory='run-'+receipts.length;
    const config={settings:{artifactsDir:directory,[key]:flag},modules:{k6:{path:binary}},
      execution:[{executor:'k6',scenario:'cart',iterations:1}],
      scenarios:{cart:{requests:[
        {label:'healthy',url:origin+'/ok'},
        {label:'checkout',url:origin+'/fail?token=private-query',method:'POST',
          headers:{'Content-Type':'application/json','X-Sample':'request',Authorization:'Bearer private-header'},
          body:'{"order":3,"password":"private-body"}'},
      ]}},reporting:[{module:'passfail',criteria:['fail>0']}]};
    await writeFile(join(cwd,'case.yaml'),stringify(config));
    await assert.rejects(cli('-q','-n','case.yaml',...(override?['-o','settings.'+override]:[])),{code:3});
    assert.deepEqual(visits.splice(0),['GET /ok','POST /fail']);
    for(const [filter,count,failures] of [['all',2,1],['passed',1,0],['failed_error_code',1,1]]){
      const {stdout}=await cli('inspect',directory,'--show-evidence','--filter='+filter);
      assert.doesNotMatch(stdout,/private-|only-success/);
      const {evidence,evidence_retained,summary,run_verdict}=JSON.parse(stdout);
      assert.equal(run_verdict.exit_code,3);
      assert.equal(summary.count,count);
      assert.equal(summary.knownFailures,failures);
      assert.equal(summary.outcomes.passed,count-failures);
      assert.equal(Object.values(summary.rtHist).reduce((a,b)=>a+b,0),count);
      assert.equal(evidence_retained,enabled);
      assert.deepEqual(evidence.map(x=>x.role).sort(),enabled && failures?['first','last','last_n']:[]);
      for(const row of evidence){
        assert.equal(row.scenario_ref,'cart');
        assert.equal(row.sample_label,'checkout');
        assert.equal(row.response.status,503);
        assert.equal(row.request.headers['X-Sample'],'request');
        assert.equal(row.response.headers['X-Sample'],'response');
        assert.equal(JSON.parse(row.request.body_text).order,3);
        assert.equal(JSON.parse(row.response.body_text).reply,'retry');
      }
      if(filter==='all')receipts.push({key,flag,override,exit:run_verdict.exit_code,count:summary.count,
        passed:summary.outcomes.passed,failed:summary.knownFailures,retained:evidence.length});
    }
    const hidden=JSON.parse((await cli('inspect',directory)).stdout);
    assert.equal(Object.hasOwn(hidden,'evidence'),false);
  }
  t.diagnostic(JSON.stringify({receipts}));
});
