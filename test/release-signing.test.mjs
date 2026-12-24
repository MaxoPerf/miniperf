// tier: integration
import {createHash,generateKeyPairSync} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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
  assert.deepEqual(publish.permissions,{contents:'read',packages:'write','id-token':'write',attestations:'write'});
  assert.equal(publish.needs,'qualify');
  const scripts=job=>job.steps.map(s=>s.run??'').join('\n');
  assert.match(scripts(qualify),/qualify-standalone\.py/);
  assert.doesNotMatch(scripts(publish),/npm |docker build|:latest/);
  assert.ok(!publish.steps.some(s=>s.uses?.startsWith('actions/checkout')));
  const [image,receipt]=attests(publish);
  assert.equal(image.with['subject-digest'],'${{ steps.push.outputs.digest }}');
  assert.equal(image.with['push-to-registry'],true);
  assert.equal(receipt.with['subject-path'],'image-receipt.json');
});

// A stand-in docker keeps this offline. It records every push.
function push(t,{existing='',registryError='',loaded='sha256:image'}={}) {
  const step=load('image-publish.yml').jobs.publish.steps.find(s=>s.id==='push');
  const dir=mkdtempSync(join(tmpdir(),'image-push-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'standalone.json'),JSON.stringify({identity:{imageId:'sha256:image',archiveSha256:'a'.repeat(64),firstPartySha256:{}}}));
  writeFileSync(join(dir,'docker'),`#!/bin/sh
case "$1 $2" in
  "load --input"|"tag miniperf-release") exit 0;;
  "pull "*) echo "$2" >> pulled;;
  "manifest inspect") ${existing?'exit 0':`echo '${registryError||'manifest unknown'}' >&2; exit 1`};;
  "image inspect") case "$4" in *RepoDigests*) echo ghcr.io/maxoperf/miniperf@sha256:${'b'.repeat(64)};; *) case "$5" in ghcr.io/*) echo ${existing};; *) echo ${loaded};; esac;; esac;;
  "push "*) echo "$2" >> pushed;;
  *) exit 9;;
esac
`);chmodSync(join(dir,'docker'),0o755);
  const env={...process.env,PATH:dir+':'+process.env.PATH,IMAGE:'ghcr.io/maxoperf/miniperf',VERSION:'1.2.3',GITHUB_OUTPUT:join(dir,'out')};
  execFileSync('bash',['-c',step.run],{cwd:dir,env,stdio:'pipe'});
  const read=name=>readFileSync(join(dir,name),'utf8');
  return {pushed:existsSync(join(dir,'pushed'))?read('pushed').trim():'',output:read('out'),receipt:JSON.parse(read('image-receipt.json'))};
}

test('the image push binds the registry digest to the package identity and never replaces a tag',t=>{
  const result=push(t);
  assert.equal(result.pushed,'ghcr.io/maxoperf/miniperf:candidate-1.2.3');
  assert.match(result.output,/^digest=sha256:b{64}$/m);
  assert.equal(result.receipt.digest,'sha256:'+'b'.repeat(64));
  assert.equal(result.receipt.identity.archiveSha256,'a'.repeat(64));
  assert.throws(()=>push(t,{existing:'sha256:other'}),/already exists with a different image/);
  assert.throws(()=>push(t,{registryError:'connection refused'}),/connection refused/);
  assert.throws(()=>push(t,{loaded:'sha256:other'}),/differs from the qualified image/);
});

test('a failed signing run resumes on the tag that holds the same image, without pushing it again',t=>{
  const result=push(t,{existing:'sha256:image'});
  assert.equal(result.pushed,'');
  assert.match(result.output,/^digest=sha256:b{64}$/m);
  assert.equal(result.receipt.digest,'sha256:'+'b'.repeat(64));
  assert.throws(()=>push(t,{existing:'sha256:image',loaded:'sha256:other'}),/differs from the qualified image/);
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

test('staging refuses a release without the built-in plugin root key',t=>{
  const step=load('cli-publish.yml').jobs.qualify.steps.find(s=>s.name==='Require the built-in plugin root key');
  const dir=mkdtempSync(join(tmpdir(),'root-key-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'scripts','ci'),{recursive:true});
  const checker='scripts/ci/check-plugin-root.mjs';
  assert.ok(readFileSync('scripts/ci/legs/package.sh','utf8').split('\n').includes('node '+checker));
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
  const {groups}=JSON.parse(readFileSync('scripts/ci/test-plan.json','utf8'));
  const advertised=groups.filter(group=>group.name.startsWith('install-')).map(group=>group.runner);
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
