// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,truncateSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {bundleJourney} from '../dist/journey/bundle.js';

function setup(t,source) {
  const root=mkdtempSync(join(tmpdir(),'journey-bundle-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  function put(name,data) {
    const path=join(root,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,data);
    return path;
  }
  return {root,put,file:put('cart.yml',source)};
}

test('exports lossless, deterministic snapshots of referenced files only, without executing code',t=>{
  const {root,put,file}=setup(t,[
    '# comments and line endings survive export',
    'headers:',
    '  Authorization: Bearer ${secret.LOGIN}',
    '  X-Org: ${env.ORG}',
    'tools: {helper: ./tools/helper.mjs}',
    'datasets: {users: {file: data/users.csv}}',
    'execution: [{scenario: main}]',
    'scenarios:',
    '  main:',
    '    steps:',
    '      - use: login',
    '      - call: helper.signup',
    '  sample:',
    '    steps:',
    '      - upload: {file: logo.png}',
    '',
  ].join('\r\n'));
  put('cart.lock.yaml','# pre-existing lock\nversion: 1\n');
  put('tools/helper.mjs','import "./lib.mjs"; import {writeFileSync} from "node:fs"; writeFileSync(new URL("../ran",import.meta.url),"");');
  put('tools/lib.mjs','throw Error("must never load");');
  put('data/users.csv','name\nTest\n');
  put('flows/login.yaml','steps:\n  - ai: Sign in with ${secret.LOGIN} and ${secret.CODE} via ${env.BASE} using $$'+'{env.IGNORE}\n');
  put('logo.png',Buffer.from([0,255,1,2,100]));
  put('unrelated.txt','unrelated');
  put('.env','LOGIN=private');
  const bundle=bundleJourney(file);
  assert.deepEqual(bundle,bundleJourney(file));
  assert.equal(bundle.entry,'cart.yml');
  assert.deepEqual(bundle.bindings,{secret:['CODE','LOGIN'],env:['BASE','ORG']});
  assert.deepEqual(Object.keys(bundle.files),['cart.lock.yaml','cart.yml','data/users.csv','flows/login.yaml','logo.png','tools/helper.mjs','tools/lib.mjs']);
  for(const [name,bytes] of Object.entries(bundle.files)) assert.deepEqual(Buffer.from(bytes,'base64'),readFileSync(join(root,name)));
  assert.equal(existsSync(join(root,'ran')),false);
});

test('rejects symlinked entries, locks, dependencies and external paths',t=>{
  const {root,file,put}=setup(t,'scenarios: {main: {steps: []}}');
  const alias=join(root,'alias.yaml');
  symlinkSync(file,alias);
  assert.throws(()=>bundleJourney(alias));
  assert.deepEqual(Object.keys(bundleJourney(file).files),['cart.yml']);
  symlinkSync(join(root,'missing'),join(root,'cart.lock.yaml'));
  assert.throws(()=>bundleJourney(file));
  const child=put('sub/test.yaml','datasets: {data: {file: ../cart.yml}}\nscenarios: {main: {steps: []}}');
  assert.throws(()=>bundleJourney(child));
  linkSync(file,join(root,'sub/data.txt'));
  put('sub/test.yaml','datasets: {data: {file: data.txt}}\nscenarios: {main: {steps: []}}');
  assert.throws(()=>bundleJourney(child),/hard links/);
  put('sub/test.yaml','tools: {helpers: ./alias.mjs}\nscenarios: {main: {steps: [{call: helpers.test}]}}');
  symlinkSync(put('sub/module.mjs','export const test=()=>1'),join(root,'sub/alias.mjs'));
  assert.throws(()=>bundleJourney(child));
});

test('allows secret-typed flow parameters and ignores commented binding examples',t=>{
  const {file,put}=setup(t,'# ${env.EXAMPLE}\nscenarios:\n  main:\n    steps:\n      - use: login\n        with:\n          password: ${secret.PASS}\n');
  put('flows/login.yaml','parameters: {password: secret}\nsteps:\n  - type: {css: "#pw", value: "${password}"}');
  assert.deepEqual(bundleJourney(file).bindings,{secret:['PASS'],env:[]});
});

test('refuses private paths and material without disclosing values in errors',t=>{
  const {file,put}=setup(t,'');
  for(const [path,data] of [
    ['.env.local','PRIVATE'],['vendor/.env','PRIVATE'],['node_modules/lib/data','PRIVATE'],
    ['backup.p12','PRIVATE'],['data.txt','-----BEGIN OPENSSH PRIVATE KEY-----'],
    ['headers.txt','Authorization: Bearer PRIVATE'],['settings.json','{"password":"PRIVATE"}'],
    ['secret.csv','user,"password"\nme,PRIVATE'],['backup.txt','API_TOKEN=PRIVATE'],
  ]){
    put(path,data);
    put('cart.yml','datasets: {data: {file: '+path+'}}\nscenarios: {main: {steps: []}}');
    assert.throws(()=>bundleJourney(file),e=>!e.message.includes('PRIVATE'),path);
  }
  put('cart.yml','headers: {X-Api-Key: "PRIVATE"}\nscenarios: {main: {steps: []}}');
  assert.throws(()=>bundleJourney(file),e=>!e.message.includes('PRIVATE'));
  put('cart.yml','headers: {"Authoriz\\x61tion": "PRIVATE"}\nscenarios: {main: {steps: []}}');
  assert.throws(()=>bundleJourney(file),e=>!e.message.includes('PRIVATE'));
});

test('enforces a cumulative 16 MiB limit before encoding',t=>{
  const {file,put}=setup(t,'datasets: {data: {file: data.bin}}\nscenarios: {main: {steps: []}}');
  truncateSync(put('data.bin',''),16*1024*1024);
  assert.throws(()=>bundleJourney(file),/16 MiB/);
});

test('portable Use lines carry a secret binding and reject literal credentials',t=>{
  const {file,put}=setup(t,'');
  put('flows/Sign in with Google.yaml','parameters: {USER: string, PASSWORD: secret}\nsteps:\n  - type: {css: "#name", value: "${USER}"}\n  - type: {css: "#pw", value: "${PASSWORD}"}');
  const source='scenarios:\n  main:\n    steps:\n      - ai: Use Sign in with Google with USER=bob, PASSWORD=secret:SHOP_PW\n';
  put('cart.yml',source);
  const bundle=bundleJourney(file);
  assert.deepEqual(bundle.bindings,{secret:['SHOP_PW'],env:[]});
  assert.equal(Buffer.from(bundle.files['cart.yml'],'base64').toString(),source);
  for(const value of ['PRIVATE','"secret:PRIVATE"','secret:PRIVATE plus text','secret:PRIVATE/path']){
    put('cart.yml',source.replace('secret:SHOP_PW',value));
    assert.throws(()=>bundleJourney(file),e=>!e.message.includes('PRIVATE'));
  }
  for(const line of ['# PASSWORD=secret:PRIVATE','# secret:PRIVATE','headers: {Password: PRIVATE}']){
    put('cart.yml',source+line+'\n');
    assert.throws(()=>bundleJourney(file),e=>!e.message.includes('PRIVATE'));
  }
});
