import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {parse} from 'yaml';

const workflow=parse(readFileSync('.github/workflows/cli-publish.yml','utf8'));
const {qualify,stage}=workflow.jobs;
const sums=job=>job.steps.find(s=>s.run?.includes('EXPECTED_SHA256'));
test('npm build and staging independently reject archive drift and constrain candidate promotion',()=>{
  assert.equal(workflow.on.workflow_dispatch.inputs.sha256.required,true);
  assert.equal(qualify.steps.find(s=>s.uses?.startsWith('actions/setup-node')).with['node-version'],'22.22.0');
  for(const job of [qualify,stage]){
    const step=sums(job);
    assert.equal(step.env.EXPECTED_SHA256,'${{ inputs.sha256 }}');
    assert.match(step.run,/\^\[0-9a-f\]\{64\}\$/);
    assert.ok(step.run.includes('sha256sum'));
    assert.ok(step.run.includes('maxoperf-miniperf-$VERSION.tgz'));
  }
  assert.ok(qualify.steps.indexOf(sums(qualify))<qualify.steps.findIndex(s=>s.uses?.startsWith('actions/upload-artifact')));
  assert.match(sums(stage).run,/npm stage publish .* --tag candidate /);
  assert.doesNotMatch(sums(stage).run,/--tag latest|dist-tag/);
});

test('both workflow checks reject missing, malformed and different digests before staging',()=>{
  const version=JSON.parse(readFileSync('package.json')).version;
  const file='release/maxoperf-miniperf-'+version+'.tgz';
  // This fixture uses only temporary bytes and never invokes the registry.
  for(const job of [qualify,stage]){
    const check=sums(job).run.split('npm stage publish')[0];
    const command=`set -euo pipefail
dir=$(mktemp -d)
trap 'rm -r -- "$dir"' EXIT
cd "$dir"
mkdir release
printf 'archive' > "${file}"
touch release/runtime.cdx.json release/runtime-notices.txt
cp release/* .
sha256sum "maxoperf-miniperf-$VERSION.tgz" runtime.cdx.json runtime-notices.txt > SHA256SUMS
if [[ -n "$CORRUPT" ]]; then printf invalid >> "$CORRUPT"; fi
${check}`;
    const run=(sha,CORRUPT="")=>execFileSync('bash',['-c',command],{stdio:'pipe',env:{...process.env,VERSION:version,CORRUPT,EXPECTED_SHA256:sha}});
    const valid=execFileSync('sha256sum',{input:'archive',encoding:'utf8'}).split(' ')[0];
    run(valid);
    if(job===stage)for(const path of ['runtime.cdx.json','runtime-notices.txt'])assert.throws(()=>run(valid,path));
    else assert.match(check,/sha256sum .*runtime\.cdx\.json runtime-notices\.txt > SHA256SUMS/);
    for(const digest of ['',valid+'0','0'.repeat(64),valid+'  other.file',valid+'\n'])assert.throws(()=>run(digest));
  }
});

test('registry review binds the selected tag, archive and package before installed commands run',async()=>{
  const {checkRegistryRelease}=await import('../scripts/ci/registry-release.mjs');
  const name='@maxoperf/miniperf';
  const version='0.1.1',integrity='sha512-reviewed';
  const tarball='https://registry.npmjs.org/@maxoperf/miniperf/-/miniperf-0.1.1.tgz';
  const metadata={name,'dist-tags':{candidate:version,latest:'0.1.0'},versions:{
    [version]:{name,version,dist:{integrity,tarball}},
  }};
  const check=(data,tag='candidate')=>checkRegistryRelease(data,{tag,name,version,integrity,registry:'https://registry.npmjs.org'});
  assert.equal(check(metadata),tarball);
  assert.throws(()=>check(metadata,'latest'));
  assert.throws(()=>check(metadata,'other'));
  const published=structuredClone(metadata);
  published['dist-tags'].latest=version;
  assert.equal(check(published,'latest'),tarball);
  assert.throws(()=>check(published),'candidate was exposed as latest before qualification');
  for(const mutate of [
    doc=>delete doc['dist-tags'].candidate,
    doc=>doc['dist-tags'].candidate='0.1.0',
    doc=>doc.versions[version].dist.integrity='sha512-other',
    doc=>doc.versions[version].dist.tarball='https://example.invalid/cli.tgz',
    doc=>doc.versions[version].name='other',
    doc=>doc.versions[version].version='0.1.0',
    doc=>doc.name='other',
  ]){
    const changed=structuredClone(metadata);
    mutate(changed);
    assert.throws(()=>check(changed));
  }
});

test('public verification fixes the registry, needs no write permission and retains a successful receipt',()=>{
  const verification=parse(readFileSync('.github/workflows/cli-verify.yml','utf8'));
  assert.deepEqual(verification.permissions,{contents:'read',attestations:'read'});
  assert.deepEqual(Object.keys(verification.on),['workflow_dispatch']);
  const inputs=verification.on.workflow_dispatch.inputs;
  assert.deepEqual(inputs.tag.options,['candidate','latest']);
  assert.ok(inputs.sha256.required);
  const {verify}=verification.jobs;
  assert.equal(verify.permissions,undefined);
  assert.equal(verify.if,"github.ref == 'refs/heads/main'");
  const script=verify.steps.map(s=>s.run).join('\n');
  assert.match(script,/set -euo pipefail/);
  assert.ok(script.includes('qualify-npm.mjs --scoped --public-tag="$TAG" --sha256="$EXPECTED_SHA256"'));
  assert.doesNotMatch(script,/publish|dist-tag|NPM_TOKEN|NODE_AUTH_TOKEN/);
  assert.equal(verify.steps.at(-1).with['if-no-files-found'],'error');
  const {platforms}=verification.jobs;
  assert.equal(platforms.permissions,undefined);
  assert.equal(platforms.if,"github.ref == 'refs/heads/main'");
  assert.doesNotMatch(platforms.steps.map(s=>s.run).join('\n'),/npm publish|dist-tag|NPM_TOKEN|NODE_AUTH_TOKEN/);
});

test('public consumer checks refuse unreviewed inputs without accessing the registry',()=>{
  for(const args of [
    ['--scoped','--public-tag=candidate'],
    ['--scoped','--public-tag=latest','--sha256='],
    ['--scoped','--public-tag=other','--sha256='+'0'.repeat(64)],
    ['--public-tag=latest','--sha256='+'0'.repeat(64)],
    ['--scoped','--candidate','--public-tag=candidate','--sha256='+'0'.repeat(64)],
    ['--scoped','--sha256='+'0'.repeat(64)],
  ]){
    assert.throws(()=>execFileSync(process.execPath,['scripts/ci/qualify-npm.mjs',...args],{stdio:'pipe'}),
      /Use --scoped|independently reviewed|Expected a scoped/);
  }
});
