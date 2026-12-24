// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileSteps} from '../dist/journey/compile.js';

test('provider receives expanded nested owner paths only when opted in and cached work is reused',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'owner-context-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'project.yaml'); await writeFile(file,'{}');
  const calls=[];
  const steps=[{id:'choice',if:{ai:'Did it succeed?',mode:'compiled'},then:[{id:'pick',ai:'Choose a checkout lane'}]}];
  const options={file,scenario:'shop',signal:t.signal,api:true,includeOwner:true,
    compilePredicate:async (...args)=>{calls.push(args);return {kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}};},
    provider:async (...args)=>{calls.push(args);return [{click:{css:'#lane'}}];}};
  await compileSteps(steps,options);
  assert.deepEqual(calls.map(args=>args.at(-1)),[{scenario:'shop',path:'steps[0]'},{scenario:'shop',path:'steps[0].then[0]'}]);
  assert.deepEqual(calls.map(args=>args.length),[2,7]);
  await compileSteps(steps,options); assert.equal(calls.length,2);
});
