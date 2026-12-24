// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';

test('the release dry run builds four reproducible checksummed archives from the pinned commit and tags nothing',t=>{
  const root=mkdtempSync(join(tmpdir(),'plugin-release-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'source'),scripts=join(root,'bundle/scripts');
  mkdirSync(source,{recursive:true});mkdirSync(scripts,{recursive:true});
  writeFileSync(join(source,'LICENSE'),'Apache-2.0\n');
  for(const engine of ['k6','jmeter','locust','gatling'])for(const dir of ['ai-runtime','correlation']){
    mkdirSync(join(source,engine,dir),{recursive:true});
    writeFileSync(join(source,engine,dir,'plugin.ts'),engine+dir+'\n');
  }
  const git=(...args)=>execFileSync('git',['-C',source,'-c','user.name=t','-c','user.email=t@example.invalid',
    '-c','commit.gpgsign=false',...args]).toString().trim();
  git('init','-q');git('add','.');git('commit','-qm','plugins');
  copyFileSync(resolve('scripts/plugin-release.mjs'),join(scripts,'plugin-release.mjs'));
  writeFileSync(join(scripts,'runtime-plugins.rev'),git('rev-parse','HEAD')+'\n');
  const release=(out,version='1.0.0')=>spawnSync(process.execPath,[join(scripts,'plugin-release.mjs'),source,out,version],{encoding:'utf8'});

  const one=join(root,'one'),two=join(root,'two');
  for(const out of [one,two])assert.equal(release(out).status,0);
  assert.equal(readdirSync(one).length,5);
  execFileSync('sha256sum',['--check','--strict','SHA256SUMS'],{cwd:one});
  execFileSync('cmp',[join(one,'SHA256SUMS'),join(two,'SHA256SUMS')]);
  assert.match(execFileSync('tar',['-tzf',join(one,'k6-api-runtime-1.0.0.tar.gz')]).toString(),/k6\/correlation\/plugin\.ts/);
  assert.equal(git('tag'),'');
  assert.notEqual(release(one).status,0,'an existing release directory is never overwritten');
  assert.notEqual(release(join(root,'three'),'latest').status,0);
});
