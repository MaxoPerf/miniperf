// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createJourneyProvider} from '@maxoperf/miniperf';
import {brokerLimits,buildEvidence,clip,fitEntry,fitEvidence,fitLooks,validEvidence} from '../dist/journey/question-evidence.js';
import {validatePredicateRequest} from '../dist/journey/predicate.js';

const page=(extra={})=>({url:'http://shop.test/'+'a'.repeat(5000),title:'T'.repeat(5000),text:'visible',
  elements:Array.from({length:600},(_,at)=>({role:'r'.repeat(100),name:'n'.repeat(900)+at})),...extra});
const shown=()=>({path:'steps[1]',protocol:'browser',page:{before:page(),after:page(),calls:[1,-3,2.5,200000,7]}});
const wide=()=>({path:'p'.repeat(3000),protocol:'http',request:{method:'M'.repeat(40),url:'u'.repeat(6000),headers:{['h'.repeat(300)]:'x','ok':'v'.repeat(5000)},body:'b'.repeat(200)},
  response:{status:'s'.repeat(100),headers:{a:'v'.repeat(5000)},body:'r'.repeat(300),messages:Array(300).fill('m'),trailers:{t:'v'.repeat(5000)}}});
// The caps of the broker, one by one: every string over them is a 400 for the whole visit.
const overBroker=(entry)=>{
  const out=[],look=(value,at='')=>{
    if(typeof value==='string'){if(value.length>brokerLimits.text)out.push(at);return;}
    if(value&&typeof value==='object')for(const [key,item] of Object.entries(value))look(item,at+'.'+key);};
  look(entry);
  const snapshot=entry.page?.after;
  if(snapshot&&(snapshot.url.length>2048||snapshot.title.length>1024||snapshot.elements.length>512||snapshot.elements.some(item=>item.role.length>64||item.name.length>512)))out.push('page');
  if(entry.path.length>2048||entry.request&&(entry.request.method?.length>16||entry.request.url.length>4096||Object.entries(entry.request.headers??{}).some(([k,v])=>k.length>256||v.length>4096)))out.push('request');
  if(entry.response&&(String(entry.response.status).length>64&&typeof entry.response.status==='string'||entry.response.messages?.length>256||Object.values({...entry.response.headers,...entry.response.trailers}).some(v=>v.length>4096)))out.push('response');
  return out;
};

// feature: stepActions/if
test('a title of 5000 characters and an address of 5000 characters are clipped to the broker caps and end with the mark',()=>{
  const fit=fitEntry(shown()).page.after;
  assert.equal(fit.title.length,1024);assert.equal(fit.url.length,2048);
  assert.ok(fit.title.endsWith('…')&&fit.url.endsWith('…'));
  assert.equal(fit.elements.length,512);
  assert.ok(fit.elements.every(item=>item.role.length===64&&item.name.length===512));
  assert.deepEqual(fitEntry(shown()).page.calls,[1,7]);
  assert.equal(clip('short',10),'short');
  assert.equal(clip('😀'.repeat(10),4).length<=4,true);
  assert.deepEqual(overBroker(fitEntry(shown())),[]);
});

// feature: stepActions/if
test('every other field of an entry is clipped to its cap too and a cut body is marked cut',()=>{
  const fit=fitEntry(wide());
  assert.equal(fit.path.length,2048);assert.equal(fit.request.method.length,16);assert.equal(fit.request.url.length,4096);
  assert.deepEqual(Object.keys(fit.request.headers),['ok']);assert.equal(fit.request.headers.ok.length,4096);
  assert.equal(fit.response.status.length,64);assert.equal(fit.response.messages.length,256);
  assert.equal(fit.response.headers.a.length,4096);assert.equal(fit.response.trailers.t.length,4096);
  assert.equal(fitEntry({path:'x',protocol:'http',response:{status:200,body:'z'.repeat(200000)}}).cut,true);
  assert.equal(fitEntry({path:'x',protocol:'http',response:{status:200.5,body:'ok'}}).response.status,200);
  assert.equal(fitEntry({path:'x',protocol:'http',junk:1}).junk,undefined);
});

// feature: stepActions/if
test('buildEvidence never gives an entry over a broker cap and validEvidence refuses one that is',()=>{
  const evidence=buildEvidence('Is it there?',[wide(),shown(),{...shown(),marked:true}],['l'.repeat(900)],[wide(),shown()]);
  for(const entry of [...evidence.entries,...evidence.after])assert.deepEqual(overBroker(entry),[],entry.path.slice(0,20));
  assert.ok(Buffer.byteLength(JSON.stringify(evidence))<=brokerLimits.total);
  assert.equal(validEvidence(evidence),true);
  const raw={...evidence,entries:[...evidence.entries.slice(0,-1),{...evidence.entries.at(-1),page:{after:page()}}]};
  assert.equal(validEvidence(raw),false);
  assert.equal(validEvidence(fitEvidence(raw)),true);
  assert.equal(fitEvidence(buildEvidence('Q',[{path:'a',protocol:'http'}])).entries.length,1);
});

// feature: stepActions/if
test('the largest looks pass the broker caps after clipping: six at most, 16 KiB texts, 48 KiB in all, no screenshot',()=>{
  const big=at=>({look:'dom',css:'#'+'c'.repeat(900),part:300,parts:999,refused:'r'.repeat(900),text:'t'.repeat(40000),dom:'d'.repeat(40000),call:wide(),image:'AAAA'+at});
  const looks=fitLooks(Array.from({length:9},(_,at)=>big(at)));
  assert.equal(looks.length,6);
  for(const item of looks){
    assert.equal(item.image,undefined);assert.ok(item.css.length<=512&&item.refused.length<=512&&item.part<=255&&item.parts<=255);
    assert.ok((item.text?.length??0)<=16384&&(item.dom?.length??0)<=16384);
    if(item.call)assert.deepEqual(overBroker(item.call),[]);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(looks))<=brokerLimits.looksBytes);
  assert.ok(looks.some(item=>item.dom.endsWith('…')));
  assert.equal(fitLooks([{look:'dom',image:'AAAA'}],{image:true})[0].image,'AAAA');
  assert.equal(fitLooks([{look:'probe',probe:{kind:'get',target:'x'.repeat(5000)}}])[0].probe.target.length,2048);
});

// feature: stepActions/if
test('a provider clips a title, an address and looks before it sends them, so one field never ends the visit',async t=>{
  const bodies=[];
  const server=createServer(async(request,response)=>{bodies.push(Buffer.concat(await Array.fromAsync(request)).toString());
    response.end(JSON.stringify({choices:[{message:{content:'{"predicate":null,"now":null,"type":"judgement"}'},finish_reason:'stop'}]}));});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const provider=createJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal:AbortSignal.timeout(5000)});
  const evidence={question:'Is it there?',entries:[{path:'steps[0]',protocol:'browser',marked:true,page:{after:page({elements:[]})}}],later:[],limits:{bytes:100352,cut:0}};
  const ask={domain:'browser',question:'Is it there?',guidance:[],mode:'auto',signal:AbortSignal.timeout(5000),evidence,looksLeft:2,
    looked:[{look:'dom',text:'t'.repeat(40000),refused:'r'.repeat(2000)}]};
  assert.throws(()=>validatePredicateRequest({...ask,evidence:{...evidence}}),/Invalid predicate binding/);
  assert.equal((await provider.compilePredicate(ask)).kind,'needs-runtime');
  const sent=bodies.join();
  assert.ok(!sent.includes('T'.repeat(1025)));assert.ok(sent.includes('T'.repeat(1023)+'…'));
  assert.ok(!sent.includes('a'.repeat(2049)));
});
