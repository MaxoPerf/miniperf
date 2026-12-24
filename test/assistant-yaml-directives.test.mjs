// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { compileConfig } from '../dist/config.js';

const exec = promisify(execFile), cli = resolve('dist/cli.js');
test('directives keep the same scalar types through compilation, assistant approval and a local execution', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'assistant-directives-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const env = {...process.env, HOME:cwd, USERPROFILE:cwd, TMPDIR:cwd};
  const command = async (args,expected=0) => {
    let code=0, stdout='',stderr='';
    try { ({stdout,stderr} = await exec(process.execPath,[cli,...args],{cwd,env,timeout:40000})); }
    catch (error) { ({code,stdout,stderr}=error); }
    assert.equal(code,expected,stdout+stderr);return stdout;
  };
  const make = (header,scalar) => header + 'settings:\n  artifacts-dir: artifacts\n  captureErrorBodies: '+scalar+
    '\n  fixture-scalars: [true, false, yes, no, y, n, "true", !!str false, 012, 1.2e+2]\n'+
    'execution:\n  - executor: external-results-loader\n    scenario-id: reviewed\n    data-file: input.jtl\n';
  await writeFile(join(cwd,'input.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,7,checkout,200,true\n');
  const file='run.yml', write = text => writeFile(join(cwd,file),text);
  for (const header of ['', '%YAML 1.1\n---\n', '%YAML 1.2\n---\n']) {
    const initial=make(header,'false'), content=make(header,'true');
    await write(initial);
    const raw=(await compileConfig([file],{cwd})).config;
    assert.equal(raw.settings.captureErrorBodies,false);
    assert.deepEqual(raw.settings['fixture-scalars'],[true,false,true,false,'y','n','true','false',10,120]);
    const edit=['assistant','author','--file',file,'--content',content];
    const preview=JSON.parse(await command(edit)).preview;
    assert.equal(preview.valid,true);assert.equal(preview.plan.executions[0].settings['scenario-id'],'reviewed');
    assert.equal(await readFile(join(cwd,file),'utf8'),initial);
    assert.equal(JSON.parse(await command([...edit,'--apply','--confirm','--base-digest',preview.baseDigest])).applied.applied,true);
    assert.equal((await compileConfig([file],{cwd})).config.settings.captureErrorBodies,true);
    await command(['-n',file]);
    await rm(join(cwd,'artifacts'),{recursive:true});
    if (!header.includes('1.2')) continue;
    for (const scalar of ['"true"', '!!str false']) {
      const wrong=make(header,scalar);const denied=JSON.parse(await command(['assistant','author','--file',file,'--content',wrong],1));
      assert.equal(denied.preview.valid,false);assert.equal(denied.preview.previewId,undefined);
      assert.equal(await readFile(join(cwd,file),'utf8'),content);
      await write(wrong);
      assert.equal(typeof (await compileConfig([file],{cwd})).config.settings.captureErrorBodies,'string');
      assert.match(await command(['-n',file],1),/captureErrorBodies must be a YAML boolean/);
      await write(content);
    }
    const typo=content.replace('scenario-id:', 'scenaro-id:');
    assert.equal(JSON.parse(await command(['assistant','author','--file',file,'--content',typo],1)).preview.valid,false);
  }
});
