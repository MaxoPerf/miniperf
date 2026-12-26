// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileJourney} from '../dist/journey/api.js';
import {createProvider} from '../dist/journey/provider.js';
import {localStep} from '../dist/journey/line-steps.js';

const root=new URL('../examples/bench-corpus/',import.meta.url).pathname;
const suites=['browser','api','load','runtime-ai'];
const cases=[];
for(const suite of suites)for(const id of await readdir(join(root,suite)))cases.push({suite,id,dir:join(root,suite,id)});
const load=async c=>({...c,fixture:await import(pathToFileURL(join(c.dir,'fixture.mjs'))),
  expected:JSON.parse(await readFile(join(c.dir,'expected.json'),'utf8'))});

// ---- usage hook (C1, C2)
async function llm(t,body,stream=false){
  const server=createServer((req,res)=>{
    req.resume();
    req.on('end',()=>{
      const content=JSON.stringify({steps:[{click:{css:'#go'}}]});
      if(!stream)return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}],...body}));
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.write('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}]})+'\n\n');
      if(body.usage)res.write('data: '+JSON.stringify({choices:[],usage:body.usage})+'\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {provider:'local',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',model:'m1',signal:t.signal};
}

test('C1 onUsage reports exact token counts from buffered and streamed replies',async t=>{
  for(const stream of [false,true]){
    const seen=[];
    const options=await llm(t,{usage:{prompt_tokens:11,completion_tokens:7}},stream);
    const p=createProvider({...options,stream,onUsage:u=>seen.push(u)});
    assert.deepEqual(await p.compile('click #go'),[{click:{css:'#go'}}]);
    assert.deepEqual(seen,[{promptTokens:11,completionTokens:7,provider:'local',model:'m1'}],'stream='+stream);
  }
});

test('C2 omitting onUsage or usage never invents numbers and does not change the result',async t=>{
  const seen=[];
  const none=createProvider({...await llm(t,{}),onUsage:u=>seen.push(u)});
  assert.deepEqual(await none.compile('click #go'),[{click:{css:'#go'}}]);
  assert.deepEqual(seen,[]);
  const bare=createProvider(await llm(t,{usage:{prompt_tokens:1,completion_tokens:1}}));
  assert.deepEqual(await bare.compile('click #go'),[{click:{css:'#go'}}]);
});

// ---- corpus (C3-C5)
test('corpus has at least two cases per suite and one planted falsePass',async()=>{
  for(const suite of suites)assert.ok(cases.filter(c=>c.suite===suite).length>=2,suite);
  const planted=(await Promise.all(cases.map(load))).filter(c=>c.fixture.planted==='falsePass');
  assert.equal(planted.length,1);
  assert.equal(planted[0].expected.deterministicReplay,false);
});

test('C3 every corpus case compiles through the unmodified compileJourney, C5 and closes its fixture',async t=>{
  for(const c of await Promise.all(cases.map(load))){
    const fx=await c.fixture.start();
    const dir=await mkdtemp(join(tmpdir(),'bench-corpus-'));
    try{
      const file=join(dir,'journey.yaml');
      await writeFile(file,(await readFile(join(c.dir,'journey.yaml'),'utf8')).replaceAll('__BASE__',fx.base));
      const script=c.fixture.script(fx.base),asked=[];
      await compileJourney(file,{signal:t.signal,correlation:{off:true},provider:{
        // A browser step's prompt may lead with an earlier-steps block; the instruction is its last line.
        async compile(prompt){const instruction=prompt.slice(prompt.lastIndexOf('\n')+1);asked.push(instruction);return structuredClone(script[instruction]);},
        async decide(){throw Error('compile must not decide');}}});
      // A pause, a scroll or a check of the page that the sentence spells out compiles without a model.
      assert.deepEqual(asked.sort(),c.expected.aiDecisions.filter(d=>c.suite!=='runtime-ai'&&!localStep(d.instruction)).map(d=>d.instruction).sort(),c.suite+'/'+c.id);
      assert.ok((await readFile(join(dir,'journey.lock.yaml'),'utf8')).length>0);
    }finally{await fx.close();await rm(dir,{recursive:true,force:true});}
  }
});

test('C4 the planted fixture answers differently on its second request',async()=>{
  const c=await load(cases.find(c=>c.id.startsWith('falsepass')));
  const fx=await c.fixture.start();
  try{
    const [a,b]=[await (await fetch(fx.base+'/')).text(),await (await fetch(fx.base+'/')).text()];
    assert.notEqual(a,b);
    assert.match(a,/Continue/);assert.match(b,/Proceed/);
  }finally{await fx.close();}
});
