// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {exec,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {chmod,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

test('each inspect line printed after a failed run works as printed, for a project in a subfolder',async t=>{
  const root=await mkdtemp(join(tmpdir(),'inspect printed-'));
  const server=createServer((_,res)=>res.end('{"state":"pending"}'));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  await mkdir(join(root,'my shop'));await mkdir(join(root,'bin'));
  await writeFile(join(root,'bin/miniperf'),'#!/bin/sh\nexec "'+process.execPath+'" "'+cli+'" "$@"\n');await chmod(join(root,'bin/miniperf'),0o755);
  await writeFile(join(root,'my shop/shop.yaml'),'version: 1\nscenarios:\n  s:\n    steps:\n      - label: Get order\n        request:\n'+
    '          url: http://127.0.0.1:'+server.address().port+'/\n          assert-jsonpath: [{jsonpath: $.state, expected-value: confirmed}]\n');
  const env={...process.env,PATH:join(root,'bin')+':'+process.env.PATH};
  const shell=command=>promisify(exec)(command,{cwd:root,env});
  const run=()=>promisify(execFile)(process.execPath,[cli,'run','my shop/shop.yaml'],{cwd:root,env}).then(()=>assert.fail('passed'),e=>e);
  await run();const second=await run();
  assert.equal(second.code,1,second.stderr);
  const [now,before]=(await readFile(join(root,'.miniperf/last-run'),'utf8')).split('\n');
  const next=second.stdout.match(/^Next: (miniperf inspect.*)$/m)[1];
  const compare=second.stdout.match(/^Compare with the run before: (miniperf inspect.*)$/m)[1];
  const opened=JSON.parse((await shell(next)).stdout);
  assert.equal(opened.run.failures[0].step,'Get order');
  assert.equal(JSON.stringify(opened.run),(await readFile(join(now,'run-summary.json'),'utf8')).trim());
  const table=(await shell(compare)).stdout;
  assert.match(table,/p95 Get order/);
  assert.ok(table.startsWith('before  ')&&table.includes(before.slice(root.length+1))&&table.includes(now.slice(root.length+1)),table);
});
