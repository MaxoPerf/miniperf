import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';

// The CI step "Compare bundled plugins with the pinned public source" must fail on any drift.
const script=resolve('scripts/runtime-plugins.mjs');
const plugins=['k6','jmeter','locust','gatling'].flatMap(engine=>[['ai-runtime','runtime'],['correlation','correlation']]
  .map(([dir,kind])=>({source:engine+'/'+dir+'/plugin.ts',copy:'src/executors/load/'+engine+'-'+kind+'-plugin.ts'})));

test('the plugin gate fails when one byte of any bundled plugin differs',t=>{
  const root=mkdtempSync(join(tmpdir(),'plugin-gate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const source=join(root,'source'),bundle=join(root,'bundle');
  for(const plugin of plugins){
    for(const [base,path] of [[source,plugin.source],[bundle,plugin.copy]]){
      mkdirSync(join(base,path,'..'),{recursive:true});
      copyFileSync(plugin.copy,join(base,path));
    }
  }
  const git=(...args)=>execFileSync('git',['-C',source,'-c','user.name=t','-c','user.email=t@example.invalid',
    '-c','commit.gpgsign=false',...args]).toString().trim();
  git('init','-q');git('add','.');git('commit','-qm','plugins');
  const pin=join(bundle,'scripts/runtime-plugins.rev');
  mkdirSync(join(pin,'..'),{recursive:true});
  writeFileSync(pin,git('rev-parse','HEAD')+'\n');
  const gate=()=>spawnSync(process.execPath,[script,source],{cwd:bundle,encoding:'utf8'});

  assert.equal(gate().status,0,gate().stderr);
  for(const plugin of plugins){
    const path=join(bundle,plugin.copy),original=readFileSync(path),changed=Buffer.from(original);
    changed[changed.length-1]^=1;
    writeFileSync(path,changed);
    const result=gate();
    assert.notEqual(result.status,0,plugin.copy);
    assert.match(result.stderr,/Plugin drift/,plugin.copy);
    writeFileSync(path,original);
  }
  writeFileSync(pin,'0'.repeat(40)+'\n');
  assert.match(gate().stderr,/pinned load-testing-plugins revision/);
});
