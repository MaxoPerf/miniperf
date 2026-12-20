// Run only after the registry download has passed verification. Never run package code here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fromGit,legacy,markdown,planRelease} from './release-notes.mjs';

const {VERSION:version,SHA,GH_TOKEN,GITHUB_SHA}=process.env;
const repo='MaxoPerf/miniperf';
assert.match(version,/^\d+\.\d+\.\d+$/);
assert.match(SHA,/^[0-9a-f]{64}$/);
assert.ok(GH_TOKEN);
const backfill=legacy.find(r=>r.version===version);
const row=backfill??fromGit(version)[0];
assert.equal(row.sha,GITHUB_SHA);
const tag='v'+version;
const archive='maxoperf-miniperf-'+version+'.tgz';
const bytes=readFileSync(archive);
assert.equal(createHash('sha256').update(bytes).digest('hex'),SHA);
if(!backfill){
  const readme=execFileSync('tar',['-xOf',archive,'package/README.md'],{encoding:'utf8'});
  assert.ok(readme.includes(markdown(row)),'Release notes differ from the verified npm README');
}
const registry=await fetch('https://registry.npmjs.org/@maxoperf%2fminiperf',{signal:AbortSignal.timeout(30000)});
assert.ok(registry.ok,'Cannot read npm versions');
const metadata=await registry.json();
assert.equal(metadata.versions[version]?.dist?.integrity,'sha512-'+createHash('sha512').update(bytes).digest('base64'),'npm archive mismatch');

async function api(path,body,optional=false){
  const upload=Buffer.isBuffer(body);
  const url='https://'+(upload?'uploads':'api')+'.github.com/repos/'+repo+'/'+path;
  const response=await fetch(url,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+GH_TOKEN,
    'Content-Type':upload?'application/octet-stream':'application/json'},redirect:'error',signal:AbortSignal.timeout(60000),
    body:upload?body:JSON.stringify(body)});
  if(optional&&response.status===404)return null;
  assert.ok(response.ok,'GitHub '+path+' returned '+response.status);
  return response.json();
}
const ref=await api('git/ref/tags/'+tag,undefined,true);
const existing=await api('releases/tags/'+tag,undefined,true);
const action=planRelease(row,ref?.object.sha,existing,metadata['dist-tags'].latest);
const release=existing??await api('releases',{tag_name:tag,target_commitish:row.sha,name:'MiniPerf '+tag,
  body:markdown(row),make_latest:String(action==='latest')});
assert.equal((await api('git/ref/tags/'+tag)).object.sha,row.sha);
const asset=release.assets.find(a=>a.name===archive)??await api('releases/'+release.id+'/assets?name='+archive,bytes);
assert.equal(asset.digest,'sha256:'+SHA,'GitHub package digest mismatch');
console.log(release.html_url);
