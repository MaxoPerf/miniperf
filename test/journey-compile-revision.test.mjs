// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify,parse} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

async function fixture(t,steps){
  const root=await mkdtemp(join(tmpdir(),'compile-revision-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'4s'},
    scenarios:{shop:{steps},other:{steps:[{ai:'Click #other'}]}}
  }));
  const options={signal:t.signal,scenario:'shop'};
  const lock=()=>readFile(join(root,'shop.lock.yaml'),'utf8');
  const compile=extra=>compileJourney(file,{...options,...extra});
  const select=css=>({compile:async()=>[{click:{css}}]});
  return {file,compile,lock,select};
}

test('stop a superseded compile before asking for another decision',async t=>{
  const {compile,lock,select}=await fixture(t,[{ai:'Choose cart'},{ai:'Choose payment'}]);
  const calls=[];
  let winner;
  await assert.rejects(compile({provider:{compile:async instruction=>{
    calls.push(instruction);
    if(calls.length===1){
      await compile({provider:select('#winner')});
      winner=await lock();
    }
    return [{click:{css:'#old'}}];
  }}}),/superseded/);
  assert.deepEqual(calls,['Choose cart']);
  assert.equal(await lock(),winner);
  await compile({frozen:true});
});

test('a concurrent compilation of another scenario merges without extra provider calls',async t=>{
  const {file,compile,lock}=await fixture(t,[{ai:'Choose cart'}]);
  let calls=0;
  await compile({provider:{async compile(){
    calls++;
    await compileJourney(file,{scenario:'other',signal:t.signal,provider:reader});
    return [{click:{css:'#selected'}}];
  }}});
  assert.equal(calls,1);
  assert.deepEqual(Object.keys(parse(await lock()).scenarios).sort(),['other','shop']);
  await compileJourney(file,{signal:t.signal,frozen:true});
});

test('a newer lock during live selective inference blocks the old click before dispatch',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:30000},async t=>{
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end('<button id="save" onclick="location.href=\'/saved\'">Save</button>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const {compile,lock,select}=await fixture(t,[{go:origin},{id:'save',ai:'Choose the save button'}]);
  await compile({provider:select('#first')});
  let winner;
  const provider={compile:async()=>{
    await compile({step:'save',provider:select('#new')});
    winner=await lock();
    return [{click:{role:'button',name:'Save'}}];
  }};
  await assert.rejects(compile({provider,step:'save',live:true,trustTools:true,sharePage:true,allowGenerated:true}),/superseded/);
  assert.ok(winner);
  assert.deepEqual(traffic.filter(url=>url==='/'||url==='/saved'),['/']);
  assert.equal(await lock(),winner);
  await compile({frozen:true});
});

test('removing the lock during a loop stops the next visit and does not restore the old lock',async t=>{
  let visits=0;
  const server=createServer(async(req,res)=>{
    visits++;
    if(visits===1)await rm(join(dirname(file),'shop.lock.yaml'));
    res.end('ok');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port;
  const {file,compile,lock}=await fixture(t,[
    {repeat:3,steps:[{request:{url}}]},
    {id:'end',assert:true}, {ai:'Click #done'}
  ]);
  await compile({provider:reader});
  await assert.rejects(compile({live:true,trustTools:true,until:'end'}),/superseded/);
  assert.equal(visits,1);
  await assert.rejects(lock(),{code:'ENOENT'});
});
