// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';

// Replays the 23 configuration/override fixtures whose stock-reference output was recorded at the pinned reference
// commit (reference-evidence/cli-process/config-overrides-88390a1.json) through the built candidate CLI, and compares
// exit, snapshot presence and the audit-fixture/include projections of the effective and merged snapshots.
const cli=resolve('dist/cli.js');
const corpus=JSON.parse(await readFile(new URL('./fixtures/config-overrides-reference.json',import.meta.url),'utf8'));

async function observe(c){
  const root=await mkdtemp(join(tmpdir(),'miniperf-ovr-'));
  try{
    const work=join(root,'work'),home=join(root,'home');
    await mkdir(work);await mkdir(home);
    for(const [path,data] of Object.entries(c.files)){
      const dest=join(work,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,JSON.stringify(data));
    }
    const env={PATH:process.env.PATH,HOME:home,LANG:'C.UTF-8',TERM:'dumb'};
    const r=await promisify(execFile)(process.execPath,[cli,...c.argv],{cwd:work,env,timeout:60_000}).then(
      x=>({code:0,...x}),e=>({code:e.code,stdout:e.stdout??'',stderr:e.stderr??''}));
    const record={exit:r.code};
    for(const phase of ['effective','merged']){
      record[phase]=null;
      const text=await readFile(join(work,'output',phase+'.json'),'utf8').catch(()=>null);
      if(text!==null){
        const config=JSON.parse(text);
        record[phase]={fixture:config.settings['audit-fixture']};
        if(config['included-configs'])record[phase].includes=config['included-configs'];
      }
    }
    return {record,log:r.stdout+r.stderr};
  }finally{await rm(root,{recursive:true,force:true});}
}

test('the recorded corpus has the 23 pinned cases',()=>{
  assert.equal(corpus.cases.length,23);
  assert.equal(corpus.referenceCommit,'88390a128a244bb1aa901dd0ce0823a08f0ce010');
});

for(const c of corpus.cases){
  test(`override corpus ${c.case} matches the recorded reference projection`,async()=>{
    const {record,log}=await observe(c);
    assert.deepEqual(record,c.reference,log);
    if(c.reference.exit!==0){
      assert.ok(c.candidateDiagnostic,'a failing case must name its diagnostic fragment');
      assert.ok(log.includes(c.candidateDiagnostic),`missing "${c.candidateDiagnostic}" in: ${log}`);
    }
  });
}
