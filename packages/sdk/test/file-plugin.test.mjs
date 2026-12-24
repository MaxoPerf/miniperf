// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {filePlugin,SDK_VERSION} from '@maxoperf/miniperf-sdk';

const contributions={schedulers:{waves:{create:()=>({admit:()=>true})}}};
const manifest=id=>({id,packageVersion:'0.0.0',sdkVersion:SDK_VERSION,configSchema:{},hooks:[],sampleKinds:[],controls:[],
  capabilities:['lifecycle','samples','reporter:lifecycle']});

test('a named or default contributions export gets the default manifest, named after the file',()=>{
  for(const module of [{contributions},{default:{contributions}}])
    assert.deepEqual(filePlugin(module,'./plugins/burst.ts',SDK_VERSION),{manifest:manifest('burst'),contributions});
});

test('a manifest export overrides id, configSchema and sampleKinds only',()=>{
  const own={id:'waves',configSchema:{type:'object'},sampleKinds:['request']};
  assert.deepEqual(filePlugin({contributions,manifest:own},'./My Plugin.ts',SDK_VERSION).manifest,
    {...manifest('waves'),configSchema:{type:'object'},sampleKinds:['request']});
  assert.throws(()=>filePlugin({contributions,manifest:{...own,capabilities:['assistant:inference'],packageVersion:'9.0.0'}},'./a.ts',SDK_VERSION),
    {message:'The manifest of ./a.ts sets capabilities, packageVersion. A project file sets only id, configSchema, sampleKinds. A package also states sdkVersion and packageVersion, and is named by its package name.'});
});

test('refuses an unusable file name and a module without contributions',()=>{
  assert.throws(()=>filePlugin({contributions},'./plugins/My Plugin.ts',SDK_VERSION),
    {message:'Rename ./plugins/My Plugin.ts. Plugin names use lowercase letters, digits, dots, dashes and underscores.'});
  for(const module of [{},{default:{}},{contributions:[]},{default:null}])
    assert.throws(()=>filePlugin(module,'./a.ts',SDK_VERSION),{message:'Expected an exported contributions object'});
});
