import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

// Both installations must preserve the published manifest and embedded SDK.
function inventory(root){
  assert.ok(lstatSync(root).isDirectory(),root);
  const files=new Map();
  function visit(dir,prefix){
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=prefix+entry.name;
      if(path==='node_modules') continue;
      const file=join(dir,entry.name);
      if(entry.isDirectory()) { visit(file,path+'/'); continue; }
      assert.ok(entry.isFile(),'Unexpected package link or special file '+path);
      let bytes=readFileSync(file);
      if(path==='package.json') bytes=JSON.stringify(JSON.parse(bytes));
      files.set(path,digest(bytes));
    }
  }
  visit(root,'');
  assert.ok(files.has('package.json'),'Missing manifest in '+root);
  return files;
}

function compare(label,consumer,worker){
  const a=inventory(consumer);
  const b=inventory(worker);
  for(const path of new Set([...a.keys(),...b.keys()]))
    assert.equal(a.get(path),b.get(path),label+' differs at '+path);
  return digest(JSON.stringify([...a].sort(([x],[y])=>x<y?-1:x>y?1:0)));
}

export function verifyRuntimeParity(consumer,worker){
  return {
    cli:compare('CLI',consumer,worker),
    sdk:compare('SDK',join(consumer,'node_modules/@maxoperf/miniperf-sdk'),join(worker,'node_modules/@maxoperf/miniperf-sdk')),
  };
}
