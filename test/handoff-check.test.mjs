// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkHandoff} from '../scripts/ci/handoff-check.mjs';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('the release handoff check passes for the built CLI and fails for one that cannot review a saved test',{skip:process.platform==='win32'},async t=>{
  const bin=mkdtempSync(join(tmpdir(),'miniperf-bin-'));t.after(()=>rmSync(bin,{recursive:true,force:true}));
  const shim=body=>{writeFileSync(join(bin,'miniperf'),body);chmodSync(join(bin,'miniperf'),0o755);};
  const env={...process.env,PATH:bin+delimiter+process.env.PATH};
  shim(`#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`);
  await checkHandoff(env);
  shim('#!/bin/sh\necho nothing reviewed\nexit 1\n');
  await assert.rejects(checkHandoff(env),/saved location plan/);
  shim('#!/bin/sh\necho fixture-region\nexit 0\n');
  await assert.rejects(checkHandoff(env));
});
