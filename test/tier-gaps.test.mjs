// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gaps,labelProblems,proofs,tier} from '../scripts/features.mjs';
import {gapProblems,testFiles} from '../scripts/tier-gaps.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
/** Reads fixture files from memory and reports a missing one like the file system does. */
const reader=files=>path=>{
  if(!(path in files))throw Object.assign(new Error('no '+path),{code:'ENOENT'});
  return files[path];
};
const label=(text,helpers={})=>labelProblems('test/b.test.mjs',reader({'test/b.test.mjs':text,...helpers}));
const proven=(files,lists={})=>Object.fromEntries(proofs(Object.keys(files),reader({...files,...lists})));

test('every test file has a tier label that matches what it uses',()=>{
  assert.ok(testFiles().length>900,'the scan lost test files');
  assert.ok(testFiles().some(file=>file.startsWith('examples/')));
  assert.deepEqual(testFiles().flatMap(file=>labelProblems(file)),[]);
});

test('a missing or misplaced label is reported',()=>{
  const message='test/b.test.mjs needs "// tier: unit|integration|e2e" in its first five lines';
  for(const text of ["import 'node:test';",'// tier: fast\n','// tier: unit tests\n','\n\n\n\n\n// tier: unit\n','x // tier: unit\n'])
    assert.deepEqual(label(text),[message],text);
  assert.equal(tier('#!/usr/bin/env node\n// About this file\n// tier: unit\n'),'unit');
});

test('a unit file that uses a process, a server, the network or a browser is reported',()=>{
  const unit='// tier: unit\n', says=what=>['test/b.test.mjs is labeled unit but uses '+what];
  for(const name of ['node:child_process','child_process','node:net','node:http','node:https','playwright-core','playwright'])
    assert.deepEqual(label(unit+"import {x} from '"+name+"';"),says(name));
  assert.deepEqual(label(unit+"const {x}=await import('node:http');"),says('node:http'));
  assert.deepEqual(label(unit+"await fetch(url);"),says('fetch('));
  assert.deepEqual(label(unit+"import './helper.mjs';",{'test/helper.mjs':"import '../scripts/deep.mjs';",'scripts/deep.mjs':"import 'node:net';"}),
    says('node:net in scripts/deep.mjs'));
  // The built product may open servers. Only the test and its own helpers are checked.
  assert.deepEqual(label(unit+"import '../dist/a.js';import '../src/b.ts';import 'node:fs';prefetch(1);"),[]);
  assert.deepEqual(label(unit+"import {areas} from '../scripts/features.mjs';import '../scripts/tier-gaps.mjs';import '../scripts/test-files.mjs';"),[]);
});

test('an e2e file must start the CLI in one of the known ways',()=>{
  const e2e='// tier: e2e\n';
  for(const text of ["import {run} from '../dist/index.js';// see dist/cli.js","import {command} from '../dist/journey/cli.js';","await import('../dist/converters/core.js');",
    "// spawn 'dist/cli.js' is not used","const a=1; // 'dist/cli.js'","/* spawn 'dist/cli.js' */const a=1;","/**\n * Not 'dist/cli.js'\n */"])
    assert.deepEqual(label(e2e+text),['test/b.test.mjs is labeled e2e but never starts the CLI'],text);
  for(const start of [
    "const cli=resolve('dist/cli.js');",
    "const cli=new URL('../dist/cli.js',import.meta.url);",
    "const args=[join(cli.dist,'cli.js')];",
    "cli('cli.js','--version');",
    "exec(`${root}/dist/cli.js`);",
    "const bin=join(root,'node_modules/.bin/miniperf');",
    "const bin=join(root,'node_modules','.bin','miniperf');",
    "const bin=join(root,'.bin',windows?'miniperf.cmd':'miniperf');",
    "fork(join(bin,'miniperf'));",
    "exec(process.execPath,[cli,...args]);",
    "const jmx=resolve('dist/converters/jmx2yaml.js');",
    "new StdioClientTransport({command});",
  ])assert.deepEqual(label(e2e+start),[],start);
  assert.deepEqual(label(e2e+"import './support/cli.mjs';",{'test/support/cli.mjs':"export const cli='dist/cli.js';"}),[]);
});

test('a marker proves its feature on the tier of the file, or as integration in an e2e file',()=>{
  const files={
    'test/a.test.mjs':"// tier: e2e\n// feature: commands/run cliFlags/json\ntest('a');\n// integration feature: errorCodes/bad\ntest('b');",
    'test/b.test.mjs':"// tier: unit\n// feature: commands/run\ntest('a');\n// integration feature: commands/init\ntest('b');",
    'test/c.test.mjs':"// feature: commands/run\ntest('no label');",
  };
  assert.deepEqual(proven(files),{
    'commands/run':{unit:['test/b.test.mjs'],integration:[],e2e:['test/a.test.mjs']},
    'cliFlags/json':{unit:[],integration:[],e2e:['test/a.test.mjs']},
    'errorCodes/bad':{unit:[],integration:['test/a.test.mjs'],e2e:[]},
  });
  assert.deepEqual(label(files['test/b.test.mjs']),['test/b.test.mjs uses "integration feature:" but is not labeled e2e']);
});

