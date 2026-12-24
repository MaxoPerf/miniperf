// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const guides=['docs/result-diagnosis.md','docs/isolation-and-timing.md','docs/internals.md'];

test('guide links and referenced examples exist',()=>{
  for(const guide of guides){
    const text=readFileSync(join(root,guide),'utf8');
    for(const [,url] of text.matchAll(/\]\(([^ )#]+)/g)){
      if(/^[a-z]+:/i.test(url))continue;
      assert.ok(existsSync(join(root,guide,'..',url)),guide+' links to missing '+url);
    }
    for(const [,path] of text.matchAll(/`((?:examples|scripts)\/[^`\s]+)`/g))
      assert.ok(existsSync(join(root,path)),guide+' names missing '+path);
  }
});

test('the LDJSON replay in the diagnosis guide yields a skipped, failed and broken case',()=>{
  const work=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ldjson-'));
  try{
    cpSync(join(root,'examples/performance/functional-replay'),work,{recursive:true});
    const run=spawnSync(process.execPath,[join(root,'dist/cli.js'),'-n','replay.yml'],{cwd:work,encoding:'utf8',timeout:100000});
    assert.equal(run.status,0,run.stderr);
    const xml=readFileSync(join(work,'checkout.xml'),'utf8');
    for(const tag of ['skipped','failure','error'])assert.match(xml,new RegExp('<'+tag+'[ />]'),tag);
    assert.equal((xml.match(/<testcase /g)||[]).length,4,'four cases');
  }finally{rmSync(work,{recursive:true,force:true});}
});

test('the capture switch the guide teaches is a documented setting',()=>{
  const results=readFileSync(join(root,'docs/results.md'),'utf8');
  const guide=readFileSync(join(root,'docs/result-diagnosis.md'),'utf8');
  assert.match(guide,/settings\.capture-error-bodies=false/);
  assert.match(results,/settings\.capture-error-bodies=false/);
  assert.match(guide,/evidence_retained: false/);
});
