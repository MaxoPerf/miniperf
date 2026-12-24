// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';
import {probeJourneyProvider} from '@maxoperf/miniperf';

const agents=['codex','claude','agy','cursor-agent'];

test('probe previews state the agent process bound for every CLI adapter and none for HTTP',async()=>{
  for(const [provider,limit] of [['codex',4],['claude',4],['agy',4],['cursor',4]]){
    const preview=await probeJourneyProvider({provider,signal:AbortSignal.timeout(5000)},'compile');
    assert.equal(preview.status,'preview');
    assert.equal(preview.estimate.agentProcessLimit,limit,provider);
  }
  const http=await probeJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:1',signal:AbortSignal.timeout(5000)},'compile');
  assert.equal(http.estimate.agentProcessLimit,undefined);
});

test('a fifth simultaneous agent request fails as rate_limited without starting a process and cancellation frees every slot',{skip:process.platform==='win32',timeout:60000},async t=>{
  const root=await mkdtemp(resolve('.agent-fanout-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
  // Each fake client records its start and then holds until it is signalled.
  const script=`#!/usr/bin/env node
    import {appendFileSync} from 'node:fs';
    appendFileSync(process.env.HOME+'/starts','x');
    process.stdin.resume();
    setInterval(()=>{},1000);
  `;
  for(const name of agents) await writeFile(join(root,name),script,{mode:0o700});
  process.env.PATH=root+':'+saved.PATH;
  process.env.HOME=root;
  const stop=new AbortController();
  const settle=name=>createProvider({provider:name,signal:stop.signal}).compile('click #go').then(()=>'ok',e=>e.code??String(e));
  const held=['codex','claude','cursor','codex'].map(settle);
  const {readFile}=await import('node:fs/promises');
  const deadline=Date.now()+20000;
  while(Date.now()<deadline&&(await readFile(join(root,'starts'),'utf8').catch(()=>'')).length<4)await new Promise(r=>setTimeout(r,50));
  assert.equal((await readFile(join(root,'starts'),'utf8')).length,4);
  assert.equal(await settle('claude'),'rate_limited');
  assert.equal((await readFile(join(root,'starts'),'utf8')).length,4,'the refused request never launched a fifth client');
  stop.abort();
  const results=await Promise.all(held);
  assert.equal(results.length,4);
  assert.ok(results.every(r=>r!=='ok'),results.join());
  // Every slot and session directory was released: a new request starts again.
  const fresh=new AbortController();
  const next=createProvider({provider:'codex',signal:fresh.signal}).compile('click #go').catch(e=>e);
  const again=Date.now()+10000;
  while(Date.now()<again&&(await readFile(join(root,'starts'),'utf8')).length<5)await new Promise(r=>setTimeout(r,50));
  assert.equal((await readFile(join(root,'starts'),'utf8')).length,5);
  fresh.abort();
  await next;
  const sessions=await readdir(join(root,'.cache','miniperf','agents')).catch(()=>[]);
  assert.deepEqual(sessions,[]);
});
