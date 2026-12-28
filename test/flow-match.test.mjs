// tier: unit
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {parse} from 'yaml';
import {flowQuestion,matchFlows,useLine} from '../dist/journey/flow-match.js';

const flows=[{name:'Login',description:'Sign in',params:['user','password']},{name:'Guest checkout',params:['email']},{name:'Checkout',params:[]}];
// The answers are written here as a model gives them; scripts/prompts.mjs and the measured cases cover the prompt itself.
const recorded=matches=>{const calls=[];return {calls,ask:async(prompt,data)=>{calls.push({prompt,data:JSON.parse(data)});return {matches};}};};
const lines=(...texts)=>texts.map((text,i)=>({lineId:'L'+(i+1),text}));

test('one call for all lines; a match carries only what the line says',async()=>{
  const model=recorded([{lineId:'L1',flows:[{name:'Login',with:{user:'ann',password:'made-up',admin:'ann'}}]},
    {lineId:'L2',flows:[{name:'Login',with:{user:'${secret.USER}'}},{name:'Unknown'}]},{lineId:'L9',flows:[{name:'Login'}]}]);
  const found=await matchFlows(lines('Log in as Ann','Log in as ${secret.USER}','Log out'),flows,model.ask);
  assert.equal(model.calls.length,1);
  assert.deepEqual(model.calls[0].data.flows[0],{name:'Login',description:'Sign in',params:['user','password']});
  assert.deepEqual([...found],[['L1',[{name:'Login',with:{user:'ann'}}]],['L2',[{name:'Login'}]]]);
  assert.equal(useLine(found.get('L1')[0]),'Use Login with user=ann');
  assert.equal(useLine({name:'Login',with:{user:'Ann Lee'}}),'Use Login with user="Ann Lee"');
});

test('two flows that fit are both offered, and no flow that fits asks nothing',async()=>{
  const two=recorded([{lineId:'L1',flows:[{name:'Checkout'},{name:'Guest checkout'},{name:'Checkout'}]}]);
  const uses=(await matchFlows(lines('Place the order'),flows,two.ask)).get('L1');
  assert.deepEqual(flowQuestion(uses),{text:'Use the flow "Checkout" or "Guest checkout"?',choices:[
    {id:'use:Checkout',label:'Use Checkout',use:'Checkout'},{id:'use:Guest checkout',label:'Use Guest checkout',use:'Guest checkout'},
    {id:'no',label:'No, compile the sentence'}]});
  assert.equal((await matchFlows(lines('Click the Login link'),flows,recorded([]).ask)).size,0);
  assert.equal((await matchFlows(lines('Sign in'),flows,async()=>'not an object')).size,0);
});

test('a project without flows makes no call',async()=>{
  const model=recorded([]);
  assert.equal((await matchFlows(lines('Log in'),[],model.ask)).size,0);
  assert.equal((await matchFlows([],flows,model.ask)).size,0);
  assert.equal(model.calls.length,0);
});

// The measured cases: given the answer they want, nothing of it is lost on the way through.
test('every wanted flow and value of the case list comes through',async()=>{
  const {catalogues,cases}=parse(await readFile(new URL('../prompts/flows/cases.yaml',import.meta.url),'utf8'));
  assert.ok(cases.length>40);
  for(const {id,words,flows:at,want} of cases){
    const answer=want.length?[{lineId:'L1',flows:want.map(({use,with:values})=>({name:use,with:values}))}]:[];
    const found=(await matchFlows(lines(words),catalogues[at],recorded(answer).ask)).get('L1')??[];
    assert.deepEqual(found.map(({name,with:values})=>({use:name,...(values&&{with:values})})),want,id);
  }
});