test('a test that never runs proves nothing',()=>{
  const files=Object.fromEntries(['a','b','c'].map(name=>['test/'+name+'.test.mjs',"// tier: unit\n// feature: commands/run\ntest('a');"]));
  const plan={'scripts/ci/test-plan.json':'{"commandOnly":["test/a.test.mjs"]}'};
  const unrun={'test/unrun-tests.json':'[{"file":"test/b.test.mjs","test":"one of many"}]'};
  const unit=lists=>proven(files,lists)['commands/run'].unit.map(file=>file[5]).join('');
  assert.equal(unit({}),'abc');
  assert.equal(unit(plan),'bc');
  assert.equal(unit(unrun),'ac');
  assert.equal(unit({...plan,...unrun}),'c');
  assert.equal(unit({'test/unrun-tests.json':'[{"file":"test/b.test.mjs","test":"one of many","runner":"arm"}]'}),'abc');
  assert.throws(()=>unit({'test/unrun-tests.json':'{'}),SyntaxError);
  assert.deepEqual(proven({'test/a.mjs':files['test/a.test.mjs']}),{});
});

test('behavior needs three tiers, a flag needs unit and e2e',async()=>{
  const all=await gaps(new Map());
  assert.deepEqual(all['commands/run'],['unit','integration','e2e']);
  assert.deepEqual(all['cliFlags/json'],['unit','e2e']);
  assert.deepEqual(Object.keys(all),Object.keys(all).sort());
  const some=await gaps(new Map([
    ['commands/run',{unit:['a'],integration:['b'],e2e:[]}],
    ['cliFlags/json',{unit:['a'],integration:[],e2e:['b']}],
  ]));
  assert.deepEqual(some['commands/run'],['e2e']);
  assert.equal(some['cliFlags/json'],undefined);
});

test('the gap file equals the computed gaps',async()=>{
  assert.deepEqual(gapProblems(await gaps(),JSON.parse(readFileSync(join(root,'test/tier-gaps.json'),'utf8'))),[]);
  const now={'commands/new':['unit','e2e'],'commands/run':['e2e']};
  assert.deepEqual(gapProblems(now,{'commands/new':['e2e','unit'],'commands/run':['e2e']}),[]);
  assert.deepEqual(gapProblems(now,{'commands/run':['e2e','unit'],'commands/old':['e2e']}),[
    'commands/new lacks unit, e2e. Add the tests, see CONTRIBUTING.md#test-tiers',
    'test/tier-gaps.json lists commands/run for unit, which is proven now. Remove it',
    'test/tier-gaps.json lists commands/old for e2e, which is proven now. Remove it',
  ]);
});

test('the command checks labels and gaps, and lets the list only shrink',async t=>{
  const copy=mkdtempSync(join(tmpdir(),'mp-tier-gaps-'));
  t.after(()=>rmSync(copy,{recursive:true,force:true}));
  const write=(path,text)=>{mkdirSync(dirname(join(copy,path)),{recursive:true});writeFileSync(join(copy,path),text);};
  mkdirSync(join(copy,'packages/sdk/test'),{recursive:true});
  mkdirSync(join(copy,'examples'));
  for(const path of ['node_modules','dist','src','docs','schemas','site','agent-skill','README.md','package.json','packages/sdk/src','packages/sdk/README.md'])
    symlinkSync(join(root,path),join(copy,path));
  for(const name of ['features','agent-tools','test-files','tier-gaps'])cpSync(join(root,'scripts',name+'.mjs'),join(copy,'scripts',name+'.mjs'));
  const commit=message=>{
    const git=(...args)=>execFileSync('git',['-C',copy,'-c','user.name=t','-c','user.email=t@example.invalid',...args]);
    git('init','-q');git('add','test');git('commit','-qm',message);
  };
  const run=(...args)=>new Promise(done=>execFile(process.execPath,['scripts/tier-gaps.mjs',...args],{cwd:copy},
    (error,stdout,stderr)=>done({status:error?.code??0,lines:(stdout+stderr).trim().split('\n')})));
  const passed={status:0,lines:['']};
  const file='test/tier-gaps.json',proof="// tier: unit\n// feature: commands/run commands/plan\ntest('a');\n";
  const edit=change=>{const list=JSON.parse(readFileSync(join(copy,file),'utf8'));change(list);write(file,JSON.stringify(list));};

  write('test/a.test.mjs',proof);
  commit('before the list');
  assert.deepEqual(await run('--write'),passed);
  edit(list=>assert.deepEqual(list['commands/run'],['e2e','integration']));
  commit('with the list');

  // A new proof removes its entry. A base without the list has nothing to compare.
  write('test/b.test.mjs',"// tier: unit\n// feature: commands/init\ntest('b');\n");
  edit(list=>{list['commands/init']=['integration','e2e'];});
  assert.deepEqual(await Promise.all([run('--check','--base','HEAD'),run('--check','--base','HEAD~1')]),[passed,passed]);

  // Two proofs are lost and one of them is moved into the list.
  write('test/a.test.mjs',proof.replace('// tier: unit\n',''));
  write('test/c.test.mjs',"// tier: unit\nimport 'node:http';\n");
  edit(list=>{list['commands/init'].push('unit');list['commands/run'].push('unit');});
  const [bad,unknown,area,unused]=await Promise.all([run('--check','--base','HEAD'),run('--check','--base','nowhere'),
    run('--area','commands'),run('--base','HEAD')]);
  assert.deepEqual(bad,{status:1,lines:[
    'test/a.test.mjs needs "// tier: unit|integration|e2e" in its first five lines',
    'test/c.test.mjs is labeled unit but uses node:http',
    'commands/plan lacks unit. Add the tests, see CONTRIBUTING.md#test-tiers',
    'test/tier-gaps.json lists commands/init for unit, which is proven now. Remove it',
    'test/tier-gaps.json adds commands/run (unit). The list can only shrink']});
  assert.equal(unknown.status,1);
  assert.match(unknown.lines.join('\n'),/nowhere/);
  assert.ok(area.lines.includes('commands/run: unit, integration, e2e'));
  assert.equal(unused.status,1);
});
