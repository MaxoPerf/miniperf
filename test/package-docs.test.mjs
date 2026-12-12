import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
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
    if(directory===root)for(const path of ['agent-skill/SKILL.md','agent-skill/references/tools.md'])assert.ok(contents.has(path),path);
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
  const retiredImportDigest = '70868ce890a49e8cc136915a5db2e45f4984fb27c674ac3c88ef076d91c570af';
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
  function check(text, source) {
    assert.equal(contains(text,retiredNameDigest,6),false,source+' contains a retired product name');
    assert.equal(contains(text,retiredImportDigest,3),false,source+' contains a retired import prefix');
  }
  const tracked=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  for(const path of tracked.filter(file=>/\.mdx?$/i.test(file) || file.startsWith('examples/'))) {
    check(path+'\n'+readFileSync(join(root,path),'utf8'),path);
  }
  const commands=[
    ...[['--help'],['--version'],['mcp','--help'],['tool','--help'],['assistant','--help'],['inspect','--help']]
      .map(args=>['dist/cli.js',args,args[0]==='inspect'?1:0]),
    ...['jmx2yaml','soapui2yaml','swagger2yaml'].map(bin=>['dist/converters/'+bin+'.js',['--help'],0]),
  ];
  for(const [bin,args,status] of commands) {
    const command=spawnSync(process.execPath,[join(root,bin),...args],{encoding:'utf8'});
    assert.equal(command.status,status,command.stderr);
    if(status) assert.match(command.stderr,/Usage: miniperf inspect/);
    check(command.stdout,bin+' '+args.join(' ')+' stdout');
    check(command.stderr,bin+' '+args.join(' ')+' stderr');
  }
});

test('first-party converter and assistant diagnostics render external user values on both output channels',async()=>{
  const {providerWorkloadType}=await import('../dist/display-names.js');
  const external='fixture-'+providerWorkloadType.toUpperCase();
  for(const [bin,args,status,stream] of [
    ['converters/jmx2yaml.js',['--'+external],2,'stderr'],
    ['converters/swagger2yaml.js',['missing-'+external+'.json'],1,'stdout'],
    ['cli.js',['assistant','author','--'+external],1,'stderr'],
  ]){
    const command=spawnSync(process.execPath,[join(root,'dist',bin),...args],{cwd:root,encoding:'utf8'});
    assert.equal(command.status,status);
    assert.ok(command[stream].includes('fixture-[external]'));
    assert.ok(![command.stdout,command.stderr].some(text=>text.toLowerCase().includes(providerWorkloadType)));
  }
});
