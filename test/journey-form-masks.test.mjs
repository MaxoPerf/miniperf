// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {formMasks} from '../dist/journey/form-masks.js';
import {secretForms} from '../dist/journey/http-evidence.js';

const field=(input,css='#field')=>({ai:{action:'type',runtimeOperation:'type',runtimeArguments:{css},input}});
test('collects literal runtime form inputs across plans and nested flow branches',()=>{
  const plans=[{steps:[{transaction:'checkout',steps:[field('alpha'),{if:true,then:[field('bravo')],else:[{repeat:2,do:[field('charlie')]}]}]}]},
    {steps:[field('alpha'),{ai:{action:'type',runtimeOperation:'type',input:'ignored'}}]}];
  assert.deepEqual(formMasks(plans),['alpha','bravo','charlie']);
  assert.throws(()=>formMasks([{steps:[{if:true,then:[field('abc')]}]}]),/at least four/);
});

test('a secret is masked in every spelling of an address, and a value that looks like a path hides no ordinary word',()=>{
  const spelled=(secret,change)=>{const url=new URL('http://shop.test/');change(url,secret);return new URL(url.href).href;};
  const places=[(url,secret)=>{url.search='key='+secret;},(url,secret)=>{url.pathname='/in/'+secret+'/x';},(url,secret)=>{url.searchParams.set('key',secret);},
    (url,secret)=>{url.pathname='/'+encodeURIComponent(secret);},(url,secret)=>{url.hash=secret;}];
  for(const secret of ['se cret/&+tok=\u00e47','sec"ret<1>','abcdefgh '])for(const place of places){
    const text=spelled(secret,place);
    assert.ok(secretForms([secret]).some(form=>text.includes(form)),text);
  }
  assert.ok(secretForms(['MyTenantKey9']).includes('mytenantkey9'));
  assert.ok(secretForms(['p\u00e4ssw\u00f6rd']).includes(new URL('http://p\u00e4ssw\u00f6rd').hostname));
  assert.doesNotThrow(()=>secretForms(['\ud800abc']));
  for(const value of ['/health','./bin','a/../b','?page','/api'])
    assert.deepEqual(secretForms([value]).filter(form=>'healthy binary page about the api, also abb'.includes(form)),[],value);
});
