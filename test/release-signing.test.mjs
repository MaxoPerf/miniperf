import {test} from 'node:test';
import {createHash,generateKeyPairSync} from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';

const load=name=>parse(readFileSync('.github/workflows/'+name,'utf8'));
const attests=job=>job.steps.filter(s=>s.uses?.startsWith('actions/attest-build-provenance@'));
const main="github.ref == 'refs/heads/main'";

test('the staged archive, inventory, notices and checksum list are signed after they are checked',()=>{
  const {stage,qualify}=load('cli-publish.yml').jobs;
  assert.equal(stage.permissions.attestations,'write');
  assert.equal(qualify.permissions,undefined);
  const [sign]=attests(stage);
  assert.ok(stage.steps.indexOf(sign)>stage.steps.findIndex(s=>s.run?.includes('sha256sum --check SHA256SUMS')));
  const signed=sign.with['subject-path'].trim().split('\n');
  assert.deepEqual(signed,['maxoperf-miniperf-${{ inputs.version }}.tgz','runtime.cdx.json','runtime-notices.txt','SHA256SUMS']);
});

test('the standalone image is qualified without write access and pushed, bound and signed by digest',()=>{
  const workflow=load('image-publish.yml');
  assert.deepEqual(Object.keys(workflow.on),['workflow_dispatch']);
  assert.deepEqual(workflow.permissions,{contents:'read'});
  const {qualify,publish}=workflow.jobs;
  for(const job of [qualify,publish])assert.equal(job.if,main);
  assert.equal(qualify.permissions,undefined);
  assert.deepEqual(publish.permissions,{contents:'read',actions:'read',packages:'write','id-token':'write',attestations:'write'});
  assert.equal(publish.needs,'qualify');
  const scripts=job=>job.steps.map(s=>s.run??'').join('\n');
  assert.match(scripts(qualify),/qualify-standalone\.py/);
  assert.doesNotMatch(scripts(publish).replace('docker buildx imagetools inspect --raw ',''),/npm |docker build|:latest/);
  assert.ok(!publish.steps.some(s=>s.uses?.startsWith('actions/checkout')));
  const [image,receipt]=attests(publish);
  assert.equal(image.with['subject-digest'],'${{ steps.push.outputs.digest }}');
  assert.equal(image.with['push-to-registry'],"${{ steps.prepare.outputs.authorized == 'true' }}");
  assert.equal(image.if,undefined);
  assert.equal(receipt.if,undefined);
  assert.ok(publish.steps.some(step=>step.with?.path==='image-receipt.json'&&!step.if));
  assert.equal(receipt.with['subject-path'],'image-receipt.json');
});

const active={GITHUB_REPOSITORY:'MaxoPerf/miniperf',GITHUB_SHA:'a'.repeat(40),GITHUB_RUN_ID:'51',GITHUB_RUN_ATTEMPT:'2'};
const approved=Object.fromEntries(Object.entries(active).map(([field,value])=>[field.replace('GITHUB','APPROVED'),value]));
const stale={APPROVED_RUN_ATTEMPT:'1'};

