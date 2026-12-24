// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeApiExecutors,nativeApiExecutorList,canPackageApi} from '../dist/portable-executors.js';
import {nativeApiEngines} from '../dist/journey/project.js';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {stringify} from 'yaml';

const yaml=stringify({version:1,execution:[{executor:'http',scenario:'a'}],
  scenarios:{a:{steps:[{id:'r',request:{url:'https://shop.example/x',status:200}}]}}});

test('every registered native engine is exported, packaged and rejected only by name',async()=>{
  assert.deepEqual(nativeApiEngines(),nativeApiExecutors);
  assert.equal(canPackageApi('vegeta'),false);
  for(const engine of nativeApiExecutors){
    assert.ok(Object.keys(compileNativeApi(yaml,engine).files).length>0,engine);
    assert.ok(await compilePortableApi(yaml,engine),engine);
  }
  for(const bad of ['vegeta','toString','__proto__']){
    assert.throws(()=>compileNativeApi(yaml,bad),new RegExp(nativeApiExecutorList));
    await assert.rejects(compilePortableApi(yaml,bad),new RegExp(nativeApiExecutorList));
  }
});
