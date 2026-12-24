// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';

// One packed project revision, run against a healthy and a broken app. The decision endpoint is controlled, not a model.
const project=resolve('test/fixtures/runtime-project/project.yaml');
const cli=resolve('dist/cli.js');
const miniperf=(args,env={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{env:{...process.env,...env},timeout:60000},
  (error,stdout,stderr)=>done({code:error?error.code??1:0,text:stdout+stderr})));
const page=broken=>`<body><input aria-label="Code"><button onclick="fetch('/effect?code='+encodeURIComponent(document.querySelector('input').value))${broken?'.catch(()=>{})':''}">Save</button></body>`;

const executablePath=process.env.MINIPERF_TEST_CHROME;

async function run(broken){
  const effects=[],decisions=[];
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://x');
    if(url.pathname==='/effect'){if(!broken)effects.push(url.searchParams.get('code'));return res.end('ok');}
    if(req.method!=='POST'){res.setHeader('content-type','text/html');return res.end(page(broken));}
    let body='';req.on('data',c=>body+=c);req.on('end',()=>{
      const content=JSON.parse(body).messages.at(-1).content;
      const {evidence}=JSON.parse(content[0].text);
      const base={schemaVersion:2,observationId:evidence.observationId};
      const want=evidence.mode==='type'?'Code':'Save';
      const decision=evidence.mode==='assert'
        ?{...base,kind:'assertion',outcome:effects.includes('public-code-7')?'pass':'fail'}
        :{...base,kind:'action',op:'click',targetRef:evidence.elements.find(e=>e.name===want).ref};
      decisions.push(evidence.mode);
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({decision})}}]}));
    });
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const output=await mkdtemp(join(tmpdir(),'mp-runtime-project-'));
  const browser=await chromium.launchServer({executablePath});
  try{
    const result=await miniperf(['run',project,'--provider','local','--endpoint',origin+'/v1','--model','controlled','--allow-generated','--env','SITE','--browser-endpoint','BROWSER','--plain','--output',output],{SITE:origin,BROWSER:browser.wsEndpoint()});
    return {...result,effects,decisions};
  }finally{await browser.close();server.closeAllConnections();server.close();await rm(output,{recursive:true,force:true});}
}

test('one packed runtime AI project revision has its effect, and fails when the effect is missing',{skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:150000},async t=>{
  const source=await readFile(project,'utf8');
  const pack=await miniperf(['project','pack',project]);
  const revision=pack.text.match(/sha256:[a-f0-9]{64}|\b[a-f0-9]{64}\b/)?.[0];
  assert.ok(revision,pack.text);
  t.diagnostic('project revision '+revision);
  const healthy=await run(false);
  assert.equal(healthy.code,0,healthy.text);
  assert.deepEqual(healthy.effects,['public-code-7']);
  assert.deepEqual(healthy.decisions,['type','act','assert']);
  const broken=await run(true);
  assert.notEqual(broken.code,0,broken.text);
  assert.match(broken.text,/RUNTIME_AI_ASSERTION_FALSE/);
  assert.deepEqual(broken.effects,[]);
  assert.equal(await readFile(project,'utf8'),source);
  assert.equal((await miniperf(['project','pack',project])).text,pack.text);
});
