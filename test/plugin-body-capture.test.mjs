// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSession } from '../dist/session.js';
import { compilePlan } from '../dist/plan.js';
import { ERROR_BODY_CAPTURE_CAPABILITY } from '../packages/sdk/dist/index.js';

async function diagnostics(t, optionalCapabilities, captureErrorBodies) {
  const projectDir = await mkdtemp(join(tmpdir(), 'miniperf-capture-'));
  t.after(() => rm(projectDir, {recursive:true, force:true}));
  const dir = join(projectDir, 'node_modules', 'capture-probe');
  await mkdir(dir, {recursive:true});
  await writeFile(join(projectDir, 'package.json'), '{"name":"p","version":"1.0.0","private":true}');
  await writeFile(join(dir, 'package.json'), '{"name":"capture-probe","version":"1.0.0","type":"module","main":"index.js"}');
  await writeFile(join(dir, 'index.js'), `export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
    hooks:[],sampleKinds:['case'],controls:[],capabilities:[],optionalCapabilities:${JSON.stringify(optionalCapabilities)}},
    contributions:{executors:{run:{create:()=>({async check(ctx){await ctx.emit({kind:'case',timestamp:Date.now(),label:'a'});return true}})}}}};`);
  const seen = [];
  const config = {settings:{plugins:['capture-probe'],pluginTrust:{allowUnsigned:true}},execution:[{executor:'probe:run',scenario:'s'}],scenarios:{s:{}}};
  await runSession(compilePlan(config), config, {projectDir, captureErrorBodies, onSample:event => { seen.push(event) }});
  return seen.filter(e => e.kind === 'diagnostic' && /body capture is unavailable/.test(e.message)).length;
}

test('a plugin executor without the body-capture capability reports capture as unavailable', async t => {
  assert.equal(await diagnostics(t, [], true), 1);
  assert.equal(await diagnostics(t, [ERROR_BODY_CAPTURE_CAPABILITY], true), 0);
  assert.equal(await diagnostics(t, [], false), 0);
});
