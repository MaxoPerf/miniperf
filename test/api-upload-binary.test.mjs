// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';

const bytes=Buffer.from([0,255,1,254,0x0d,0x0a,0x2d,0x2d,0x80]);
const project=upload=>stringify({
  version:1,
  execution:[{executor:'http',scenario:'files',concurrency:1,iterations:1}],
  scenarios:{files:{steps:[{id:'send',request:{method:'POST',url:'https://example.test/files',status:201,upload}}]}},
});
const binary={field:'file',filename:'logo.bin',contentType:'application/octet-stream',base64:bytes.toString('base64')};

for(const engine of ['k6','locust']){
  test(engine+' sends raw decoded bytes for a base64 upload',async()=>{
    const yaml=project(binary);
    const native=compileNativeApi(yaml,engine);
    assert.deepEqual(native.plan.steps[0].upload,binary);
    await assert.rejects(compilePortableApi(yaml,engine),/upload is not emitted for portable/);
    const files=Object.values(native.files).join('\n');
    assert.match(files,engine==='k6'?/miniperfDecode\(step\.upload\.base64, 'std'\)/:/base64\.b64decode\(step\["upload"\]\["base64"\]\)/);
  });
}

for(const engine of ['jmeter','gatling']){
  test(engine+' rejects a binary upload instead of sending text bytes',async()=>{
    const yaml=project(binary);
    assert.throws(()=>compileNativeApi(yaml,engine),/binary upload is not emitted for (jmeter|gatling).*No request was sent/);
    await assert.rejects(compilePortableApi(yaml,engine),/binary upload is not emitted/);
    // The literal form keeps working.
    compileNativeApi(project({field:'file',filename:'a.txt',content:'hello'}),engine);
  });
}

test('malformed binary uploads fail before traffic',()=>{
  const {base64,...rest}=binary;
  for(const bad of [
    {...rest,base64:''},{...rest,base64:'not base64!'},{...rest,base64:'AAA'},{...rest,base64:'AA=A'},
    {...rest,base64:Buffer.alloc(32769).toString('base64')},{...rest,base64:base64.replace(/=*$/,'')+'\n'},
    {...rest,base64,content:'both'},{...rest,base64:7},{...rest},
  ]) assert.throws(()=>compileNativeApi(project(bad),'k6'),/upload requires/,JSON.stringify(bad).slice(0,80));
  compileNativeApi(project({...rest,base64:Buffer.alloc(32768,7).toString('base64')}),'k6');
});
