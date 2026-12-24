// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { bodyFixture, expectedBodies, referenceBodies } from './fixtures/gatling-body.mjs';

const cli = resolve('dist/cli.js');
const run = promisify(execFile);
const bundle = process.env.MINIPERF_GATLING_PROJECT;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'gatling-file-body-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const sample = await bodyFixture(root);
  t.after(sample.close);
  const primary = join(sample.configDir,'test.yml'), secondary = join(sample.extraDir,'inputs.yml');
  await writeFile(secondary,'{}\n');
  const artifacts = join(root,'artifacts');
  return {...sample, artifacts, async execute(scenarios, readBodyFiles) {
    await writeFile(primary,stringify({settings:{'artifacts-dir':artifacts},
      modules:{gatling:{path:bundle ? join(bundle,'mvnw') : 'missing-gatling',
        ...(readBodyFiles !== undefined && {'miniperf-read-body-files':readBodyFiles})}},
      execution:[{scenario:'journey',executor:'gatling',iterations:1}], scenarios,
      reporting:[{module:'passfail',criteria:['fail>0%, continue as failed']}]}));
    try {
      await run(process.execPath,[cli,'-n',primary,secondary],{cwd:root,timeout:100_000});
      return {code:0};
    } catch (error) {
      let output = error.stdout+error.stderr;
      for (const dir of await readdir(artifacts)) if(dir.startsWith('gatling-')) {
        output += await readFile(join(artifacts,dir,'stdout.log'),'utf8').catch(()=> '');
      }
      return {code:error.code,output};
    }
  }};
}

test('generated Gatling keeps file-only requests empty by default and preserves inline bodies', {
  skip:bundle ? false : 'requires the offline Gatling Maven bundle', timeout:120_000,
}, async t=>{
  const sample = await fixture(t);
  sample.scenarios.submit.requests.push(
    {url:'/missing',method:'POST','body-file':'not-found.txt'},
    {url:'/http404',method:'POST','body-file':sample.base+'/not-found'},
    {url:'/inline-false',method:'POST','body-file':'not-found.txt',body:false},
    {url:'/inline-array',method:'POST','body-file':'not-found.txt',body:[]},
  );
  const result = await sample.execute(sample.scenarios);
  assert.equal(result.code,0,result.output);
  assert.deepEqual(sample.seen,[...referenceBodies,['POST','/missing',''],['POST','/http404',''],
    ['POST','/inline-false','false'],['POST','/inline-array','[]']]);
});

// feature: workloadKeys/miniperf-read-body-files
test('generated Gatling explicitly resolves local and HTTP body files, normalizes newlines and correlates captured text', {
  skip:bundle ? false : 'requires the offline Gatling Maven bundle', timeout:120_000,
}, async t=>{
  const sample = await fixture(t);
  const result = await sample.execute(sample.scenarios,true);
  assert.equal(result.code,0,result.output);
  assert.deepEqual(sample.seen,expectedBodies);
  const rows = (await readFile(join(sample.artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const combined = rows.filter(row=>row.sample_kind==='transaction' && row.label==='COMBINED' && row.outcome==='all');
  assert.equal(combined.reduce((n,row)=>n+row.count,0),7);
  assert.equal(combined.reduce((n,row)=>n+row.fail,0),0);
});

test('generated Gatling stops before load on unreadable, malformed and unavailable body files', async t=>{
  const sample = await fixture(t);
  for (const [file,diagnostic] of [['absent.txt',/Gatling body-file not found/],['bad.txt',/valid UTF-8/],
    [sample.extraDir,/regular file/],[sample.base+'/not-found',/body-file download returned HTTP 404/]]) {
    const result = await sample.execute({journey:{'default-address':sample.base,requests:[
      '/never',{url:'/never-either',method:'POST','body-file':file}]}},true);
    assert.notEqual(result.code,0);
    assert.match(result.output,diagnostic);
  }
  const invalid = await sample.execute(sample.scenarios,'true');
  assert.match(invalid.output,/miniperf-read-body-files must be a boolean/);
  assert.deepEqual(sample.seen,[['GET','/not-found','']]);
});
