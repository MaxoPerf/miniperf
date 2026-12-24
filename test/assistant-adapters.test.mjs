// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {delimiter,join,resolve} from 'node:path';
import {cliLauncher} from '../dist/native-tools.js';
import {runAssistantCommand} from '../dist/assistant/cli.js';
import {previewProviderRequest,sendProviderRequest} from '../dist/assistant/provider.js';

async function assistant(args,env={}){
  let stdout='',stderr='';
  const code=await runAssistantCommand(args,process.cwd(),{stdout:v=>{stdout+=v;},stderr:v=>{stderr+=v;},env});
  return {code,stdout,stderr};
}
const prompt=['--prompt','Why did checkout fail?','--context','token: private-context'];
async function approve(args,env){
  const preview=await assistant(args,env);
  assert.equal(preview.code,0,preview.stderr);
  assert.doesNotMatch(preview.stdout,/private-context/);
  return JSON.parse(preview.stdout).preview.digest;
}

test('the assistant sends one reviewed Anthropic Messages request',async t=>{
  const calls=[];
  let answer='The checkout assertion failed.';
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push({url:req.url,key:req.headers['x-api-key'],body:JSON.parse(body)});
    res.end(JSON.stringify({stop_reason:'end_turn',content:[{type:'text',text:answer}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const args=['diagnose','--provider','anthropic','--model','reviewed-model','--endpoint',
    'http://127.0.0.1:'+server.address().port+'/v1/messages',...prompt];
  const env={KEY:'fixture-credential'};
  const digest=await approve(args,env);
  const send=[...args,'--send','--approve-digest',digest];
  assert.equal(calls.length,0);
  assert.match((await assistant(send,env)).stderr,/requires --api-key-env/);
  assert.match((await assistant([...send,'--api-key-env','KEY','--context','changed'],env)).stderr,/Repeated|repeated/);
  assert.equal(calls.length,0);
  const sent=await assistant([...send,'--api-key-env','KEY'],env);
  assert.equal(sent.code,0,sent.stderr);
  assert.match(sent.stdout,/The checkout assertion failed\./);
  assert.equal(calls[0].url,'/v1/messages');
  assert.equal(calls[0].key,'fixture-credential');
  assert.equal(calls[0].body.model,'reviewed-model');
  assert.equal(calls[0].body.system,undefined);
  assert.doesNotMatch(JSON.stringify(calls[0].body),/private-context|fixture-credential/);
  answer='echo fixture-credential';
  const echoed=await assistant([...send,'--api-key-env','KEY'],env);
  assert.equal(echoed.code,1);
  assert.doesNotMatch(echoed.stdout+echoed.stderr,/echo fixture/);
});

function setEnv(t,name,value){
  const previous=process.env[name];
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
  process.env[name]=value;
}
async function agentRoot(t){
  const root=await mkdtemp(resolve('.assistant-agent-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  setEnv(t,'PATH',root+delimiter+process.env.PATH);
  setEnv(t,'HOME',root);
  if(process.platform==='win32')setEnv(t,'USERPROFILE',root);
  return root;
}
async function installAgent(root,command,source){
  const entry=join(root,command);
  await writeFile(entry,'#!/usr/bin/env node\n'+source+'\n',{mode:0o700});
  // Verify the npm shim resolves to our fixture on every host before dispatch.
  await writeFile(entry+'.cmd','@echo off\r\nnode "%dp0%\\'+command+'" %*\r\n');
  assert.deepEqual(await cliLauncher(command,root,'win32'),{command:process.execPath,args:[entry]});
}

test('the assistant asks each installed agent for a reviewed plain answer',async t=>{
  const root=await agentRoot(t);
  for(const [name,command] of [['codex','codex'],['claude','claude'],['agy','agy'],['cursor','cursor-agent']]){
    await t.test(name,async s=>{
      const reply='Plain answer from '+name+'.';
      const output=name==='agy'?JSON.stringify({event:'result',result:{response:reply}}):reply;
      await installAgent(root,command,'import {writeFileSync} from "node:fs";let input="";process.stdin.on("data",d=>input+=d).on("end",()=>{'+
        'writeFileSync(process.env.HOME+"/request",JSON.stringify([process.argv.slice(2),input]));'+
        'process.stdout.write('+JSON.stringify(output)+');});');
      const args=['explain','--provider',name,...prompt];
      const digest=await approve(args);
      await assert.rejects(readFile(join(root,'request')),{code:'ENOENT'});
      const sent=await assistant([...args,'--send','--approve-digest',digest]);
      assert.equal(sent.code,0,sent.stderr);
      assert.ok(sent.stdout.endsWith(reply+'\n'),sent.stdout);
      const request=await readFile(join(root,'request'),'utf8');
      assert.match(request,/Why did checkout fail/);
      assert.doesNotMatch(request,/private-context|JSON only/);
      await rm(join(root,'request'));
      for(const extra of [['--endpoint','https://example.com/v1'],['--mode','byo']])
        assert.match((await assistant([...args,...extra])).stderr,/takes no --endpoint or --mode/);
      if(name==='agy') await s.test('refuses a named key before the preview and the send',async()=>{
        const env={KEY:'fixture-credential'};
        for(const extra of [[],['--send','--approve-digest',digest]]) {
          const refused=await assistant([...args,...extra,'--api-key-env','KEY'],env);
          assert.equal(refused.code,1);
          assert.equal(refused.stdout,'');
          assert.match(refused.stderr,/takes no --api-key-env/);
        }
        const options={adapter:'agy',mode:'local',endpoint:'',model:'',prompt:'Why did checkout fail?'};
        await assert.rejects(sendProviderRequest(options,{approved:true,previewDigest:previewProviderRequest(options).digest,apiKey:env.KEY}),
          {code:'unsupported_operation'});
        await assert.rejects(readFile(join(root,'request')),{code:'ENOENT'});
      });
    });
  }
  assert.match((await assistant(['explain','--provider','unknown','--endpoint','http://127.0.0.1:1','--model','m',...prompt])).stderr,
    /Use --provider anthropic, codex, claude, agy, cursor/);
});

// Bug: the launcher could read a different key from process.env after preview.
// Fix: only the credential selected from the supplied environment reaches the agent.
test('installed agents isolate ambient credentials and reject inherited key echoes',async t=>{
  const root=await agentRoot(t);
  for(const [name,command,variable] of [['codex','codex','CODEX_API_KEY'],['claude','claude','ANTHROPIC_API_KEY'],['cursor','cursor-agent','CURSOR_API_KEY']]){
    await t.test(name,async s=>{
      setEnv(s,variable,'fixture-ambient-key');
      await installAgent(root,command,'process.stdin.resume(); process.stdin.on("end",()=>{'+
        'const key=process.env.'+variable+'; console.log(key==="fixture-explicit-key"?"explicit":key??"no key");});');
      const args=['author','--provider',name,'--prompt','hi'];
      const env={[variable]:'fixture-inherited-key'};
      const digest=await approve(args,env);
      const send=[...args,'--send','--approve-digest',digest];
      const inherited=await assistant(send,env);
      assert.equal(inherited.code,1);
      assert.match(inherited.stderr,/response contains the credential/);
      const isolated=await assistant(send,{});
      assert.equal(isolated.code,0,isolated.stderr);
      assert.ok(isolated.stdout.endsWith('no key\n'));
      const explicit=await assistant([...send,'--api-key-env','KEY'],{...env,KEY:'fixture-explicit-key'});
      assert.equal(explicit.code,0,explicit.stderr);
      assert.ok(explicit.stdout.endsWith('explicit\n'));
      for(const result of [inherited,isolated,explicit])
        assert.doesNotMatch(result.stdout+result.stderr,/fixture-(ambient|inherited|explicit)-key/);
    });
  }
});
