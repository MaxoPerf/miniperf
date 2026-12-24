// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {controlNode} from '../dist/journey/control.js';

test('control source fields preserve effective mode and ordered guidance',()=>{
  const row={if:{ai:'Is it ready?',mode:'compiled',modeSource:'flow',directives:['first','second']},then:[]};
  assert.deepEqual(controlNode(row,'steps[0]'),{kind:'if',path:'steps[0]',id:'steps[0]',question:'Is it ready?',mode:'compiled',modeSource:'flow',guidance:['first','second']});
  assert.equal(controlNode({if:{ai:'Ready?'},then:[]},'x').mode,undefined);
  assert.equal(controlNode({if:{ai:'Ready?',mode:'runtime'},mode:'auto',then:[]},'x').mode,'runtime');
  for(const mode of ['auto','compiled','compile-on-run','runtime']) assert.equal(controlNode({if:{ai:'Ready?'},mode,then:[]},'x').mode,mode);
  assert.throws(()=>controlNode({if:{ai:'Ready?',mode:'invalid'},then:[]},'x'),/invalid control mode/);
  assert.throws(()=>controlNode({if:{ai:'Ready?',directives:[42]},then:[]},'x'),/invalid control directives/);
});
