import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
const sdkDir = resolve('packages/sdk');

// feature: pluginContributions/mcpTools
test('packaged conformance checks config, capability, lifecycle, observer and lock evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-conformance-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:sdkDir,stdio:'pipe'});
  const tarball = join(dir,'maxoperf-miniperf-sdk-0.1.0.tgz');
  const listing = execFileSync('tar',['-tzf',tarball],{encoding:'utf8'});
  assert.match(listing, /package\/LICENSE/);
  const pluginDir = join(dir,'plugin'); await mkdir(pluginDir);
  await writeFile(join(pluginDir,'package.json'), JSON.stringify({name:'conformance-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pluginDir,'index.js'), `export default { manifest:{id:'conformance',packageVersion:'1.0.0',sdkVersion:'>=0.0.9 <0.2.0',configSchema:{type:'object',properties:{target:{type:'string'}},required:['target']},hooks:['check'],sampleKinds:['request'],controls:[],capabilities:['network']}, contributions:{executors:{main:{create(){let count=0; return { async check(ctx){await ctx.emit({kind:'request',timestamp:Date.now()}); return ++count === 3}, shutdown(){}, postProcess(){} }}}},reporters:{out:{async onSample() {}}},panels:{main:{render(){return 'ok'}}}}};`);
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:pluginDir,stdio:'pipe'});
  const oldSdk=join(dir,'old-sdk'); await cp(sdkDir, oldSdk, {recursive:true});
  const oldPackage=JSON.parse(await readFile(join(oldSdk,'package.json'),'utf8')); oldPackage.version='0.0.9';
  await writeFile(join(oldSdk,'package.json'),JSON.stringify(oldPackage));
  const oldIndex=await readFile(join(oldSdk,'dist/index.js'),'utf8'); await writeFile(join(oldSdk,'dist/index.js'),oldIndex.replace('0.1.0','0.0.9'));
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:oldSdk,stdio:'pipe'});
  const project=join(dir,'project'); await mkdir(project);
  await writeFile(join(project,'package.json'), JSON.stringify({name:'consumer',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,'maxoperf-miniperf-sdk-0.0.9.tgz'),join(dir,'conformance-plugin-1.0.0.tgz')],{cwd:project,stdio:'pipe'});
  const entry=join(project,'node_modules/conformance-plugin/index.js');
  const cli=join(project,'node_modules/@maxoperf/miniperf-sdk/bin/miniperf-sdk.mjs');
  const good=join(dir,'good.json'); const bad=join(dir,'bad.json'); const prior=join(dir,'prior-lock.json');
  await writeFile(good, JSON.stringify({target:'https://example.test'})); await writeFile(bad,'{}');
  execFileSync('node',[cli,'check',entry,'--valid',good,'--invalid',bad,'--capabilities','network'],{cwd:project,stdio:'pipe'});
  await writeFile(prior,await readFile(join(project,'package-lock.json'),'utf8'));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',tarball],{cwd:project,stdio:'pipe'});
  const args=[cli,'check',entry,'--valid',good,'--invalid',bad,'--capabilities','network','--previous-lock',prior];
  const output=execFileSync('node',args,{cwd:project,encoding:'utf8'});
  assert.match(output,/checks: 3/); assert.match(output,/0\.0\.9.*0\.1\.0/); assert.match(output,/conformance passed/i);
  const mismatch=spawnSync('node',[cli,'check',entry,'--valid',good,'--invalid',bad],{cwd:project,encoding:'utf8'});
  assert.notEqual(mismatch.status,0); assert.match(mismatch.stderr,/network/);
  const invalid=spawnSync('node',[cli,'check',entry,'--valid',bad,'--invalid',bad,'--capabilities','network'],{cwd:project,encoding:'utf8'});
  assert.notEqual(invalid.status,0); assert.match(invalid.stderr,/valid config/i);
  await writeFile(entry, `import {appendFileSync} from 'node:fs';
    const trace = name => appendFileSync('trace.txt', name + '\\n');
    export default { manifest:{id:'conformance',packageVersion:'1.0.0',sdkVersion:'>=0.0.9 <0.2.0',configSchema:{type:'object'},hooks:['check'],sampleKinds:['request'],controls:[],capabilities:[]},
    contributions:{executors:{main:{create(c) { const call = phase => { trace(phase); if(c.phase===phase) throw new Error('injected '+phase); }; call('create'); return {
      prepare(){call('prepare')}, startup(){call('startup')}, async check(ctx){call('check'); if(c.phase==='overflow') await Promise.all(Array.from({length:9}, () => ctx.emit({kind:'request',timestamp:1}))); else await ctx.emit({kind:'request',timestamp:1}); return true},
      shutdown(){call('shutdown')}, postProcess(){call('postProcess')} }; }}},
      reporters:{out:{onSample(){if(process.env.FAIL_PHASE==='observer') throw Error('observer failed')},flush(){if(process.env.FAIL_PHASE==='flush') throw Error('flush failed')}}}, panels:{main:{render(){if(process.env.FAIL_PHASE==='panel') throw Error('panel failed'); return 'ok'}}}}};`);
  for (const phase of ['create','prepare','startup','check','shutdown','postProcess','overflow']) {
    await writeFile(good,JSON.stringify({phase}));
    await unlink(join(project,'trace.txt')).catch(() => {});
    const result=spawnSync('node',[cli,'check',entry,'--valid',good],{cwd:project,encoding:'utf8'});
    assert.notEqual(result.status,0,phase); assert.match(result.stderr, phase==='overflow' ? /queue exceeded/ : new RegExp(phase));
    const trace=await readFile(join(project,'trace.txt'),'utf8');
    if (phase !== 'create') assert.match(trace,/shutdown\npostProcess\n/);
  }
  await writeFile(good,'{}');
  for (const phase of ['observer','flush','panel']) {
    const result=spawnSync('node',[cli,'check',entry,'--valid',good],{cwd:project,encoding:'utf8',env:{...process.env, FAIL_PHASE:phase}});
    assert.notEqual(result.status,0); assert.match(result.stderr,new RegExp(phase+' failed'));
  }
  await writeFile(entry, `export default {manifest:{id:'read-tools',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:['mcp:read']},contributions:{mcpTools:{inspect:{schemaVersion:'1.0.0',source:'diagnostics',description:'Read the validation status',inputSchema:{type:'object',properties:{},additionalProperties:false},evaluate(options,{data}){return {valid:data.valid}}}}}};`);
  const checked=execFileSync('node',[cli,'check',entry,'--capabilities','mcp:read'],{cwd:project,encoding:'utf8'});
  assert.match(checked,/MCP read tool: read-tools:inspect/);

});
