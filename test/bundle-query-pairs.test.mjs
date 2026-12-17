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
  function write(steps){
    writeFileSync(file,JSON.stringify({scenarios:{shop:{steps}}}));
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
