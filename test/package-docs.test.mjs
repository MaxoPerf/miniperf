import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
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
