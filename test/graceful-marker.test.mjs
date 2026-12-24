// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {withGracefulMarkers,nativeChildEnvironment,beginGracefulShutdown,endGracefulShutdown} from '../dist/graceful-marker.js';

test('shutdown publishes only the last native launch until shutdown hooks return',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'graceful-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'GRACEFUL'),'earlier run');
  await assert.rejects(withGracefulMarkers(dir,async()=>{
    const first=nativeChildEnvironment({GRACEFUL:'ambient'}).GRACEFUL;
    const second=nativeChildEnvironment({}).GRACEFUL;
    assert.deepEqual([first,second].map(x=>basename(x)),['GRACEFUL-1','GRACEFUL-2']);
    assert.deepEqual([first,second].map(existsSync),[false,false]);
    await withGracefulMarkers(dir,async()=>{
      const third=nativeChildEnvironment({}).GRACEFUL;
      assert.equal(basename(third),'GRACEFUL-3');beginGracefulShutdown();assert.ok(existsSync(third));
      assert.deepEqual([first,second].map(existsSync),[false,false]);
    });
    beginGracefulShutdown();
    assert.deepEqual([first,second].map(existsSync),[false,true]);
    assert.equal(await readFile(second,'utf8'),'');
    endGracefulShutdown();assert.deepEqual([first,second].map(existsSync),[false,false]);
    throw Error('hook failure');
  }),/hook failure/);
  assert.deepEqual(await readdir(dir),['GRACEFUL']);assert.equal(await readFile(join(dir,'GRACEFUL'),'utf8'),'earlier run');
});

test('a lease that is already gone does not fail the run',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'graceful-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const result=await withGracefulMarkers(dir,async()=>{
    const marker=nativeChildEnvironment({}).GRACEFUL;
    await rm(join(dir,'.'+basename(marker)+'.lock'));
    return 'ok';
  });
  assert.equal(result,'ok');
});
