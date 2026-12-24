// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

test('replay CLI chooses the execution input even when a scenario has another selector', {timeout:30000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'replay-selector-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,signal:t.signal});
  const header='timeStamp,elapsed,label,responseCode,responseMessage,success\n';
  await writeFile(join(cwd,'run-01.csv'),header+'1700000000000,2,stale,200,OK,true\n');
  await writeFile(join(cwd,'run-02.csv'),header+'1700000000000,25,current,503,busy,false\n');
  const receipts=[];
  for(const [execution,scenario,status] of [
    [{dataFilePattern:'run-*.csv'},{dataFile:'run-01.csv'},503],
    [{'data-file':'run-01.csv'},{'data-file-pattern':'run-*.csv'},200],
    [{dataFilePattern:'missing-*.csv',tail:true,waitForFile:'20ms',resultsTimeout:'1s'},{dataFile:'run-01.csv'},null],
  ]){
    const directory='run-'+receipts.length;
    const project={settings:{artifactsDir:directory,checkInterval:'10ms'},
      execution:[{executor:'external-results-loader',scenario:'results',...execution}],
      scenarios:{results:scenario},reporting:[{module:'passfail',criteria:['fail>0']}]};
    await writeFile(join(cwd,'input.yaml'),stringify(project));
    const result=await cli('-n','input.yaml').then(r=>({...r,code:0}),e=>e);
    assert.equal(result.code,status===null?1:status===503?3:0,result.stdout+result.stderr);
    if(status===null){
      assert.match(result.stdout+result.stderr,/wait-for-file timeout/);
      receipts.push({execution,exit:result.code,timeout:true});
      continue;
    }
    const {summary}=JSON.parse((await cli('inspect',directory)).stdout);
    assert.equal(summary.count,1);
    assert.deepEqual(summary.responseCodes,{[status]:1});
    receipts.push({execution,exit:result.code,count:summary.count,codes:summary.responseCodes});
  }
  t.diagnostic(JSON.stringify({receipts}));
});
