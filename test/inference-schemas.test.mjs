// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {catalog,inferVersion,validate} from '../dist/schemas/index.js';

const exec=promisify(execFile), cli=resolve('dist/cli.js');
const examples=JSON.parse(await readFile(new URL('../schemas/fixtures/inference-provider.json',import.meta.url),'utf8'));
const request=examples.find(x=>x.id==='inference-request').value;

test('inference history matches an actual approved CLI request, yielded events and serialized SDK refusal',async t=>{
  const project=await mkdtemp(join(tmpdir(),'inference-schema-'));
  t.after(()=>rm(project,{recursive:true,force:true}));
  const pkg=join(project,'node_modules','schema-provider');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'schema-provider',version:'1.0.0',type:'module',exports:'./index.js'}));
  const sdk=pathToFileURL(resolve('packages/sdk/dist/index.js')).href;
  await writeFile(join(pkg,'index.js'),`import {InferenceFailure} from ${JSON.stringify(sdk)};
import {appendFileSync} from 'node:fs';
const record=(id,value)=>appendFileSync('wire.jsonl',JSON.stringify({id,version:'1.0.0',value})+'\\n');
export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:['stream'],controls:[],sampleKinds:[],capabilities:['assistant:inference']},
  contributions:{inferenceProviders:{local:{version:'1.0',capabilities:{operations:['diagnose'],maxInputBytes:1024,toolProposals:true},
    async *stream(request) {
      if (request.model==='refusal') {const error=new InferenceFailure('refused');record('inference-failure',error);throw error;}
      record('inference-request',request);
      for(const event of [{type:'text',text:'Two samples.'},{type:'tool-proposal',name:'project.validate',arguments:{path:'run.yml'}},{type:'complete'}]) {
        record('inference-event',event);yield event;
      }
    }}}}};`);
  for (const model of ['fixture','refusal']) {
    const args=[cli,'assistant','diagnose','--model',model,'--prompt','Explain the result','--context','Two samples',
      '--plugin','schema-provider','--allow-unsigned-plugin','--provider','probe:local','--endpoint','http://127.0.0.1:8123/infer'];
    const preview=JSON.parse((await exec(process.execPath,args,{cwd:project})).stdout).preview;
    assert.deepEqual(validate('inference-request','1.0.0',preview.request),[]);
    const send=exec(process.execPath,[...args,'--send','--approve-digest',preview.digest],{cwd:project});
    if (model==='refusal') await assert.rejects(send,error=>error.code===1 && /Inference provider: refused/.test(error.stderr));
    else assert.match((await send).stdout,/toolProposals.*project\.validate/);
  }
  const actual=(await readFile(join(project,'wire.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(actual,examples);
  for(const {id,version,value} of actual) {
    assert.equal(inferVersion(id,value),version);
    assert.deepEqual(validate(id,version,value),[]);
    assert.equal(catalog.find(entry=>entry.id===id && entry.version===version).owner,'miniperf-sdk');
  }
});

test('inference schemas enforce version, event discriminator, typed failure codes and UTF-8 byte budgets',()=>{
  const invalid=(id,value)=>assert.ok(validate('inference-'+id,'1.0.0',value).length);
  for(const version of [undefined,1,'2.0']) {
    invalid('request',{...request,version});
    assert.throws(()=>inferVersion('inference-request',{...request,version}),/Unsupported/);
  }
  invalid('request',{...request,mode:'hosted'});
  invalid('request',{...request,context:'é'.repeat(32768)});
  invalid('request',{...request,endpoint:'http://outside.example/infer'});
  for(const event of [{type:'text',text:4},{type:'text',text:'é'.repeat(32769)},{type:'tool-proposal',name:'project.validate'},
    {type:'tool-proposal',name:'!invalid',arguments:{}},{type:'tool-proposal',name:'valid',arguments:[]},
    {type:'tool-proposal',name:'valid',arguments:{x:'é'.repeat(4096)}},{type:'failure',code:'refused'},{type:'unknown'}]) {
    invalid('event',event);
  }
  invalid('failure',{});invalid('failure',{code:'nonexistent'});
  assert.throws(()=>validate('inference-event','2.0.0',{type:'complete'}),/Unknown schema/);
});
