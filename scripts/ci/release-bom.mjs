import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';

const cli='@maxoperf/miniperf';
const pathKey='cdx:npm:package:path';

// License and notice texts of one installed package. Upstream texts for packages
// that publish none are kept in vendored/<name with + for />@<version>.LICENSE.
export function licenseTexts(dir,pkg,vendored){
  const id=pkg.name+'@'+pkg.version;
  const paths=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/^(licen[cs]e|copying|notice)(\.|$)/i.test(f.name))
    .map(f=>f.name).sort().map(name=>[name,join(dir,name)]);
  if(!paths.some(([name])=>/^(licen[cs]e|copying)(\.|$)/i.test(name))){
    const name=id.replaceAll('/','+')+'.LICENSE';
    assert.ok(existsSync(join(vendored,name)),'Missing bundled license for '+id);
    paths.push([name,join(vendored,name)]);
  }
  return paths.flatMap(([name,path])=>{
    const content=readFileSync(path,'utf8').trim();
    assert.ok(content,'Empty notice for '+id);
    return [name,content];
  });
}

// npm uses name@version as its CycloneDX identity, but emits a component
// and dependency row for every physical copy, including bundled SDK deps.
export function releaseBom(bom,installed,sha256){
  assert.equal(bom.bomFormat,'CycloneDX');
  assert.match(sha256,/^[a-f0-9]{64}$/);
  const copies=new Map(),edges=new Map(),remaining=new Set(Object.keys(installed));
  for(const entry of bom.components){
    const path=entry.properties.find(p=>p.name===pathKey)?.value;
    assert.ok(remaining.delete(path),'Unexpected or repeated installation '+path);
    assert.equal(entry.name,path.split('node_modules/').pop());
    const pkg=installed[path];
    assert.equal(entry.version,pkg.version);
    if(!pkg.inBundle){
      assert.match(pkg.integrity,/^sha512-/);
      const digest=Buffer.from(pkg.integrity.slice(7),'base64');
      assert.equal(digest.length,64);
      assert.equal(entry.hashes?.find(h=>h.alg==='SHA-512')?.content,digest.toString('hex'),'Invalid package hash for '+path);
    }
    assert.ok(entry.licenses?.length,'Missing license declaration for '+path);
    const ref=entry['bom-ref'];
    assert.equal(ref,entry.name+'@'+entry.version);
    const group=copies.get(ref)??[];
    if(group.length)assert.deepEqual(entry.licenses,group[0].licenses,'Inconsistent licenses for '+ref);
    group.push(entry);
    copies.set(ref,group);
  }
  assert.equal(remaining.size,0,'Missing installed components');
  const root=bom.metadata.component['bom-ref'];
  for(const {ref,dependsOn} of bom.dependencies){
    assert.ok(ref===root||copies.has(ref),'Unexpected dependency '+ref);
    for(const id of dependsOn)assert.ok(copies.has(id),'Unknown component '+id);
    const targets=[...new Set(dependsOn)].sort();
    if(edges.has(ref))assert.deepEqual(edges.get(ref),targets,'Inconsistent dependency graph for '+ref);
    edges.set(ref,targets);
  }
  const normalized=[];
  for(const [ref,group] of copies){
    // Prefer registry metadata when the same dependency is also bundled.
    const source=group.find(c=>c.hashes?.length)??group[0];
    const properties=group.flatMap(c=>c.properties.filter(p=>p.name===pathKey));
    for(const {value} of [...properties]){
      if(installed[value].inBundle)properties.push({name:'miniperf:bundled-path',value});
    }
    const hashes=new Set(group.flatMap(c=>(c.hashes??[]).filter(h=>h.alg==='SHA-512').map(h=>h.content)));
    assert.ok(hashes.size<=1,'Different archives share an identity for '+ref);
    normalized.push({...source,properties,externalReferences:(source.externalReferences??[]).filter(r=>!/^file:/i.test(r.url))});
    assert.ok(edges.has(ref),'Missing dependency row '+ref);
  }
  const main=normalized.find(c=>c.name===cli);
  assert.ok(main&&main.properties.some(p=>p.value==='node_modules/'+cli),'Missing CLI');
  assert.ok(normalized.some(c=>c.name===cli+'-sdk'&&c.properties.some(p=>p.value==='node_modules/'+cli+'/node_modules/'+cli+'-sdk')),'Missing bundled SDK');
  assert.deepEqual(edges.get(root),[main['bom-ref']]);
  edges.delete(root);
  const reachable=new Set([main['bom-ref']]);
  for(const id of reachable)for(const child of edges.get(id))reachable.add(child);
  assert.equal(reachable.size,copies.size,'Unreachable installed dependency');
  main.hashes=[...(main.hashes??[]).filter(h=>h.alg!=='SHA-256'),{alg:'SHA-256',content:sha256}];
  return {...bom,metadata:{...bom.metadata,component:main},components:normalized.filter(c=>c!==main),
    dependencies:Array.from(edges,([ref,dependsOn])=>({ref,dependsOn}))};
}
