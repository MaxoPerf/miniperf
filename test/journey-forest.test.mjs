// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {PNG} from 'pngjs';
import {libraryRequest} from '../examples/api/journey/server.mjs';

test('forest lab sends the visible cover to the evaluator and keeps the compiled reservation frozen',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'forest-lab-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  let cover=true;
  const phases=[];
  const server=createServer(async(req,res)=>{
    if(req.url==='/forest.svg'&&!cover)return res.writeHead(404).end();
    if(req.url!=='/v1/chat/completions')return libraryRequest(req,res);
    let body='';
    for await(const part of req)body+=part;
    const {messages,model}=JSON.parse(body);
    phases.push(model);
    let response={steps:[{click:{css:'#reserve'}}]};
    if(model==='writer'&&messages[1].content.includes('forest cover')){
      assert.match(messages[0].content,/runtime.*assert/);
      response={steps:[{runtime:'assert'}]};
    }
    if(model==='reader'){
      const [text,image]=messages[1].content;
      const {evidence}=JSON.parse(text.text);
      assert.match(text.text,/Ensure page shows a picture of a book with a forest cover/);
      const {data}=PNG.sync.read(Buffer.from(image.image_url.url.split(',')[1],'base64'));
      // Count pixels of the illustration's evergreen ink, independent of DOM labels.
      let green=0;
      for(let i=0;i<data.length;i+=4)
        if(data[i]<12&&data[i+1]>42&&data[i+1]<56&&data[i+2]>38&&data[i+2]<52)green++;
      response={decision:{schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:green>2000?'pass':'fail'}};
    }
    // An open page asks the writer for the end of the line; without one it names what it left out.
    if(response.steps)response=/"view":/.test(messages[1].content)
      ?{steps:[...response.steps,{done:true,left:[]}]}:{...response,left:[]};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(response)}}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  for(const name of ['forest.yaml','forest-agent.yaml']){
    const source=await readFile('examples/api/journey/'+name,'utf8');
    await writeFile(join(cwd,name),source.replace('http://127.0.0.1:41417',base).replace('name: chrome','executablePath: '+JSON.stringify(process.env.MINIPERF_TEST_CHROME)));
  }
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{cwd,timeout:20000});
  const reader=['--trust-tools','--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',base+'/v1'];
  await cli('run','forest.yaml',...reader);
  await cli('compile','forest-agent.yaml','--compile-provider','local','--compile-model','writer','--compile-endpoint',base+'/v1');
  const plan=JSON.parse((await cli('plan','forest-agent.yaml','--explain')).stdout).scenarios[0];
  assert.equal(plan.resolution.at(-1).modeSource,'lock');
  assert.equal(plan.runtimeAI.perIteration,1);
  await assert.rejects(cli('run','forest-agent.yaml','--frozen','--trust-tools'),/runtime-provider/);
  const replay=()=>cli('run','forest-agent.yaml','--frozen',...reader);
  assert.equal(JSON.parse((await replay()).stdout).failed,0);
  cover=false;
  await assert.rejects(replay(),e=>e.code===1&&e.stderr.includes("RUNTIME_AI_ASSERTION_FALSE"));
  assert.deepEqual(phases,['reader','writer','writer','reader','reader']);
});
