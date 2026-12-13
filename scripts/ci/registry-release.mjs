import assert from 'node:assert/strict';

// Only consume the selected package on its own registry. In particular, a
// successful candidate installation cannot qualify an accidental promotion.
export function checkRegistryRelease(doc,{tag,name,version,integrity,registry}){
  assert.ok(tag==='candidate'||tag==='latest','Expected candidate or latest');
  assert.equal(doc.name,name,'Registry package mismatch');
  const tags=doc['dist-tags'];
  assert.equal(tags[tag],version,'Registry tag does not select the reviewed version');
  if(tag==='candidate')assert.notEqual(tags.latest,version,'Candidate already exposed on latest');
  const item=doc.versions[version];
  assert.equal(item.name,name,'Version package mismatch');
  assert.equal(item.version,version,'Version metadata mismatch');
  assert.equal(item.dist.integrity,integrity,'Registry integrity differs from the reviewed build');
  const expected=registry+'/'+name+'/-/'+name.split('/').at(-1)+'-'+version+'.tgz';
  assert.equal(item.dist.tarball,expected,'Unexpected registry archive location');
  return expected;
}
