// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import zlib from 'node:zlib';
import {capture,fixture} from '../scripts/http-golden.mjs';

const {cases}=JSON.parse(await readFile(fixture,'utf8'));

// The certificate comes from the openssl program, as in the coordinator TLS tests.
test('the HTTP executor matches the golden record',{skip:process.platform!=='linux',timeout:120000},async t=>{
  const actual=await capture(resolve('dist'));
  assert.deepEqual(Object.keys(actual),Object.keys(cases),'the case list and the record differ');
  for(const [name,expected] of Object.entries(cases))
    // fetch cannot decode zstd where node:zlib has none.
    await t.test(name,{skip:name==='encoding: zstd'&&!zlib.createZstdDecompress},()=>assert.deepStrictEqual(actual[name],expected));
});

test('the comparison notices a changed header, a lost sample and another error name',()=>{
  const recorded=cases['failure: reset before response, POST'];
  for(const change of [
    copy=>{copy.requests[0][copy.requests[0].indexOf('accept: */*')]='accept: text/plain';},
    copy=>{copy.samples.pop();},
    copy=>{copy.responses[0].error.name='Error';},
  ]){
    const copy=structuredClone(recorded);
    change(copy);
    assert.throws(()=>assert.deepStrictEqual(copy,recorded),assert.AssertionError);
  }
});

// Stand-in builds reach the failures that a real engine does not produce on demand.
async function fakeBuild(t,engine){
  const root=await mkdtemp(join(tmpdir(),'bench-build-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'dist','journey'),{recursive:true});
  await writeFile(join(root,'package.json'),'{"type":"module"}');
  await writeFile(join(root,'dist','journey','project.js'),'export const parseProject=text=>JSON.parse(text);');
  await writeFile(join(root,'dist','journey','engine.js'),engine);
  return root;
}
const benchmark=(...args)=>promisify(execFile)(process.execPath,['scripts/benchmark-http-engine.mjs',...args],{timeout:30000});

test('the benchmark exits 1 for a missing build, a failed request or a count mismatch',{timeout:60000},async t=>{
  const failing=await fakeBuild(t,`export async function executeProject(plan,options){
    options.onExecutionStart();
    await (await fetch(plan.scenarios.load.steps[0].request.url)).text();
    options.sample({sampleKind:'request',outcome:'failed_error_code'});
  }`);
  const silent=await fakeBuild(t,`export async function executeProject(plan,options){
    options.onExecutionStart();
    options.sample({sampleKind:'request',outcome:'passed'});
  }`);
  for(const [build,message] of [[join(tmpdir(),'no-build-here'),/is not built/],[failing,/1 request\(s\) failed/],
    [silent,/server saw 0 requests but the samples count 1/]])
    await assert.rejects(benchmark('--base',build,'--head',build,'--workload','get','--rounds','1'),
      error=>error.code===1&&message.test(error.stderr));
});
