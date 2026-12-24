// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { remoteExecutors } from '../dist/executors/remote.js';

// Opt in only when the named Python has pytest installed; the bridge binds loopback.
test('local bridge launches a real pytest process and consumes its report', {skip:!process.env.MINIPERF_REAL_BRIDGE_PYTHON,timeout:30000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'remote-live-')),bin=join(root,'bin');await mkdir(bin);await writeFile(join(bin,'python'),'#!/bin/sh\nexec "$MINIPERF_REAL_BRIDGE_PYTHON" "$@"\n',{mode:0o755});
 const project=join(root,'project');await mkdir(project);await writeFile(join(project,'test_live.py'),'def test_actual():\n    assert 2 + 2 == 4\n');
 let child; const calls=[];
 const server=createServer(async(req,res)=>{try{
  const u=new URL(req.url,'http://127.0.0.1'); const chunks=[];for await(const chunk of req)chunks.push(chunk);const raw=Buffer.concat(chunks);
  const answer=(obj,status=200)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(obj));};
  const inside=path=>{const file=resolve(path);if(file!==root&&!file.startsWith(root+sep))throw Error('outside fixture root');return file;};calls.push(u.pathname);
  if(u.pathname==='/info')return answer({rootPath:root,os:'linux'});
  if(u.pathname==='/upload'){
   const request=new Request('http://127.0.0.1/upload',{method:'POST',headers:{'content-type':req.headers['content-type']},body:raw});const data=await request.formData();const file=data.get('file');await writeFile(inside(u.searchParams.get('path')),Buffer.from(await file.arrayBuffer()));return answer({ok:true});
  }
  if(u.pathname==='/command'){
   const c=JSON.parse(raw);if(c.command.startsWith('mkdir -p ')){await mkdir(inside(c.command.slice(9).replace(/^'|'$/g,'')),{recursive:true});return answer({output:'',pid:1});}
   if(c.command.startsWith('sh ')){const file=inside(c.command.slice(3).replace(/^'|'$/g,''));child=spawn('sh',[file],{cwd:inside(c.workingDir),env:{...process.env,PATH:`${bin}:${process.env.PATH}`,PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1'},stdio:'ignore'});return answer({pid:child.pid});}
   if(c.command.startsWith('ps '))return answer({output:child && child.exitCode===null && child.signalCode===null ? String(child.pid) : ''});
   throw Error('unexpected command');
  }
  if(u.pathname==='/file'){
   try{const data=await readFile(inside(u.searchParams.get('path')));const offset=Number(u.searchParams.get('offset'));return answer({chunk:data.subarray(offset,offset+31).toString('base64')});}catch(e){if(e.code==='ENOENT')return answer({},404);throw e;}
  }
  answer({},404);
 }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const controller=new AbortController(),events=[],context={signal:controller.signal,emit:async e=>events.push(e),reportFailure:()=>{}};
 const instance=remoteExecutors['remote-pytest'].create({scenario:{script:'test_live.py'},scenarioId:'actual',projectDir:project,moduleSettings:{'bridge-url':`http://127.0.0.1:${server.address().port}`}},context);
 try{
  await instance.prepare(context);await instance.startup(context);let complete=false;const end=Date.now()+15000;while(!complete&&Date.now()<end){complete=await instance.check(context);if(!complete)await new Promise(r=>setTimeout(r,50));}assert.equal(complete,true);
  const observation=events.find(e=>e.kind==='observation');assert.equal(observation.outcome,'passed');assert.equal(observation.executor,'remote-pytest');assert.match(observation.label,/test_actual/);assert.ok(calls.includes('/upload')&&calls.includes('/file'));
 }finally{if(child && child.exitCode===null && child.signalCode===null)child.kill('SIGTERM');await instance.postProcess(context);server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});}
});
