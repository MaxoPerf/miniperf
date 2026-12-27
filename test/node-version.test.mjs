// tier: integration
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {nodeWarning} from '../dist/node-version.js';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');

test('a Node that loses time limits gets a warning and every supported one gets none',()=>{
  for(const version of ['20.18.0','22.12.0','22.15.1','23.0.0','23.11.1'])assert.match(nodeWarning(version),/needs Node\.js 22\.16 or later.*This is /,version);
  for(const version of ['22.16.0','22.23.1','24.0.0','26.1.0'])assert.equal(nodeWarning(version),undefined,version);
});

test('CI runs the lowest Node that package.json supports',()=>{
  const lowest=/^\^(\d+\.\d+) \|\| >=24$/.exec(JSON.parse(read('package.json')).engines.node)[1]+'.0';
  const pins=JSON.parse(read('scripts/ci/test-plan.json')).groups.map(group=>group.node).filter(Boolean);
  assert.equal(pins.sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))[0],lowest);
});

test('a time limit inside nested signals fires while garbage collection runs',()=>{
  // The function lets the signals between go out of reach, as they do in a run.
  const program=`
    import {once} from 'node:events';
    const user=new AbortController();
    async function fires(){
      const lifetime=AbortSignal.any([user.signal,new AbortController().signal]);
      const active=AbortSignal.any([lifetime,new AbortController().signal]);
      const hook=AbortSignal.any([active,AbortSignal.timeout(100)]);
      const collect=setInterval(()=>globalThis.gc(),15);
      await Promise.race([once(hook,'abort'),new Promise(done=>setTimeout(done,1200))]);
      clearInterval(collect);
      return hook.aborted;
    }
    // Node 23 loses the limit only after a few rounds.
    let lost=0;
    for(let round=0;round<20;round++)if(!await fires()){lost++;break;}
    process.stdout.write('lost '+lost);`;
  assert.equal(execFileSync(process.execPath,['--expose-gc','--input-type=module','-e',program],{encoding:'utf8'}),'lost 0');
});
