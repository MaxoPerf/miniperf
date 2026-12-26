// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {validate} from '../scripts/questions.mjs';
import {evaluatePredicate} from '../dist/journey/predicate.js';

const script=resolve('scripts/questions.mjs'),chrome=process.env.MINIPERF_TEST_CHROME;
const call=(args,env={})=>new Promise(done=>execFile(process.execPath,[script,...args],{env:{...process.env,...env},timeout:100000},
  (error,stdout,stderr)=>done({code:error?.code??0,stdout,stderr})));

const confirmed={area:'a',id:'confirmed',type:'fact',mode:'compiled',ask:['Confirmed?','is it confirmed','has it gone well','broken reply'],
  rule:{kind:'json',path:'$.status',equals:'confirmed'},
  on:[{json:{status:'confirmed'},answer:true},{json:{status:'not confirmed'},answer:false}]};
const rude={area:'a',id:'rude',type:'judgement',mode:'runtime',ask:['Rude?','is it rude','does it sound rude','Unfriendly?'],
  on:[{text:'Thank you',answer:false},{text:'Never again, you fools',answer:true}]};
const stock={area:'a',id:'stock',type:'fact',mode:'compiled',labels:['in','out'],ask:['Is there a Buy button or the text Sold out?','which one','stock state','in stock or out'],
  rule:{in:{kind:'element',role:'button',name:'Buy'},out:{kind:'text',contains:'Sold out'}},
  on:[{html:'<button>Buy</button>',answer:'in'},{html:'<p>Sold out</p>',answer:'out'}]};

test('the check finds bad questions',async()=>{
  assert.deepEqual(await validate([confirmed,rude,stock]),[]);
  const bad=(await validate([confirmed,
    {...confirmed,extra:1,ask:['Confirmed?','b','c','d']},
    {...confirmed,id:'one',ask:['only one'],type:'maybe',mode:'sometimes'},
    {...rude,id:'ruled',ask:['e','f','g','h'],rule:{kind:'text',contains:'fools'}},
    {...rude,id:'same',ask:['i','j','k','l'],on:[{text:'x',answer:true},{text:'y',answer:true}]},
    {...stock,id:'label',ask:['m','n','o','p'],on:[{html:'x',answer:'in'},{json:{},answer:'gone'}]},
    {...stock,id:'half',ask:['q','r','s','t'],rule:{in:{kind:'element',role:'button',name:'Buy'}}}
  ])).join('\n');
  for(const part of ['id is used twice','unknown field extra','is already in confirmed','four or more wordings','unknown type maybe','unknown mode sometimes',
    'ruled: rule belongs to','same: on needs two different answers','label: on mixes responses and pages','label: answer is "gone"','half: '])
    assert.ok(bad.includes(part),part+'\n'+bad);
});

test('prove fails for a rule that gives a wrong answer',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'questions-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const plain=({area,...record})=>record;
  await writeFile(join(dir,'a.yaml'),stringify([plain(confirmed),
    {...plain(confirmed),id:'loose',ask:['1','2','3','4'],rule:{kind:'text',contains:'confirmed'}}]));
  const {code,stdout}=await call(['prove','--dir',dir]);
  assert.equal(code,1);
  assert.match(stdout,/FAIL loose: on\[1\] is false, the rule says true/);
  assert.match(stdout,/1 of 2 rules proven/);
});

test('each result is reached and judged again without a provider',{skip:!chrome,timeout:110000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'questions-'));
  const rule=(domain,...cases)=>({version:1,domain,cases:cases.map(([test,value])=>({test,value}))});
  const good=rule('http',[confirmed.rule,true]),labels=rule('browser',...stock.labels.map(label=>[stock.rule[label],label]));
  // Anything else gets null, so it is answered live.
  const replies={'Confirmed?':good,'is it confirmed':rule('http',[{kind:'json',path:'$.status',equals:'pending'},true]),
    'Rude?':rule('http',[{kind:'text',contains:'fools'},true]),[stock.ask[0]]:labels,'which one':labels};
  const read=(predicate,sample)=>{try{return evaluatePredicate(predicate,{domain:predicate.domain,observationId:'s',fresh:true,complete:true,redacted:false,...sample},'s');}catch{return null;}};
  let calls=0;
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',d=>body+=d);
    req.on('end',()=>{
      calls++;
      const {question,sample,rule}=JSON.parse(JSON.parse(body).messages[1].content),predicate=replies[question]??null;
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:question==='broken reply'?'{"rule":1}':JSON.stringify(rule?{trusted:true}:{predicate,now:predicate&&read(predicate,sample),type:predicate?null:'unclear'})}}]}));
    });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'a.yaml'),stringify([confirmed,rude,stock].map(({area,...record})=>record)));
  const out=join(dir,'out'),env={HOME:dir,XDG_CONFIG_HOME:dir};
  const run=['run','--dir',dir,'--out',out,'--provider','local','--model','m','--endpoint','http://127.0.0.1:'+server.address().port+'/v1'];
  const dry=await call(run,env);
  assert.match(dry.stdout,/12 provider calls[\s\S]*Nothing was sent/,dry.stderr);
  assert.equal(calls,0);
  const sent=await call([...run,'--send'],env);
  assert.equal(sent.code,0,sent.stderr);
  const file=join(out,'results.jsonl'),rows=(await readFile(file,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(Object.fromEntries(rows.map(row=>[row.ask,row.result])),{
    [stock.ask[0]]:'right','Confirmed?':'right', 'is it confirmed':'wrong rule', 'has it gone well':'too live', 'broken reply':'refused',
    'Rude?':'wrong rule', 'is it rude':'right', 'does it sound rude':'right', 'Unfriendly?':'right',
    'which one':'not shown', 'stock state':'not shown', 'in stock or out':'not shown'});
  const used=calls;
  const again=await call([...run,'--send'],env);
  assert.match(again.stdout,/0 provider calls, 12 already done/);
  const summary=await call(['summary',out]);
  assert.match(summary.stdout,/right 41\.7%, wrong rule 16\.7%, too live 12\.5% and not shown 37\.5% of the facts/);
  const judged=await call(['judge',file,'--dir',dir]);
  assert.equal(judged.code,0,judged.stderr);
  assert.match(judged.stdout,/12 stored replies, 0 changed/);
  await writeFile(file,rows.map(row=>JSON.stringify({...row,result:'right'})).join('\n'));
  const stale=await call(['judge',file,'--dir',dir]);
  assert.equal(stale.code,1);
  assert.match(stale.stderr,/rude \[Rude\?\] was right, is wrong rule/);
  assert.equal(calls,used,'only run asks the provider');
});

test('the committed questions are valid, proven and still judged the same',{skip:!chrome,timeout:110000},async()=>{
  for(const args of [['check'],['prove'],['judge',resolve('prompts/questions/replies.jsonl')]]){
    const {code,stdout,stderr}=await call(args);
    assert.equal(code,0,args[0]+'\n'+stdout.slice(-2000)+stderr);
  }
});
