// Explicit cloud handoff through an installed `miniperf` against a loopback stand-in for the MaxoPerf API.
// Piped input cannot approve a start: the CLI must review the saved test (GET only), exit non-zero and never POST.
// Usage: node scripts/ci/handoff-check.mjs   (run from a directory whose PATH has `miniperf`)
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const ids={test:'tst-0000000001',project:'prj-0000000001',workspace:'ws-0000000001'};
export async function checkHandoff(env=process.env){
  const dir=mkdtempSync(join(tmpdir(),'miniperf-handoff-'));
  const yaml='execution:\n- executor: k6\n  scenario: checkout\nscenarios:\n  checkout:\n    requests:\n    - http://127.0.0.1:1/test\n';
  writeFileSync(join(dir,'checkout.yml'),yaml);
  const methods=[];
  const server=createServer((req,res)=>{
    methods.push(req.method);
    res.setHeader('content-type','application/json');
    if(req.url==='/v1/tests/'+ids.test)res.end(JSON.stringify({name:'checkout load',projectId:ids.project,workspaceId:ids.workspace,
      loadProfile:{virtualUsers:12,agentCount:2},
      locationPlan:{rows:[{kind:'managed',region:'fixture-region',runnerCount:2,weight:1}],managedRegions:['fixture-region']}}));
    else if(req.url==='/v1/tests/'+ids.test+'/files')res.end(JSON.stringify({files:[{fileId:'file-1',filename:'checkout.yml',
      fileRole:'entrypoint',uploadState:'ready',sha256Hex:createHash('sha256').update(yaml).digest('hex')}]}));
    else{res.statusCode=404;res.end('{}');}
  });
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const child=spawn('miniperf',['checkout.yml','-n','-o','provisioning=maxoperf','-o','modules.maxoperf.test-id='+ids.test,
      '-o','modules.maxoperf.project-id='+ids.project,'-o','modules.maxoperf.workspace-id='+ids.workspace],
      {cwd:dir,shell:process.platform==='win32',stdio:['ignore','pipe','pipe'],
        env:{...env,MAXOPERF_API_URL:'http://127.0.0.1:'+server.address().port,MAXOPERF_API_KEY:'local-example-key',
          MAXOPERF_ACCOUNT_ID:'acn-0000000001',MAXOPERF_CONSOLE_URL:'https://console.example.invalid'}});
    const chunks=[];
    child.stdout.on('data',c=>chunks.push(c));child.stderr.on('data',c=>chunks.push(c));
    const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    const output=Buffer.concat(chunks).toString();
    assert.equal(status,1,output);
    assert.match(output,/fixture-region/,'The handoff review must show the saved location plan');
    assert.doesNotMatch(output,/local-example-key/);
    assert.deepEqual([...new Set(methods)],['GET'],'A declined handoff must not write to the API');
  }finally{
    server.close();server.closeAllConnections();rmSync(dir,{recursive:true,force:true});
  }
}
if(import.meta.url===new URL(process.argv[1],'file://'+process.cwd()+'/').href||process.argv[1]?.endsWith('handoff-check.mjs')){
  await checkHandoff();
  console.log('Passed explicit cloud handoff review against a loopback API');
}
