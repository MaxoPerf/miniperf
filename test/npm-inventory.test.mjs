// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {licenseTexts,releaseBom} from '../scripts/ci/release-bom.mjs';

const cli='@maxoperf/miniperf';
const sdk=cli+'-sdk';
const prefix='node_modules/'+cli;
const child=prefix+'/node_modules/';
const digest='f'.repeat(64);

function sample(){
  const item=(name,path)=>({name,version:'1.0.0','bom-ref':name+'@1.0.0',type:'library',
    ...(!path.startsWith(child)&&{hashes:[{alg:'SHA-512',content:'12'.repeat(64)}]}),
    properties:[{name:'cdx:npm:package:path',value:path}],licenses:[{license:{id:'MIT'}}]});
  const components=[item(cli,prefix),item(sdk,child+sdk),item('shared',child+'shared'),item('shared','node_modules/shared')];
  components[0].externalReferences=[{type:'distribution',url:'file:/private/build/package.tgz'}];
  const dependencies=components.map((row,i)=>({ref:row['bom-ref'],dependsOn:i===0?[sdk+'@1.0.0','shared@1.0.0']:i===1?['shared@1.0.0']:[]}));
  dependencies.unshift({ref:'wrapper',dependsOn:[cli+'@1.0.0']});
  return {bomFormat:'CycloneDX',specVersion:'1.5',metadata:{component:{name:'private-dir','bom-ref':'wrapper'}},components,dependencies};
}
const installed=Object.fromEntries(sample().components.map(c=>[c.properties[0].value,{version:c.version,
  ...(c.hashes?{integrity:'sha512-'+Buffer.alloc(64,0x12).toString('base64')}:{inBundle:true})}]));

test('the production SBOM binds the reviewed CLI, hides build paths and retains every installation',()=>{
  const result=releaseBom(sample(),installed,digest);
  assert.equal(result.metadata.component.name,cli);
  assert.ok(result.metadata.component.hashes.some(h=>h.alg==='SHA-256'&&h.content===digest));
  assert.doesNotMatch(JSON.stringify(result),/file:|private-dir|wrapper/);
  assert.deepEqual(result.components.map(c=>c.name),[sdk,'shared']);
  assert.deepEqual(result.components[1].properties.filter(p=>p.name.startsWith("cdx:")).map(p=>p.value).sort(),[child+'shared','node_modules/shared'].sort());
  assert.deepEqual(result.components[1].properties.find(p=>p.name==='miniperf:bundled-path'),{name:'miniperf:bundled-path',value:child+'shared'});
  assert.equal(result.dependencies.length,3);
  assert.deepEqual(result.dependencies[1].dependsOn,['shared@1.0.0']);
});

test('missing SDK, omitted installs, changed versions, dangling and conflicting edges block staging',()=>{
  for(const change of [
    b=>b.components.splice(1,1),
    b=>b.components.pop(),
    b=>b.components[0].hashes=[],
    b=>b.components.at(-1).hashes[0].content='23'.repeat(64),
    b=>b.components[2].version='9',
    b=>b.dependencies[1].dependsOn.push('absent'),
    b=>b.dependencies.at(-1).dependsOn.push(sdk+'@1.0.0'),
    b=>b.components[1].licenses=[],
    b=>b.components[2].properties[0].value='node_modules/shared',
  ]){
    const bom=sample();change(bom);
    assert.throws(()=>releaseBom(bom,installed,digest));
  }
});

test('every bundled package needs a license text, its own or the vendored upstream one',t=>{
  const dir=mkdtempSync(join(tmpdir(),'license-texts-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'NOTICE'),'notice');
  for(const pkg of [{name:'saxes',version:'6.0.0'},{name:'@nodable/entities',version:'3.1.0'}])
    assert.match(licenseTexts(dir,pkg,'third-party-licenses').join('\n'),/Permission/);
  // A version bump needs its upstream text reviewed again.
  assert.throws(()=>licenseTexts(dir,{name:'saxes',version:'6.0.1'},'third-party-licenses'),/Missing bundled license/);
  writeFileSync(join(dir,'LICENSE'),'own text');
  assert.deepEqual(licenseTexts(dir,{name:'saxes',version:'6.0.1'},'third-party-licenses'),['LICENSE','own text','NOTICE','notice']);
});

test('the release workflow retains the inventory alongside the reviewed archive',()=>{
  const {jobs:{qualify}}=parse(readFileSync('.github/workflows/cli-publish.yml','utf8'));
  const check=qualify.steps.findIndex(s=>s.run?.includes('scripts/ci/release-inventory.mjs'));
  const upload=qualify.steps.findIndex(s=>s.uses?.startsWith('actions/upload-artifact'));
  assert.ok(check>=0&&check<upload);
  for(const name of ['runtime.cdx.json','runtime-notices.txt'])assert.ok(qualify.steps[upload].with.path.includes(name));
});