// Bug: a push suite could restart during packaging or while the writer waited in the queue.
// Fix: check the latest attempts inside each writer before it can modify the registry.
test('every registry writer confirms the latest push checks from the exact main revision',t=>{
  const {stage,publish}=load('cli-publish.yml').jobs;
  const image=load('image-publish.yml').jobs.publish;
  const cwd=mkdtempSync(join(tmpdir(),'writer-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const archive='maxoperf-miniperf-1.2.3.tgz';
  const checksum=createHash('sha256').update('reviewed').digest('hex');
  writeFileSync(join(cwd,archive),'reviewed');
  writeFileSync(join(cwd,'SHA256SUMS'),checksum+'  '+archive+'\n');
  writeFileSync(join(cwd,'standalone.json'),JSON.stringify({identity:{imageId}}));
  // Return a small gate program from the expected GitHub Contents URL only.
  const source=Buffer.from(`if(process.argv[2]!=='confirm'||process.env.GH_TOKEN!=='test')process.exit(9);
    process.exit(Number(process.env.DENIED));`);
  const sha=createHash('sha1').update('blob '+source.length+'\0').update(source).digest('hex');
  writeFileSync(join(cwd,'gh'),`#!/bin/sh
test "$*" = "api repos/MaxoPerf/miniperf/contents/scripts/ci/qualification-gates.mjs?ref=$GITHUB_SHA" || exit 7
printf '%s' "$RESPONSE"
`,{mode:0o755});
  for(const [job,command] of [[stage,'npm stage publish '],[publish,'npm publish '],[image,'docker push ']]){
    assert.equal(job.permissions.actions,'read');
    assert.ok(!job.steps.some(s=>s.uses?.includes('checkout')));
    const index=job.steps.findIndex(s=>s.run?.includes(command));
    const gate=job.steps[index-1];
    assert.equal(gate.if,job===image?"steps.prepare.outputs.authorized == 'true'":undefined);
    if(job===image)assert.deepEqual(job.steps[index+1],gate);
    assert.equal(gate.env.GH_TOKEN,'${{ github.token }}');
    assert.ok(!gate['continue-on-error'] && !job.steps[index].if && !job.steps[index].env?.GH_TOKEN);
    const run=(DENIED,blob=sha)=>spawnSync('bash',['-c',`
      set -e
      ( ${gate.run} )
      unset GH_TOKEN
      npm() { echo "$*" >> calls; }
      docker() {
        case "$1" in
          manifest) echo "manifest unknown" >&2; return 1;;
          tag) return 0;;
          push) echo "$*" >> calls; exit 0;;
          *) exit 7;;
        esac
      }
      ${job.steps[index].run}
    `],{cwd,encoding:'utf8',env:{
      ...active, ...approved, GITHUB_WORKFLOW_SHA:active.GITHUB_SHA, PATH:cwd+':'+process.env.PATH,RUNNER_TEMP:cwd,GH_TOKEN:'test',DENIED,
      VERSION:'1.2.3',APPROVED_VERSION:'1.2.3',EXPECTED_SHA256:checksum,TAG:'latest',IMAGE:'local',AUTHORIZED:'true',
      RESPONSE:JSON.stringify({sha:blob,content:source.toString('base64'),encoding:'base64',type:'file'}),
    }});
    writeFileSync(join(cwd,'calls'),'');
    assert.equal(run('1').status,1);
    assert.notEqual(run('0','0'.repeat(40)).status,0);
    assert.equal(readFileSync(join(cwd,'calls'),'utf8'),'');
    const success=run('0');
    assert.equal(success.status,0,success.stderr);
    assert.ok(readFileSync(join(cwd,'calls'),'utf8').startsWith(command.split(' ').slice(1).join(' ')));
  }
});

// Run both workflow shell steps, including their failure behavior, against an inert npm.
function stage(t,authorization={},fail=false) {
  const {steps}=load('cli-publish.yml').jobs.stage;
  const index=steps.findIndex(s=>s.run?.includes('npm stage publish'));
  const check=steps[index-2];
  assert.ok(check.run&&!check.if&&!check['continue-on-error']);
  const cwd=mkdtempSync(join(tmpdir(),'npm-stage-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const archive='maxoperf-miniperf-1.2.3.tgz';
  writeFileSync(join(cwd,archive),'reviewed');
  const sums=execFileSync('sha256sum',[archive],{cwd,encoding:'utf8'});
  writeFileSync(join(cwd,'SHA256SUMS'),sums);
  writeFileSync(join(cwd,'npm'),'#!/bin/sh\necho "$*" >> writes\nexit '+(fail?1:0)+'\n',{mode:0o755});
  const env={PATH:cwd+':'+process.env.PATH,...active,...approved,...authorization,VERSION:'1.2.3',EXPECTED_SHA256:sums.split(' ')[0]};
  let result;
  for(const step of [check,steps[index]]){
    result=spawnSync('bash',['-e','-c',step.run],{cwd,env,timeout:10000,encoding:'utf8'});
    assert.ifError(result.error);
    if(result.status!==0)break;
  }
  const writes=join(cwd,'writes');
  return {code:result.status,writes:existsSync(writes)?readFileSync(writes,'utf8'):''};
}

const imageId='sha256:'+'1'.repeat(64);
const single={schemaVersion:2,mediaType:'application/vnd.oci.image.manifest.v1+json',config:{digest:imageId}};
const digestOf=manifest=>'sha256:'+createHash('sha256').update(JSON.stringify(manifest)).digest('hex');

// A stand-in docker keeps this offline. It records every push.
function push(t,{existing='',registryError='',qualified=imageId,loaded=qualified,authorization={},manifest=single}={}) {
  const {steps}=load('image-publish.yml').jobs.publish;
  const prepare=steps.find(s=>s.id==='prepare');
  const step=steps.find(s=>s.id==='push');
  assert.equal(step.env.AUTHORIZED,'${{ steps.prepare.outputs.authorized }}');
  const dir=mkdtempSync(join(tmpdir(),'image-push-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'standalone.json'),JSON.stringify({identity:{imageId:qualified,archiveSha256:'a'.repeat(64),firstPartySha256:{}}}));
  writeFileSync(join(dir,'docker'),`#!/bin/sh
case "$1 $2" in
  "load --input"|"tag miniperf-release") exit 0;;
  "pull "*) echo "$2" >> pulled;;
  "buildx imagetools") test "$3 $4 $5" = "inspect --raw $IMAGE:candidate-$VERSION" || exit 7; printf '%s' '${JSON.stringify(manifest)}';;
  "manifest inspect") ${existing?'exit 0':`echo '${registryError||'manifest unknown'}' >&2; exit 1`};;
  "image inspect") case "$4" in *RepoDigests*) echo ghcr.io/maxoperf/miniperf@sha256:${'c'.repeat(64)};; *) case "$5" in ghcr.io/*) echo ${existing||loaded};; *) echo ${loaded};; esac;; esac;;
  "push "*) echo "$2" >> pushed;;
  *) exit 9;;
esac
`);chmodSync(join(dir,'docker'),0o755);
  const env={...active,...approved,...authorization,PATH:dir+':'+process.env.PATH,IMAGE:'ghcr.io/maxoperf/miniperf',
    VERSION:'1.2.3',EXPECTED_SHA256:'a'.repeat(64),GITHUB_OUTPUT:join(dir,'out')};
  try {
    execFileSync('bash',['-c',prepare.run],{cwd:dir,env,stdio:'pipe',timeout:10000});
    const outputs=Object.fromEntries(readFileSync(env.GITHUB_OUTPUT,'utf8').trim().split('\n').map(line=>line.split('=')));
    execFileSync('bash',['-c',step.run],{cwd:dir,env:{...env,AUTHORIZED:outputs.authorized},stdio:'pipe',timeout:10000});
  } catch(error) {
    assert.equal(existsSync(join(dir,'pushed')),false,'unexpected registry write');
    throw error;
  }
  const read=name=>readFileSync(join(dir,name),'utf8');
  assert.equal(read('pulled').trim(),'ghcr.io/maxoperf/miniperf@'+digestOf(manifest));
  return {pushed:existsSync(join(dir,'pushed'))?read('pushed').trim():'',output:read('out'),receipt:JSON.parse(read('image-receipt.json'))};
}

test('the image push binds the registry digest to the package identity and never replaces a tag',t=>{
  const result=push(t);
  assert.equal(result.pushed,'ghcr.io/maxoperf/miniperf:candidate-1.2.3');
  assert.match(result.output,/^authorized=true$/m);
  assert.ok(result.output.split('\n').includes('digest='+digestOf(single)));
  assert.equal(result.receipt.digest,digestOf(single));
  assert.equal(result.receipt.identity.archiveSha256,'a'.repeat(64));
  assert.throws(()=>push(t,{existing:'sha256:other'}),/already exists with a different image/);
  assert.throws(()=>push(t,{registryError:'connection refused'}),/Cannot check/);
  assert.throws(()=>push(t,{existing:imageId,manifest:{}}));
  assert.throws(()=>push(t,{loaded:'sha256:other'}),/differs from the qualified image/);
});

test('a failed signing run resumes on the tag that holds the same image, without pushing it again',t=>{
  const result=push(t,{existing:imageId,authorization:stale});
  assert.match(result.output,/^authorized=false$/m);
  assert.equal(result.pushed,'');
  assert.ok(result.output.split('\n').includes('digest='+digestOf(single)));
  assert.equal(result.receipt.digest,digestOf(single));
  assert.throws(()=>push(t,{existing:imageId,loaded:'sha256:other'}),/differs from the qualified image/);
});

test('a matching child cannot authorize a different multi-platform index, an exact top-level ID can recover',t=>{
  const manifest={schemaVersion:2,mediaType:'application/vnd.oci.image.index.v1+json',
    manifests:[{digest:digestOf(single)},{digest:'sha256:'+'9'.repeat(64)}]};
  assert.throws(()=>push(t,{manifest,existing:imageId,authorization:stale}),/different image/);
  const qualified=digestOf(manifest);
  const result=push(t,{manifest,existing:qualified,qualified,authorization:stale});
  assert.equal(result.pushed,'');
  assert.match(result.output,/^authorized=false$/m);
  assert.equal(result.receipt.digest,qualified);
});

test('failed staging cannot reuse approval after a failed-job retry, fresh authorization permits a new write',t=>{
  for(const [fail,code] of [[true,1],[false,0]]){
    const result=stage(t,{},fail);
    assert.equal(result.code,code);
    assert.match(result.writes,/^stage publish .* --tag candidate .*\n$/);
    assert.deepEqual(stage(t,stale),{code:1,writes:''});
  }
});

test('missing or stale approval for any field denies new npm, image and registry attestation writes',t=>{
  for(const field of Object.keys(approved)){
    for(const value of ['',field==='APPROVED_RUN_ATTEMPT'?'1':'other']){
      const authorization={[field]:value};
      assert.deepEqual(stage(t,authorization),{code:1,writes:''});
      assert.throws(()=>push(t,{authorization}),/Re-run all jobs/);
      const recovery=push(t,{existing:imageId,authorization});
      assert.equal(recovery.pushed,'');
      assert.match(recovery.output,/^authorized=false$/m);
    }
  }
  assert.throws(()=>push(t,{existing:'sha256:other',authorization:stale}),/different image/);
  assert.throws(()=>push(t,{registryError:'connection refused',authorization:stale}),/Cannot check/);
});

test('the pushed digest is pulled and launched on a fresh runner',t=>{
  const {publish,launch}=load('image-publish.yml').jobs;
  assert.equal(launch.needs,'publish');
  assert.equal(publish.outputs.digest,'${{ steps.push.outputs.digest }}');
  const step=launch.steps.find(s=>s.id==='launch');
  const run=({version='miniperf 1.2.3',code=3}={})=>{
    const dir=mkdtempSync(join(tmpdir(),'image-launch-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
    writeFileSync(join(dir,'docker'),`#!/bin/sh
echo "$*" >> calls
case "$*" in pull*) exit 0;; *--version) echo '${version}';; *run.yml) exit ${code};; *) exit 9;; esac
`);chmodSync(join(dir,'docker'),0o755);
    const env={...process.env,PATH:dir+':'+process.env.PATH,IMAGE:'ghcr.io/maxoperf/miniperf',VERSION:'1.2.3',DIGEST:'sha256:'+'b'.repeat(64)};
    execFileSync('bash',['-c',step.run],{cwd:dir,env,stdio:'pipe'});
    return readFileSync(join(dir,'calls'),'utf8');
  };
  assert.match(run(),/^pull ghcr\.io\/maxoperf\/miniperf@sha256:b{64}\n/);
  assert.throws(()=>run({version:'miniperf 9.9.9'}));
  assert.throws(()=>run({code:0}),/exited 0 on the checkout example/);
});

test('release requires a single Ed25519 public key and reports its fingerprint',t=>{
  const step=load('cli-publish.yml').jobs.qualify.steps.find(s=>s.name==='Require the built-in plugin root key');
  const dir=mkdtempSync(join(tmpdir(),'root-key-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'scripts','ci'),{recursive:true});
  const checker='scripts/ci/check-plugin-root.mjs';
  assert.ok(load('test.yml').jobs.runner.steps.some(s=>s.run?.includes('node '+checker)));
  writeFileSync(join(dir,checker),readFileSync(checker));
  const run=()=>execFileSync('bash',['-e','-c',step.run],{cwd:dir,stdio:'pipe',encoding:'utf8'});
  assert.throws(run,error=>{
    const message=error.stderr.toString();
    assert.match(message,/plugin-root\.pub\.pem is missing/);
    assert.match(message,/keys\/README\.md/);
    assert.match(message,/existing public key from .*custodian.*verify its fingerprint/i);
    assert.match(message,/never generate a replacement/i);
    assert.doesNotMatch(message,/generate-plugin-root-key/);
    return true;
  });
  mkdirSync(join(dir,'keys'));
  const root=join(dir,'keys','maxoperf-plugin-root.pub.pem');
  const {publicKey, privateKey}=generateKeyPairSync('ed25519');
  const pem=key=>key.export({type:'spki',format:'pem'});
  const secret=privateKey.export({type:'pkcs8',format:'pem'});
  for(const invalid of ['key',secret,pem(publicKey)+secret,pem(publicKey).repeat(2),pem(generateKeyPairSync('x25519').publicKey)]) {
    writeFileSync(root,invalid);
    assert.throws(run,error=>/Ed25519 public key/.test(error.stderr)&&!error.stderr.includes(secret));
  }
  writeFileSync(root,pem(publicKey));
  const fingerprint=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
  assert.ok(run().includes(fingerprint));
  assert.match(readFileSync('Dockerfile','utf8'),/^COPY keys keys$/m);
  assert.match(readFileSync('.dockerignore','utf8'),/^!keys\/$/m);
});

test('the registry install runs on every platform the installation suite advertises',()=>{
  const {verify,platforms}=load('cli-verify.yml').jobs;
  assert.equal(verify['runs-on'],'ubuntu-latest'); // Linux x64 runs the full check.
  const advertised=load('install-qualification.yml').jobs['install-suite'].strategy.matrix.runner;
  assert.deepEqual(platforms.strategy.matrix.os,advertised.filter(runner=>runner!=='ubuntu-24.04'));
});

test('public verification checks the signature of the reviewed archive',()=>{
  const {verify}=load('cli-verify.yml').jobs;
  const script=verify.steps.map(s=>s.run??'').join('\n');
  assert.match(script,/gh attestation verify "release\/maxoperf-miniperf-\$VERSION\.tgz" --repo "\$GITHUB_REPOSITORY" --cert-identity "\$SIGNER"/);
  const step=verify.steps.find(s=>s.env?.SIGNER);
  assert.equal(step.env.SIGNER,'${{ github.server_url }}/${{ github.repository }}/.github/workflows/cli-publish.yml@refs/heads/main');
});

// The workflow path alone matches a signature made from any branch.
test('every documented verification pins the signing workflow to main',()=>{
  const commands=readFileSync('docs/distribution.md','utf8').replaceAll('\\\n',' ').split('\n').filter(line=>line.startsWith('gh attestation verify '));
  assert.deepEqual(commands.map(line=>line.match(/--cert-identity (\S+)/)?.[1]),['cli-publish.yml','image-publish.yml']
    .map(file=>`https://github.com/MaxoPerf/miniperf/.github/workflows/${file}@refs/heads/main`));
});
