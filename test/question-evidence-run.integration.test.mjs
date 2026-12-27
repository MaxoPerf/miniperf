// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {copyFile,mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {load} from '../scripts/prompts.mjs';
import {predicate} from '../scripts/questions.mjs';

const script=resolve('scripts/questions.mjs'),chrome=process.env.MINIPERF_TEST_CHROME;
const call=(args,env={})=>new Promise(done=>execFile(process.execPath,[script,...args],{env:{...process.env,...env},timeout:170000},
  (error,stdout,stderr)=>done({code:error?.code??0,stdout,stderr})));
const categories=['rule/http','rule/browser','rule/protocol','live'];

// feature: stepActions/if
test('the new held questions are at least 60 wordings in every category, held, and valid',{skip:!chrome,timeout:120000},async()=>{
  const {code,stdout,stderr}=await call(['check']);
  assert.equal(code,0,stdout.slice(-1500)+stderr);
  const dir=resolve('prompts/questions'),records=(await load(dir)).filter(record=>record.area.startsWith('held-evidence-'));
  for(const name of categories){
    const counts=records.filter(record=>record.held&&{http:'rule/http',web:'rule/browser',protocol:'rule/protocol',live:'live'}[record.area.slice('held-evidence-'.length)]===name)
      .reduce((sum,record)=>sum+record.ask.length,0);
    assert.ok(counts>=60,name+' has '+counts+' held wordings');
  }
  const need=(label,test)=>assert.ok(records.some(test),'no question needs '+label);
  need('more than one call',record=>record.on.some(seen=>seen.before?.length>1));
  need('a look',record=>record.on.some(seen=>seen.look));
  need('a WebSocket step',record=>record.step==='websocket');
  need('a gRPC step',record=>record.step==='grpc');
  need('a plugin step',record=>record.step==='plugin');
  need('several protocols',record=>new Set(record.on.flatMap(seen=>(seen.before??[]).map(item=>Object.keys(item)[0]))).size>1||record.step&&record.on.some(seen=>seen.before?.length));
  assert.ok(new Set(records.flatMap(record=>record.ask.filter(ask=>ask.lang).map(ask=>ask.lang))).size>=10,'several languages');
});

// feature: stepActions/if
test('every tape of the held questions is valid and every rule fits the step before its question',{skip:!chrome,timeout:150000},async()=>{
  const {code,stdout,stderr}=await call(['prove']);
  assert.equal(code,0,stdout.slice(-1500)+stderr);
  assert.match(stdout,/0 of \d+ entries failed/);
});

// A compiler that always makes the reference rule when the tape shows what the rule reads, and answers live when the marked step is cut.
async function reference(t,records){
  const byQuestion=new Map(records.flatMap(record=>record.ask.map(ask=>[typeof ask==='string'?ask:ask.text,record])));
  let calls=0,evidenceCalls=0;
  const bare=new Set();
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',data=>body+=data);
    req.on('end',()=>{
      calls++;
      const sent=JSON.parse(JSON.parse(body).messages[1].content),record=byQuestion.get(sent.question);
      if(sent.evidence)evidenceCalls++;else bare.add(record.id);
      const at=[...sent.question].reduce((sum,c)=>sum+c.codePointAt(0),0)%record.on.length;
      const rule=sent.rule!==undefined?{trusted:true}:record.rule&&!sent.evidence?.marked.includes('"cut":true')?{predicate:predicate(record),now:record.on[at].answer,type:null}:
        {predicate:null,now:null,type:'unclear'};
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(rule)}}]}));
    });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return {url:'http://127.0.0.1:'+server.address().port+'/v1',stats:()=>({calls,evidenceCalls,bare:[...bare]})};
}

for(const looked of [false,true])
// feature: stepActions/if
test('the held questions after calls, WebSocket, gRPC and plugin steps run on the evidence-aware compiler'+(looked?' when the look is granted':''),{timeout:175000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'evidence-run-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'q'));
  for(const name of ['http','protocol'])await copyFile(resolve('prompts/questions/held-evidence-'+name+'.yaml'),join(dir,'q','held-evidence-'+name+'.yaml'));
  const records=await load(join(dir,'q')),server=await reference(t,records),out=join(dir,'out'),env={HOME:dir,XDG_CONFIG_HOME:dir};
  const {code,stdout,stderr}=await call(['run','--dir',join(dir,'q'),'--held','--evidence',...looked?['--looked']:[],'--jobs','4','--provider','local','--model','m','--endpoint',server.url,'--send','--out',out],env);
  assert.equal(code,0,stdout.slice(-1000)+stderr);
  const rows=(await readFile(join(out,'results.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.length,120);
  assert.deepEqual(server.stats().bare,[],'every request carries the tape');
  const cut=new Set(records.filter(record=>record.on.some(seen=>seen.look)).map(record=>record.id));
  // A rule that the compiler drops because the wording does not name what it reads is a live answer, never a wrong rule: that is what the run measures.
  assert.deepEqual(rows.filter(row=>!['right','too live','not shown'].includes(row.result)).map(row=>row.id+' '+row.result+' '+row.reason),[]);
  assert.ok(rows.filter(row=>row.result==='right').length>=rows.length*0.7,'most rows are right: '+rows.filter(row=>row.result==='right').length);
  if(!looked)assert.deepEqual(rows.filter(row=>cut.has(row.id)&&row.result!=='not shown').map(row=>row.id+' '+row.result),[],'a cut reply is not enough for a rule');
  assert.ok(rows.every(row=>row.evidence===true&&row.category.startsWith('rule/')));
});
