// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';

const project=(extract,variable='order')=>stringify({
  version:1,
  execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:1}],
  scenarios:{shop:{steps:[
    {id:'open',request:{url:'https://example.test/open',status:200,extract}},
    {id:'lookup',request:{url:'https://example.test/lookup',status:200,query:{ref:'${'+variable+'}'}}},
  ]}},
});
const selectors=[{setCookie:'sid'},{xml:'/orders/order/@id'},{xml:'/orders/order/id'},{html:'formRef'}];

for(const engine of ['k6','locust']){
  test(engine+' accepts cookie, XML and HTML selectors and ships the matching readers',async()=>{
    for(const selector of selectors){
      const yaml=project({order:selector});
      const native=compileNativeApi(yaml,engine);
      assert.deepEqual(native.plan.steps[0].extract,{order:selector});
      assert.deepEqual((await compilePortableApi(yaml,engine)).plan,native.plan);
    }
    const files=Object.values(compileNativeApi(project({order:{xml:'/a/b'}}),engine).files).join('\n');
    assert.match(files,engine==='k6'?/function readXml/:/def _xml\(/);
    assert.match(files,engine==='k6'?/function readCookie/:/def _cookie\(/);
    assert.match(files,engine==='k6'?/function readHtml/:/def _html\(/);
  });
}

for(const engine of ['jmeter','gatling']){
  test(engine+' rejects cookie, XML and HTML selectors until its plugin implements them',async()=>{
    for(const selector of selectors){
      const yaml=project({order:selector});
      assert.throws(()=>compileNativeApi(yaml,engine),/not emitted for (portable )?(jmeter|gatling).*No request was sent/);
      await assert.rejects(compilePortableApi(yaml,engine),/not emitted/);
    }
  });
}

test('malformed or ambiguous body selectors fail before any engine is chosen',()=>{
  for(const bad of [
    {xml:'//id'},{xml:'/a/b[1]'},{xml:'/a/*'},{xml:'a/b'},{xml:'/ns:a'},{xml:'/a/'},{xml:'/a/@b/c'},{xml:'/'+'a/'.repeat(9)+'b'},
    {xml:'/a/password'},{html:'1bad'},{html:'a b'},{html:'token'},{html:'csrf'},{setCookie:'bad name'},{setCookie:'password'},{setCookie:''},
    {setCookie:'sid',html:'formRef'},{css:'input'},{xml:7},
  ]) assert.throws(()=>compileNativeApi(project({order:bad}),'k6'),/extract requires/,JSON.stringify(bad));
  // One body format per response.
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:{html:'formRef'}}),'k6'),/cannot mix/);
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:{form:'x'}}),'k6'),/cannot mix/);
  assert.throws(()=>compileNativeApi(project({order:{xml:'/a/b'},b:'$.id'}),'k6'),/cannot mix/);
  // A cookie reads no body, so it can accompany one body format.
  compileNativeApi(project({order:{setCookie:'sid'},b:{html:'formRef'}}),'k6');
  compileNativeApi(project({order:{setCookie:'sid'},b:'$.id'}),'locust');
});

test('the exported k6 correlation module uses no sticky regular expression (k6 rejects the flag at load time)',()=>{
  const files=compileNativeApi(project({order:{xml:'/a/b'}}),'k6').files;
  assert.doesNotMatch(files['correlation.js'],/\/[dgimsu]*y[dgimsuy]*(?=[;,).\s])/);
});

// The pinned k6 compiles the module at load time. A regular expression it cannot compile (sticky flag,
// repeat count above 1000) aborts every script importing it, before any request.
const k6Binary=process.env.MINIPERF_NATIVE_K6_BINARY;
test('the exported k6 scripts load in the real k6 for every selector kind',{skip:!k6Binary&&'Requires native k6',timeout:60000},async t=>{
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const dir=await mkdtemp(join(tmpdir(),'k6-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const selector of [{header:'X-Order-Id'},{setCookie:'sid'},{xml:'/a/b'},{html:'formRef'},{form:'orderRef'}]){
    for(const [name,text] of Object.entries(compileNativeApi(project({order:selector}),'k6').files))await writeFile(join(dir,name),text);
    await promisify(execFile)(k6Binary,['inspect','main.js'],{cwd:dir}).catch(error=>{throw Error(JSON.stringify(selector)+' '+error.stderr);});
  }
});
