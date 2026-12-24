// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {parse} from 'yaml';

const workflow = parse(readFileSync('.github/workflows/cli-publish.yml','utf8'));
const {changes,prerequisite,qualify,stage,reproduce,publish} = workflow.jobs;

test('only qualified main pushes can publish the scoped archive with OIDC', () => {
  assert.deepEqual(workflow.on.push, {branches:['main']});
  assert.match(stage.if,/github.event_name == 'workflow_dispatch'/);
  assert.equal(qualify.needs,'prerequisite');
  assert.equal(prerequisite.needs,'changes');
  assert.match(prerequisite.if,/needs.changes.outputs.cli == 'true'/);
  assert.equal(reproduce.needs,'qualify');
  assert.deepEqual(publish.needs,['qualify','reproduce']);
  assert.equal(publish.if,"github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.equal(publish.concurrency.queue, 'max');
  assert.equal(publish.permissions['id-token'],'write');
  assert.ok(!publish.steps.some(step=>step.uses?.includes('checkout')));
  assert.ok(!changes.permissions?.['id-token']);
  for (const job of [qualify,reproduce]) {
    assert.ok(job.steps.some(s=>s.run?.includes('node scripts/ci/main-version.mjs')));
    assert.ok(job.steps.some(s=>s.run==='npm run pack:cli'));
    assert.equal(job.steps.find(s=>s.uses?.startsWith('actions/checkout')).with['fetch-depth'],0);
    assert.ok(!job.permissions?.['id-token']);
  }
  assert.ok(reproduce.steps.some(s=>s.run?.includes('sha256sum --check')));
  for (const field of ['repository','sha','run_id','run_attempt','version','sha256']) {
    assert.equal(publish.env['APPROVED_'+field.toUpperCase()], '${{ needs.qualify.outputs.'+field+' }}');
  }
  assert.ok(publish.steps.some(s=>s.uses?.startsWith('actions/attest-build-provenance@')));
});

test('the independent rebuild must match the digest recorded by qualification', t => {
  const check = reproduce.steps.find(s=>s.run?.includes('sha256sum --check'));
  assert.equal(check.env.SHA, '${{ needs.qualify.outputs.sha256 }}');
  assert.ok(!check.if && !check['continue-on-error'] && !reproduce['continue-on-error']);
  assert.ok(reproduce.steps.indexOf(check)>reproduce.steps.findIndex(s=>s.run==='npm run pack:cli'));
  const cwd=mkdtempSync(join(tmpdir(),'rebuild-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  mkdirSync(join(cwd,'release'));
  writeFileSync(join(cwd,'package.json'),JSON.stringify({version:'0.1.2'}));
  const SHA=createHash('sha256').update('qualified').digest('hex');
  for(const [bytes,expected] of [['qualified',0],['changed',1]]){
    writeFileSync(join(cwd,'release/maxoperf-miniperf-0.1.2.tgz'),bytes);
    const result=spawnSync('bash',['-c',check.run],{cwd,encoding:'utf8',env:{PATH:process.env.PATH,SHA}});
    assert.equal(result.status,expected,result.stderr);
  }
});

test('release versions advance once per first-parent main commit and repeat on retries',async()=>{
  const {mainVersion}=await import('../scripts/ci/main-version.mjs');
  assert.equal(mainVersion('0.1.1',1),'0.1.1');
  assert.equal(mainVersion('0.1.1',2),'0.1.2');
  assert.equal(mainVersion('0.1.1',2),'0.1.2');
  for(const delta of [-1,0,NaN,1.1]) assert.throws(()=>mainVersion('0.1.1',delta));
  assert.throws(()=>mainVersion('0.1.1-beta',2));
});

test('actual publish step checks attempts, bytes, duplicates and out-of-order completion',t=>{
  const dir=mkdtempSync(join(tmpdir(),'promotion-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const version='0.1.2';
  const file='maxoperf-miniperf-'+version+'.tgz';
  const digest=algorithm=>createHash(algorithm).update('test archive').digest(algorithm==='sha256'?'hex':'base64');
  const integrity='sha512-'+digest('sha512');
  writeFileSync(join(dir,file),'test archive');
  writeFileSync(join(dir,'SHA256SUMS'),digest('sha256')+'  '+file+'\n');
  const sha='1'.repeat(40);
  const pkg='@maxoperf/miniperf';
  const metadata=(latest,existing)=>JSON.stringify({name:pkg,'dist-tags':{latest},versions:{
    [latest]:{name:pkg,version:latest},...(existing?{[version]:{name:pkg,version,dist:{integrity:existing}}}:{})
  }});
  const registry=publish.steps.find(s=>s.id==='registry');
  const writer=publish.steps.find(s=>s.run?.includes("npm publish "));
  assert.equal(writer.env.TAG,'${{ steps.registry.outputs.tag }}');
  assert.equal(publish.steps.indexOf(writer),publish.steps.indexOf(registry)+3);
  const run=(overrides={})=>spawnSync('bash',['-c',`
    npm() { echo "$*" >> calls; if [[ "$1" == publish ]]; then return "\${FAIL:-0}"; fi; return 100; }
    curl() { printf '%s' "$METADATA"; }
    GITHUB_OUTPUT=outputs
    : > "$GITHUB_OUTPUT"
    ${registry.run}
    TAG=$(sed -n 's/^tag=//p' "$GITHUB_OUTPUT")
    ${writer.run}
  `],{cwd:dir,encoding:'utf8',env:{PATH:process.env.PATH,GITHUB_REPOSITORY:'MaxoPerf/miniperf',APPROVED_REPOSITORY:'MaxoPerf/miniperf',
    GITHUB_SHA:sha,APPROVED_SHA:sha,GITHUB_RUN_ATTEMPT:'2',APPROVED_RUN_ATTEMPT:'2',GITHUB_RUN_ID:'123',APPROVED_RUN_ID:'123',
    APPROVED_VERSION:version,APPROVED_SHA256:digest('sha256'),METADATA:metadata('0.1.1'),...overrides}});
  const calls=()=>readFileSync(join(dir,'calls'),'utf8').trim();
  writeFileSync(join(dir,'calls'),'');
  for(const overrides of [{APPROVED_SHA:''},{APPROVED_RUN_ID:'2'},{APPROVED_RUN_ATTEMPT:'1'},{APPROVED_REPOSITORY:'fork'},
    {APPROVED_SHA256:'0'.repeat(64)},{METADATA:'{}'},{METADATA:metadata('0.1.1','other')},{METADATA:metadata('bad')}])
    assert.notEqual(run(overrides).status,0);
  assert.equal(run({METADATA:metadata(version,integrity)}).status,0);
  assert.equal(calls(),'');
  const first=run();
  assert.equal(first.status,0,first.stderr);
  assert.match(calls(),/^publish .\/maxoperf-miniperf-0\.1\.2\.tgz .*--tag latest .*--provenance .*--ignore-scripts/);
  writeFileSync(join(dir,'calls'),'');
  assert.equal(run({METADATA:metadata('0.1.3')}).status,0);
  assert.match(calls(),/--tag historical /);
  assert.notEqual(run({FAIL:'1'}).status,0);
});

test('only changes to CLI inputs release a build, including deletes and multi-commit pushes',t=>{
  const dir=mkdtempSync(join(tmpdir(),'cli-changes-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=(cmd,...args)=>{
    const result=spawnSync(cmd,args,{cwd:dir,encoding:'utf8',env:{...process.env,GITHUB_OUTPUT:join(dir,'outputs'),BEFORE:before,GITHUB_SHA:head}});
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trim();
  };
  let before,head;
  const git=(...args)=>run('git',...args);
  git('init','-q');
  const commit=path=>{
    if(path){
      mkdirSync(join(dir,path,'..'),{recursive:true});
      writeFileSync(join(dir,path),'new');
    }
    git('add','-A');
    git('-c','user.name=MiniPerf','-c','user.email=test@example.invalid','commit','-qm','fixture');
    head=git('rev-parse','HEAD');
  };
  const changed=()=>{
    writeFileSync(join(dir,'outputs'),'');
    run('bash','-ec',changes.steps.find(s=>s.id==='diff').run);
    return readFileSync(join(dir,'outputs'),'utf8').trim();
  };
  commit('README.md');
  before=head;
  for(const path of ['docs/setup.md','site/index.html','examples/one.yaml','test/cli.test.mjs','packages/sdk/test/a.mjs'])commit(path);
  assert.equal(changed(),'cli=false');
  for(const path of ['src/cli.ts','packages/sdk/src/index.ts','packages/sdk/bin/example.mjs','package-lock.json','package.json','tsconfig.json','keys/key.pem','native/dotnet/Program.cs','agent-skill/SKILL.md','schemas/a.json','scripts/cli-archive.mjs']){
    before=head;
    commit(path);
    assert.equal(changed(),'cli=true',path);
  }
  before=head;
  rmSync(join(dir,'src/cli.ts'));
  commit();
  commit('site/doc.md');
  assert.equal(changed(),'cli=true');
});

test('public installation uses the exact release and checks the downloaded bytes before execution',()=>{
  const {verify}=workflow.jobs;
  assert.deepEqual(verify.needs,['qualify','publish']);
  assert.deepEqual(verify.permissions??workflow.permissions,{contents:'read'});
  const step=verify.steps.find(s=>s.run?.includes('npm pack'));
  assert.equal(step.env.SHA,'${{ needs.qualify.outputs.sha256 }}');
  assert.equal(step.env.VERSION,'${{ needs.qualify.outputs.version }}');
  assert.match(step.run,/@maxoperf\/miniperf@\$VERSION/);
  assert.match(step.run,/sha256sum --check[^]*npm install -g[^]*miniperf" --version/);
});

// npm accepted 0.1.1 but the archive still returned 404 when the old 12 attempts expired.
test('public install waits for npm processing and stops on timeout or a different archive',t=>{
  const dir=mkdtempSync(join(tmpdir(),'registry-wait-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const step=workflow.jobs.verify.steps.find(s=>s.run?.includes('npm pack'));
  const check=step.run.split('npm install -g')[0];
  const run=(after,bytes='reviewed')=>spawnSync('bash',['-c',`
    sleep() { :; }
    npm() {
      [[ "$1" == pack && "$2" == @maxoperf/miniperf@0.1.1 ]] || return 2
      echo try >> calls
      if (( $(wc -l < calls) <= AFTER )); then return 1; fi
      printf '%s' "$BYTES" > maxoperf-miniperf-0.1.1.tgz
      echo maxoperf-miniperf-0.1.1.tgz
    }
    : > calls
    ${check}
  `],{cwd:dir,encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH,VERSION:'0.1.1',AFTER:String(after),BYTES:bytes,
    SHA:createHash('sha256').update('reviewed').digest('hex')}});
  const delayed=run(15);
  assert.equal(delayed.status,0,delayed.stderr);
  // Even a previously downloaded matching file is insufficient if npm stops responding.
  const timeout=run(9999);
  assert.equal(timeout.status,1);
  assert.match(timeout.stderr,/Re-run failed jobs/);
  assert.notEqual(run(0,'changed').status,0);
  assert.equal(readFileSync(join(dir,'calls'),'utf8'),'try\n');
});
