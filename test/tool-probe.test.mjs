// tier: integration
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { probeToolVersion } from '../dist/tools.js';

test('version verification distinguishes bounded timeout, failure and oversized output', async ()=>{
  const probe=(source,timeout)=>probeToolVersion('jmeter',process.execPath,['-e',source],process.env,undefined,timeout);
  await assert.rejects(probe('setInterval(()=>{},1000)',150), /timed out after 150 ms/);
  await assert.rejects(probe("process.stderr.write('fixture-private');process.exitCode=19",5000),
    error=>error.message.includes('exit 19') && !error.message.includes('fixture-private'));
  await assert.rejects(probe("process.stdout.write('0'.repeat(70000))",5000),/exceeded 64 KiB/);
});

test('aborting a live version probe stops its POSIX launcher and JVM child before a delayed write', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'probe-abort-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const childCode=`const fs=require('node:fs');fs.writeFileSync('ready','started');
    setTimeout(()=>fs.writeFileSync('late','alive'),450);setInterval(()=>{},1000)`;
  // Windows managed JMeter invokes Java directly. POSIX distributions may invoke a shell launcher.
  const source=process.platform==='win32' ? childCode :
    "require('node:child_process').spawn(process.execPath,['-e',"+JSON.stringify(childCode)+"],{stdio:'inherit'})";
  const ctl=new AbortController();
  const running=probeToolVersion('jmeter',process.execPath,['-e','process.chdir('+JSON.stringify(dir)+');'+source],process.env,ctl.signal);
  const closed=assert.rejects(running,/aborted/);
  try {
    for(let i=0;i<200 && !(await readFile(join(dir,'ready')).catch(()=>null));i++) await delay(20);
    assert.equal(await readFile(join(dir,'ready'),'utf8'),'started');
  } finally {ctl.abort();await closed;}
  await delay(500);
  await assert.rejects(readFile(join(dir,'late')),{code:'ENOENT'});
});
