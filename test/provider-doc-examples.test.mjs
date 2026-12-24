// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

async function jsonExample(path, heading) {
  const section=(await readFile(path,'utf8')).split(heading)[1];
  const example=section?.match(/```json\n(.*?)\n```/s);
  assert.ok(example, 'Missing decision example in '+path);
  return JSON.parse(example[1]);
}

test('documented plugin text and SDK return value agree for HTTP and browser decisions',async t=>{
  const reply=await jsonExample('docs/inference-providers.md','## Compile and run journeys');
  const sdkValue=await jsonExample('docs/api-runtime.md','## Return a typed decision');
  assert.deepEqual(reply,{decision:sdkValue});
  const dir=await mkdtemp(join(tmpdir(),'doc-provider-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Exercise an explicitly selected local package without a model or network request.
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';
  const pkg=join(dir,'node_modules','documented-provider');
  await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({
    name:'documented-provider',version:'1.0.0',type:'module',exports:'./index.js'
  }));
  await writeFile(join(pkg,'index.js'),`
    const provider={version:'1.0',capabilities:{operations:['runtime'],maxInputBytes:65536,vision:true,toolProposals:false},
      async *stream(request){
        const envelope=${JSON.stringify(reply)};
        yield {type:'text',text:JSON.stringify(request.model==='wrapped'?envelope:envelope.decision)};
        yield {type:'complete'};
      }};
    export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:['stream'],controls:[],sampleKinds:[],capabilities:['assistant:inference']},
      contributions:{inferenceProviders:{chat:provider}}};
  `);
  const provider=model=>createProvider({provider:'plugin:documented-provider#probe:chat',model,
    pluginDir:dir,endpoint:'http://127.0.0.1:1/v1',signal:t.signal});
  for(const observation of [{response:{status:202,body:'awaiting review'}},{pngBase64:'iVBORw0KGgo='}]){
    const evidence={mode:'decide',observationId:sdkValue.observationId,...observation};
    assert.deepEqual(await provider('wrapped').decideControl('Confirmed?',evidence,t.signal),sdkValue);
    await assert.rejects(provider('bare').decideControl('Confirmed?',evidence,t.signal),/invalid_response/);
  }
});
