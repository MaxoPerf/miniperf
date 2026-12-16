import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Every key the native API plan accepts needs a recorded browser-parity decision.
const accepted=source=>{
  const found={};
  // Dataset keys are file handling, not a step capability.
  for(const [,object,list] of source.matchAll(/only\((\w+),\[([^\]]*)\]/g)){
    if(object==='spec'&&list.startsWith("'rows'"))continue;
    for(const [,key] of list.matchAll(/'([^']+)'/g))(found[object]??=new Set()).add(key);
  }
  return Object.fromEntries(Object.entries(found).map(([object,keys])=>[object,[...keys].sort()]));
};
const {comment:_,...decisions}=JSON.parse(readFileSync('docs/api-browser-parity.json','utf8'));
const source=readFileSync('src/journey/api-native-plan.ts','utf8');
const decided=()=>Object.fromEntries(Object.entries(decisions).map(([object,keys])=>[object,Object.keys(keys).sort()]));

test('every accepted native API key has a browser-parity decision, and no decision is stale',()=>{
  assert.deepEqual(decided(),accepted(source));
  for(const keys of Object.values(decisions))
    for(const [key,decision] of Object.entries(keys))assert.match(decision,/^(shared|different|api-only)$/,key);
});

test('a new capability without a decision fails the gate',()=>{
  const added=source.replace("'retry','upload','cleanup'","'retry','upload','cleanup','auth'");
  assert.notEqual(added,source);
  assert.notDeepEqual(accepted(added),decided());
});
