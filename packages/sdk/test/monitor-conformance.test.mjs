// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// feature: commands/sdk
test('monitor checks enforce the selected grant, schema, version and bounded lifecycle', { timeout: 60000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'monitor-sdk-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const save = (path, text) => writeFile(join(cwd, path), text);
  const trace = () => readFile(join(cwd, 'trace'), 'utf8');
  await save('package.json', JSON.stringify({ name: 'probe', version: '1.0.0', type: 'module' }));
  await save('package-lock.json', JSON.stringify({ packages: {
    '': { name: 'probe', version: '1.0.0' },
    'node_modules/@maxoperf/miniperf-sdk': { version: '0.1.0' },
  } }));
  await save('invalid.json', '{}');
  await save('valid.json', '{"scope":"local"}');
  await save('index.js', `
    import { appendFileSync } from 'node:fs';
    const trace = text => appendFileSync('trace', text + ' ');
    const mode = process.env.MODE;
    const plugin = {
      manifest: {id:'probe',packageVersion:'1.0.0',sdkVersion:mode==='version'?'^99.0.0':'^0.1.0',
        hooks:[],sampleKinds:[],controls:[],capabilities:[],
        configSchema:{type:'object',properties:{scope:{const:'local'}},required:['scope']}},
      contributions:{monitorSources:{
        other:{create(){trace('wrong');throw Error('private-error');}},
        read:{create(config,{timeoutMs}){
          trace(config.scope + '-' + timeoutMs);
          if(mode==='factory')throw Error('private-error');
          const poll=async signal=>{
            trace(signal.aborted?'cancel':'poll');
            if(mode==='ignore')return 0;
            signal.throwIfAborted();
            if(mode==='timeout')await new Promise(resolve=>signal.addEventListener('abort',()=>{trace('aborted');resolve();}));
            if(mode==='poll')throw Error('private-error');
            const now=Date.now()/1000;
            const bad={invalid:NaN,stale:{value:1,quality:'stale'},future:{value:1,ts:now+3600},old:{value:1,ts:now-3600},
              unit:{value:1,unit:'furlongs'},labels:{value:1,labels:{'bad key':'x'}},dup:[{value:1},{value:2}]}[mode];
            return bad??0;
          };
          poll.close=async()=>{trace('close');if(mode==='close')throw Error('private-error');};
          return poll;
        }}
      }}
    };
    if(mode==='manifest')delete plugin.manifest.hooks;
    if(mode==='bad-id')plugin.contributions.monitorSources['bad id']={create(){}};
    if(mode==='mixed')plugin.contributions.tools={other:{run(){}}};
    if(mode==='array')plugin.contributions.monitorSources=[plugin.contributions.monitorSources.read];
    export default plugin;
  `);
  const run = (mode, code, ...args) => {
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), 'sdk', 'check', 'index.js', ...args], {
      cwd, env: { HOME: cwd, TMPDIR: cwd, MODE: mode }, encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.doesNotMatch(output, /private-error/);
    assert.equal(result.status, code, output);
    return output;
  };
  const valid = ['--valid', 'valid.json', '-invalid', 'invalid.json'];
  const grant = ['--allow-monitor', 'probe:read'];
  assert.match(run('', 1, ...valid), /--allow-monitor/);
  assert.match(run('', 1, ...valid, '-allow-monitor', 'probe:unknown'), /monitor/i);
  assert.match(run('version', 1, ...valid, ...grant), /Incompatible SDK/);
  assert.match(run('', 1, ...grant, '-valid', 'invalid.json'), /Valid config rejected/);
  assert.match(run('', 1, ...valid, ...grant, '-allow-monitor', 'probe:other'), /Invalid option/);
  assert.match(run('bad-id', 1, ...valid, ...grant), /Invalid monitor/);
  assert.match(run('manifest', 1, ...valid, ...grant), /manifest/);
  assert.match(run('array', 1, ...valid, '--allow-monitor', 'probe:0'), /Invalid monitor/);
  assert.match(run('mixed', 0, ...valid), /Monitor sources skipped/);
  await assert.rejects(trace(), { code: 'ENOENT' });
  for (const [mode, pattern, expected] of [
    ['', /Conformance passed/, 'poll cancel close'],
    ['factory', /create/, ''],
    ['poll', /poll/, 'poll close'],
    ['invalid', /finite/, 'poll close'],
    ...['stale', 'future', 'old', 'unit', 'labels', 'dup'].map(mode => [mode, /valid observations/, 'poll close']),
    ['ignore', /cancel/i, 'poll cancel close'],
    ['timeout', /timed out/, 'poll aborted close'],
    ['close', /close/, 'poll cancel close'],
  ]) {
    await save('trace', '');
    assert.match(run(mode, mode ? 1 : 0, ...valid, ...grant), pattern);
    assert.equal((await trace()).trim(), ('local-2000 ' + expected).trim(), mode);
  }
});

test('monitor scaffold rejects duplicate and unknown flags before creating files', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'monitor-flags-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  for (const flags of [['-monitor', '--monitor'], ['--monitor', '--invalid']]) {
    const result = spawnSync(process.execPath, [resolve('dist/cli.js'), 'sdk', 'scaffold', 'reader', ...flags], { cwd, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--monitor/);
    await assert.rejects(readFile(join(cwd, 'reader/package.json')), { code: 'ENOENT' });
  }
});
