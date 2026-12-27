// tier: unit
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {packJourney,previewJourneyBundle} from '../dist/journey/exchange.js';

const url='https://shop.example/items';

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'bundle-query-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'flows'));
  const file=join(root,'shop.yaml'),archive=join(root,'export.json');
  function write(steps,executor){
    writeFileSync(file,JSON.stringify({execution:[{scenario:'shop',executor}],scenarios:{shop:{steps}}}));
  }
  return {file,archive,write,flow:join(root,'flows/search.yaml')};
}

test('packing checks every HTTP query pair, including repeated names, without disclosing values',async t=>{
  const {file,archive,write}=fixture(t);
  for(const key of ['params','query']){
    for(const name of ['token','X-Api-Key','ACCESS_TOKEN',' Password ']){
      write([{request:{url,[key]:[[name,'${secret.ACCESS}'],['sort','title'],[name,'PRIVATE']]}}]);
      const safe=error=>/Possible private material/.test(error.message)&&!error.message.includes('PRIVATE');
      assert.throws(()=>previewJourneyBundle(file),safe);
      await assert.rejects(packJourney(file,archive,'0'.repeat(64)),safe);
      assert.equal(existsSync(archive),false);
    }
  }
});

test('flow expansion checks the bound query name and value inside a loop',t=>{
  const {file,flow,write}=fixture(t);
  writeFileSync(flow,JSON.stringify({steps:[{request:{url,params:[['${field}','${input}']]}}]}));
  const setup=input=>write([{repeat:2,steps:[{use:'search',with:{field:'token',input}}]}]);
  setup('PRIVATE');
  assert.throws(()=>previewJourneyBundle(file),/Possible private material/);
  setup('${secret.ACCESS}');
  assert.deepEqual(previewJourneyBundle(file).bindings,{secret:['ACCESS'],env:[]});
});

test('ordered bindings, escaped literal names and pair-shaped JSON data survive packing',async t=>{
  const {file,archive,write}=fixture(t);
  write([{request:{
    method:'POST',url,
    params:[['token','${secret.ACCESS}'],['token','${secret.SECOND}'],['$$'+'{env.LITERAL}','a']],
    query:[['sort','${env.SORT}']],
    json:{request:{params:[['token','example']]},query:[['password','example']]},
  }}]);
  const preview=previewJourneyBundle(file);
  assert.deepEqual(preview.bindings,{secret:['ACCESS','SECOND'],env:['SORT']});
  assert.deepEqual(await packJourney(file,archive,preview.revision),preview);
});

test('packing collects condition operands from every case of nested switches',async t=>{
  const {file,archive,write}=fixture(t);
  const request={request:{url}};
  write([request,{switch:{ai:'Which route?'},cases:{
    ready:[{if:'env.REGION == "env.LITERAL"',then:[{assert:'secret.SESSION != ""'}]}],
    pending:[request,{switch:{ai:'What is the next route?'},cases:{
      retry:[{repeat:2,do:[{assert:{expression:'env.RETRY == "yes"'}}]}],
      finish:[{assert:{expression:'env.FINISH == "yes"'}}],
    }}],
  }}],'http');
  const preview=previewJourneyBundle(file);
  assert.deepEqual(preview.bindings,{secret:['SESSION'],env:['FINISH','REGION','RETRY']});
  assert.deepEqual(await packJourney(file,archive,preview.revision),preview);
});

test('packing validates ordered query pairs in an expanded switch case',async t=>{
  const {file,archive,write,flow}=fixture(t);
  const request={request:{url}};
  for(const key of ['params','query']){
    writeFileSync(flow,JSON.stringify({steps:[{request:{url,[key]:[['${field}','${input}']]}}]}));
    write([request,{switch:{ai:'Choose a route'},cases:{
      ready:[],pending:[request,{switch:{ai:'Choose an action'},cases:{
        continue:[],retry:[{use:'search',with:{field:'token',input:'sample'}}],
      }}],
    }}],'http');
    assert.throws(()=>previewJourneyBundle(file),/Possible private material/);
    await assert.rejects(packJourney(file,archive,'0'.repeat(64)),/Possible private material/);
    assert.equal(existsSync(archive),false);
  }
});

test('a cookie step may name any cookie, and only a plain value of a private cookie is refused',t=>{
  const {file,write}=fixture(t);
  for(const step of [
    {storeCookie:{cookie:'e2e_session'},save:'visit'},
    {storeCookie:{cookie:'auth_token',required:true},save:'visit'},
    {storeCookie:'auth_token',save:'visit'},
    {setCookie:{cookie:'theme',value:'dark'}},
    {setCookie:{cookie:'auth_token',value:'${secret.LOGIN}'}},
  ]) {
    write([{go:url},step]);
    assert.doesNotThrow(()=>previewJourneyBundle(file),JSON.stringify(step));
  }
  for(const cookie of [
    {cookie:'auth_token',value:'PRIVATE'},{cookie:'session',value:'PRIVATE'},{cookie:'PHPSESSID',value:'8f3a9c1d77e0aa51b2'},
    {cookie:'connect.sid',value:'PRIVATE'},{cookie:'theme',value:'eyJhbGciOiJIUzI1NiJ9.abc.def'},{cookie:'theme',value:'${secret.A}PRIVATE'},
    {value:'PRIVATE',cookie:'session'},{cookie:'theme',value:'dark hunter2'},
  ]) {
    write([{go:url},{setCookie:cookie}]);
    assert.throws(()=>previewJourneyBundle(file),error=>/Possible private material/.test(error.message)&&!error.message.includes(cookie.value),JSON.stringify(cookie));
  }
  for(const field of [{cookie:'theme',value:'Zk39dkQpLmN4xYz8'},{cookie:'Zk39dkQpLmN4xYz8'},'Zk39dkQpLmN4xYz8']) {
    write([{go:url},{storeCookie:field,save:'visit'}]);
    assert.throws(()=>previewJourneyBundle(file),undefined,JSON.stringify(field));
  }
  write([{go:url},{setCookie:{cookie:'Zk39dkQpLmN4xYz8',value:'dark'}}]);
  assert.throws(()=>previewJourneyBundle(file),/Possible private material/);
});
