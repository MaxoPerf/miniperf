// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {functionalExecutors} from '../dist/executors/functional.js';

async function failure(t,body){
  const dir=await mkdtemp(join(tmpdir(),'child-diagnostics-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // A test adapter command receives "test" as argv[1].
  await writeFile(join(dir,'test'),body+';process.exitCode=7');
  await writeFile(join(dir,'fixture.csproj'),'');
  const ctx={signal:AbortSignal.timeout(8000),emit:async()=>assert.fail('unexpected case'),reportFailure:()=>{}};
  const instance=await functionalExecutors.nunit.create({
    scenario:{script:'fixture.csproj'},projectDir:dir,moduleSettings:{command:process.execPath}
  },ctx);
  try{
    await instance.prepare(ctx);
    await instance.startup(ctx);
    while(!await instance.check(ctx))await delay(10,undefined,{signal:ctx.signal});
  }catch(error){
    assert.match(error.message,/nunit exited 7/);
    return error.message;
  }finally{await instance.shutdown(ctx);await instance.postProcess(ctx);}
  assert.fail('process failure was lost');
}

test('a noisy stdout cannot hide stderr and the two bounded excerpts stay separate',async t=>{
  const message=await failure(t,"process.stdout.write('first'+'x'.repeat(20000));setTimeout(()=>process.stderr.write('second'),40)");
  assert.match(message,/STDOUT:\nfirst.*truncated.*\nSTDERR:\nsecond$/s);
  assert.ok(message.length<8500);
});
test('empty diagnostic channels do not emit a heading',async t=>{
  const message=await failure(t,"process.stdout.write('   ');process.stderr.write('second')");
  assert.match(message,/STDERR:\nsecond$/);
  assert.doesNotMatch(message,/STDOUT/);
  assert.match(await failure(t,''),/native test run failed/);
});

test('one channel may use the remaining diagnostic budget and split UTF-8 bytes stay intact',async t=>{
  const message=await failure(t,"const bytes=Buffer.from('收据');process.stdout.write('a'.repeat(7000));process.stdout.write(bytes.subarray(0,1));setTimeout(()=>process.stdout.write(bytes.subarray(1)),30)");
  assert.match(message,/收据$/);
  assert.doesNotMatch(message,/truncated|STDERR/);
});
