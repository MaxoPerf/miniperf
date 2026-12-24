// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {compileJourney,runJourney,planJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

test('the documented HTTP runtime example compiles and runs against its server',async t=>{
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  probe.close();
  const root=await mkdtemp(join(tmpdir(),'http-example-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,(await readFile(resolve('examples/ai/http-runtime/shop.yaml'),'utf8')).replaceAll('8787',String(port)));
  const server=spawn(process.execPath,[resolve('examples/ai/http-runtime/server.mjs')],{env:{PORT:String(port)},stdio:['ignore','pipe','inherit']});
  t.after(()=>server.kill());
  const origin='http://127.0.0.1:'+port;
  for(let i=0;;i++){
    try {await fetch(origin);break;}
    catch(error){if(i>100)throw error;await new Promise(done=>setTimeout(done,50));}
  }
  let log='';
  server.stdout.on('data',chunk=>{log+=chunk;});

  assert.equal(planJourney(file,{explain:true})[0].resolution.filter(item=>item.allow).length,2);
  await compileJourney(file,{signal:t.signal,compileProvider:reader});
  const choices={act:{kind:'request',method:'GET',url:origin+'/orders/17'},read:{kind:'value',path:'$.id'},
    assert:{kind:'assertion',outcome:'pass'}};
  const result=await runJourney(file,{directory:join(root,'results'),signal:t.signal,frozen:true,runtimeProvider:{
    async decideApi(instruction,evidence){return {schemaVersion:2,observationId:evidence.observationId,...choices[evidence.mode]};}}});
  assert.equal(result.failed,0);
  assert.match(log,/GET \/orders\nGET \/orders\/17\n/);
});
