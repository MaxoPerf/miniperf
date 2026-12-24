// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {workloadGrammar,workloadKeys} from '../dist/workload-keys.js';
import {aliasFor} from '../dist/yaml-spelling.js';
import {areas} from '../scripts/features.mjs';

// Every grammar position, as a function that wraps a mapping into a whole workload at that position.
function positions(rule,wrap=value=>value,path='',out=[]){
  if(!rule)return out;
  if(rule.keys)for(const key of rule.keys)out.push({path,key,wrap});
  for(const [name,child] of Object.entries(rule.fields??{}))
    positions(child,value=>wrap({[name]:value}),path+'/'+name,out);
  if(rule.values)positions(rule.values,value=>wrap({chosen:value}),path+'/*',out);
  if(rule.items){
    // Request options of a controller apply only when the item is one.
    const controller=rule.items.keys?.includes('include-timers');
    positions(rule.items,value=>wrap([controller?{transaction:'t',...value}:value]),path+'/[]',out);
  }
  for(const [module,child] of Object.entries(rule.byModule??{}))
    positions(child,value=>wrap({module,...value}),path+'/'+module,out);
  return out;
}

test('every classic workload field accepts both spellings at every grammar position and refuses both at once',async()=>{
  const all=positions(workloadGrammar()),seen=new Set();
  for(const {path,key,wrap} of all){
    const alias=aliasFor(key),where=path+' '+key;
    assert.deepEqual(workloadKeys(wrap({[alias]:1})),wrap({[key]:1}),where);
    if(alias!==key)assert.throws(()=>workloadKeys(wrap({[key]:1,[alias]:1})),/not both/,where);
    seen.add(key);
  }
  // The matrix area lists the same names: each is a field checked above or a section on the way to one.
  for(const {path} of all)for(const part of path.split('/'))seen.add(part);
  assert.deepEqual((await areas()).workloadKeys.filter(name=>!seen.has(name)),[]);
  assert.ok(seen.size>150,'the grammar walk found '+seen.size+' fields');
});
