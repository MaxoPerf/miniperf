import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,normalize,posix} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
test('both package archives include their license and locally linked developer guides',()=>{
  const npm=process.platform==='win32'?'npm.cmd':'npm';
  for(const directory of [root,join(root,'packages/sdk')]){
    const [archive]=JSON.parse(execFileSync(npm,['pack','--ignore-scripts','--dry-run','--json'],{cwd:directory,encoding:'utf8'}));
    const contents=new Set(archive.files.map(file=>file.path));
    assert.ok(contents.has('LICENSE'));
    assert.equal(readFileSync(join(directory,'LICENSE'),'utf8'),readFileSync(join(root,'LICENSE'),'utf8'));
    for(const file of contents){
      if(!file.endsWith('.md'))continue;
      const source=readFileSync(join(directory,normalize(file)),'utf8');
      for(const match of source.matchAll(/\[[^\]]+\]\(([^ )#]+)(?:#[^ )]+)?\)/g)){
        const url=match[1];
        if(/^[a-z]+:/i.test(url))continue;
        const target=posix.normalize(posix.join(posix.dirname(file),url));
        assert.ok(contents.has(target),file+' links to an unpackaged file '+target);
      }
    }
  }
});

// The public copy policy identifies the retired brand by digest. The private
// conformance suite separately checks the exact permitted machine-contract slots.
test('public documentation and CLI help use the standalone product name',()=>{
  const retiredNameDigest = 'c34ce311989d8bf0a65b9272905811c857e8c975313327c3deca09d3f95409e1';
  const tokens = new Map();
  function contains(text,digest,length) {
    for(const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
      for(let index=0; index+length<=word.length; index++) {
        const part=word.slice(index,index+length);
        if(!tokens.has(part)) tokens.set(part,createHash('sha256').update(part).digest('hex'));
        if(tokens.get(part)===digest) return true;
      }
    }
    return false;
  }
  assert.ok(contains('An oldEXAMPLEName',createHash('sha256').update('example').digest('hex'),7));
  const tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  for(const path of tracked.filter(file=>/\.mdx?$/i.test(file) || file.startsWith('examples/'))) {
    assert.equal(contains(path+'\n'+readFileSync(join(root,path),'utf8'),retiredNameDigest,6),false,path+' contains a retired product name');
  }
  for(const flag of ['--help','--version']) {
    const output=execFileSync(process.execPath,[join(root,'dist/cli.js'),flag],{encoding:'utf8'});
    assert.equal(contains(output,retiredNameDigest,6),false,flag+' contains a retired product name');
  }
});
