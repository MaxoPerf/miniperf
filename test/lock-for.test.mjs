// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {cp,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync,globSync,readFileSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse,stringify} from 'yaml';
import {checkFiles,lockFor} from '../dist/index.js';
import {compileJourney} from '../dist/journey/api.js';
import {projectReviewedControls} from '../dist/journey/compile.js';
import {compilationInputs} from '../dist/journey/dependencies.js';
import {parseProject} from '../dist/journey/project.js';
import {validateProject} from '../dist/journey/validate.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const signal=()=>AbortSignal.timeout(30_000);
const unsigned=({sourceHash,outputHash,...row})=>row;
/** The rows of a lock as a caller keeps them. */
const resultsOf=lock=>Object.fromEntries(Object.entries(parse(lock).scenarios).map(([name,record])=>[name,{steps:record.steps.map(unsigned),
  ...(record.controls&&{controls:record.controls.map(unsigned)}),...(record.inactive&&{inactive:record.inactive}),
  ...(record.inactiveControls&&{inactiveControls:record.inactiveControls})}]));
/** The files of a folder, split as `lockFor` takes them. */
async function read(dir){
  const files={},inputs={};
  for(const entry of await readdir(dir,{withFileTypes:true,recursive:true})){
    if(!entry.isFile())continue;
    const name=relative(dir,join(entry.parentPath,entry.name));
    if(/\.lock\.ya?ml$/.test(name)||/(^|\/)(node_modules|\.miniperf)\//.test(name))continue;
    if(/\.ya?ml$/.test(name))files[name]=await readFile(join(dir,name),'utf8');else inputs[name]=await readFile(join(dir,name));
  }
  return {files,inputs};
}
async function folder(t,files){
  const dir=await mkdtemp(join(tmpdir(),'lock-for-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,content] of Object.entries(files)){
    await mkdir(dirname(join(dir,name)),{recursive:true});
    await writeFile(join(dir,name),content);
  }
  return dir;
}
const leftovers=()=>globSync('miniperf-files-*',{cwd:tmpdir()}).length;

test('every committed lock that is current is made again byte for byte from its rows',{timeout:120_000},async t=>{
  const pairs=[...globSync('site/locks/*.lock.yaml',{cwd:root}).map(lock=>[lock,basename(lock,'.lock.yaml').replaceAll('__','/')+'.yaml']),
    ...globSync(['examples/**/*.lock.yaml','site/assets/**/*.lock.yaml'],{cwd:root}).map(lock=>[lock,lock.replace('.lock.yaml','.yaml')])];
  // A lock edited by hand may have another key order in a row; the command writes this one.
  const written=text=>{const lock=parse(text);
    for(const record of Object.values(lock.scenarios))record.steps=record.steps.map(({id,sourceHash,outputHash,provider,actions,...rest})=>({id,sourceHash,outputHash,provider,actions,...rest}));
    return stringify(lock,{lineWidth:0});};
  let current=0;const failed=[];
  for(const [lock,project] of pairs){
    if(!existsSync(join(root,project)))continue;
    const dir=await folder(t,{});
    await cp(join(root,dirname(project)),dir,{recursive:true});
    const entry=basename(project),text=await readFile(join(root,lock),'utf8');
    await writeFile(join(dir,entry.replace(/\.ya?ml$/,'.lock.yaml')),text);
    // Only a lock that the command itself still accepts can be compared.
    try{await compileJourney(join(dir,entry),{signal:signal(),frozen:true,live:false});}catch{continue;}
    current++;
    try{
      const given=await read(dir);
      assert.equal(lockFor({...given,entry,results:resultsOf(text)}),written(text));
    }catch(error){
      if(error.code==='not_hosted')current--;else failed.push(lock+': '+error.message.slice(0,1500));
    }
  }
  assert.deepEqual(failed,[]);
  assert.ok(current>=5,'only '+current+' committed locks are current');
});

// Recorded answers: by the words of the sentence.
const answers=(rules,log=[])=>({compile:async(...args)=>{
  const prompt=String(args[0]);
  log.push(prompt);
  const rule=rules.find(([pattern])=>pattern.test(prompt.split('\n').at(-1)));
  if(!rule)throw Error('no reply for '+prompt);
  return rule[1];
},compilePredicate:async request=>{
  log.push(request.question);
  return {kind:'compiled',predicate:{version:2,domain:'browser',cases:[{test:{kind:'text',contains:'Welcome'},value:true}]},now:true};
}});
const rules=[[/Sign in/,[{click:{role:'button',name:'Sign in'}}]],[/Basket/,[{click:{role:'button',name:'Basket'}}]]];
const offline=(file,more={})=>compileJourney(file,{signal:signal(),live:false,allowGenerated:true,trustTools:true,compileProvider:answers(rules),...more});

const shop=`version: 1
datasets:
  users: {file: users.csv}
execution:
  - {scenario: main, iterations: 1}
scenarios:
  main:
    steps:
      - {id: up, upload: {css: '#f', file: avatar.png}}
      - id: loop
        for-each: {file: rows.csv}
        steps:
          - {id: s1, ai: Click Sign in}
      - {id: s2, ai: Click Basket to upload notes.txt}
`;
const shopFiles={'shop.yaml':shop};
const shopInputs={'avatar.png':'picture','rows.csv':'item\nmug\n','users.csv':'name\nann\n','notes.txt':'hello'};
const bytes=inputs=>Object.fromEntries(Object.entries(inputs).map(([name,text])=>[name,Buffer.from(text)]));

// feature: errorCodes/file_missing
// feature: errorCodes/not_hosted
test('files that steps name are part of the lock, as with the command',{timeout:60_000},async t=>{
  const dir=await folder(t,{...shopFiles,...shopInputs});
  await offline(join(dir,'shop.yaml'));
  const lock=await readFile(join(dir,'shop.lock.yaml'),'utf8');
  assert.equal(Object.keys(parse(lock).scenarios.main.dependencyHashes).length,4);
  const results=resultsOf(lock),before=leftovers();
  const make=(inputs,more={})=>lockFor({files:shopFiles,inputs:bytes(inputs),entry:'shop.yaml',results,...more});
  assert.equal(make(shopInputs),lock);
  for(const name of Object.keys(shopInputs)){
    const changed=make({...shopInputs,[name]:shopInputs[name]+'x\n'});
    assert.notEqual(changed,lock,name+' is part of the lock');
    const {[name]:_,...rest}=shopInputs;
    if(name==='notes.txt')continue;
    assert.throws(()=>make(rest),{code:'file_missing',message:'file_missing: '+name});
  }
  assert.throws(()=>make(shopInputs,{files:{'shop.yaml':shop+'tools: {}\n'}}),{code:'not_hosted'});
  // A file that only a sentence names, and a name in the body of a request, do not stop the command either.
  const words=shop.replace('notes.txt','example.com').replace('      - id: loop','      - request: {url: https://a.test/, method: POST, json: {datasets: {a: {file: report.csv}}, upload: {file: x.png}}}\n      - id: loop');
  const other=await folder(t,{'shop.yaml':words,...shopInputs});
  await offline(join(other,'shop.yaml'));
  const wanted=await readFile(join(other,'shop.lock.yaml'),'utf8');
  assert.equal(make(shopInputs,{files:{'shop.yaml':words},results:resultsOf(wanted)}),wanted);
  assert.throws(()=>make(shopInputs,{results:{main:{steps:[]}}}),/hold no row/);
  assert.throws(()=>make({...shopInputs,'../out.txt':''}),/below the project/);
  assert.equal(leftovers(),before,'no folder is left, also after an error');
  assert.equal(parse(make(shopInputs,{results:{}})).scenarios.main,undefined);
});

test('a row hash that does not fit the project is refused by the walk that lockFor runs',{timeout:60_000},async t=>{
  const dir=await folder(t,{...shopFiles,...shopInputs});
  const file=join(dir,'shop.yaml');
  await offline(file);
  const bundle=parseProject(shop,file),[plan]=bundle.plans;
  const record=parse(await readFile(join(dir,'shop.lock.yaml'),'utf8')).scenarios.main;
  record.controls=[];
  const fits=()=>projectReviewedControls(structuredClone(plan),record,compilationInputs(bundle,plan));
  assert.equal(fits(),true);
  record.steps.at(-1).sourceHash='sha256:'+'0'.repeat(64);
  assert.equal(fits(),false);
});

test('a proto file is part of the lock',{timeout:60_000},async t=>{
  const files={'api.yaml':`version: 1
execution:
  - {scenario: main, iterations: 1}
scenarios:
  main:
    steps:
      - {id: g, grpc: {url: 'http://localhost:1', proto: shop.proto, method: shop.Shop/Get, message: {}}}
      - {id: s1, ai: Click Sign in}
`};
  const inputs={'shop.proto':'syntax = "proto3"; package shop; message M {} service Shop { rpc Get(M) returns (M); }\n'};
  const dir=await folder(t,{...files,...inputs});
  await offline(join(dir,'api.yaml'));
  const lock=await readFile(join(dir,'api.lock.yaml'),'utf8');
  const make=text=>lockFor({files,inputs:{'shop.proto':Buffer.from(text)},entry:'api.yaml',results:resultsOf(lock)});
  assert.equal(make(inputs['shop.proto']),lock);
  assert.notEqual(make(inputs['shop.proto']+'\n'),lock);
});

test('results kept beside a switch to runtime come back, and a row without hashes is left out',{timeout:60_000},async t=>{
  const server=createServer((request,response)=>{
    response.setHeader('content-type','text/html');
    response.end('<title>Shop</title><h1>Welcome</h1><button>Sign in</button><button>Basket</button>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  t.after(()=>server.close());
  // A question is compiled against the page that it asks about.
  const project=mode=>`version: 1
execution:
  - {scenario: main, iterations: 1}
scenarios:
  main:
    steps:
      - go: http://127.0.0.1:${server.address().port}/
      - {id: s1, ai: {instruction: Click Sign in${mode}}}
      - id: q
        if: {ai: 'Is the Welcome text there?'${mode}}
        then:
          - {id: s2, ai: Click Basket}
`;
  const dir=await folder(t,{'shop.yaml':project('')});
  const file=join(dir,'shop.yaml'),lockFile=join(dir,'shop.lock.yaml');
  const live={live:true};
  await offline(file,live);
  await writeFile(file,project(', mode: runtime'));
  await offline(file);
  const lock=await readFile(lockFile,'utf8'),saved=parse(lock).scenarios.main;
  assert.ok(saved.inactive&&saved.inactiveControls,lock);
  assert.equal(saved.inactive.length,1);
  assert.equal(saved.inactiveControls.length,1);
  const make=(mode,results)=>lockFor({files:{'shop.yaml':project(mode)},entry:'shop.yaml',results});
  assert.equal(make(', mode: runtime',resultsOf(lock)),lock);
  await offline(file,{frozen:true,compileProvider:undefined});

  const results=resultsOf(lock);
  results.main.inactive=results.main.inactive.map(unsigned);
  const bare=make(', mode: runtime',results);
  assert.equal(parse(bare).scenarios.main.inactive,undefined);
  await writeFile(lockFile,bare);
  await offline(file,{frozen:true,compileProvider:undefined});

  // Switching back needs no AI with the row, and one request without it.
  for(const [text,expected] of [[lock,[]],[bare,['Click Sign in']]]){
    await writeFile(file,project(''));
    await writeFile(lockFile,text);
    const log=[];
    await offline(file,{...live,compileProvider:answers(rules,log)});
    // The sentence under the question is made again either way, as its hash covers the rule above it.
    assert.deepEqual(log.map(prompt=>prompt.split('\n').at(-1)).filter(line=>line!=='Click Basket'),expected);
  }
});

test('checkFiles names the files that are not there and gives the other problems',()=>{
  const files={'shop.yaml':shop+`      - {id: f, use: Login}
      - {id: g, grpc: {url: 'http://localhost:1', proto: shop.proto, method: a.B/C, message: {}}}
`};
  const {problems,missing}=checkFiles({files,entry:'shop.yaml'});
  assert.deepEqual(missing,['avatar.png','flows/Login.yaml','notes.txt','rows.csv','shop.proto','users.csv']);
  assert.deepEqual(problems,[]);
  const wrong=checkFiles({files:{'shop.yaml':shop+'      - {id: bad, click: Buy, nope: 1}\n'},entry:'shop.yaml'});
  assert.equal(wrong.problems.length,1);
  assert.match(wrong.problems[0].message,/Unknown key nope/);
  assert.ok(wrong.problems[0].line>1&&wrong.problems[0].column>0);
  assert.ok(wrong.missing.includes('rows.csv'));
  const flow=checkFiles({files:{'shop.yaml':shop+'      - {id: f, use: Login}\n','flows/Login.yaml':'steps:\n  - {click: Buy, nope: 1}\n'},entry:'shop.yaml'});
  assert.equal(flow.missing.includes('flows/Login.yaml'),false);
  assert.match(flow.problems[0].message,/Unknown key nope/);
});

test('checkFiles gives the problems of validateProject for every fixture',()=>{
  const all=globSync(['examples/**/*.{yml,yaml}','test/fixtures/**/*.{yml,yaml}'],{cwd:root,exclude:path=>/node_modules|\.miniperf|\.lock\.ya?ml$/.test(path)});
  let compared=0;
  for(const name of all){
    const file=join(root,name),text=readFileSync(file,'utf8').replaceAll('__BASE__','http://127.0.0.1:8765');
    let expected;
    try{if(!parse(text)?.scenarios)continue;expected=validateProject(text,file);}catch{continue;}
    // The files beside the project, without the other projects of the folder.
    const files={};
    for(const other of globSync('**/*.{yaml,yml,csv,md,txt}',{cwd:dirname(file),exclude:path=>/node_modules|\.lock\.ya?ml$/.test(path)}))
      if(statSync(join(dirname(file),other)).isFile())files[other]=readFileSync(join(dirname(file),other),'utf8');
    files[basename(name)]=text;
    let found;
    try{found=checkFiles({files,entry:basename(name)});}catch(error){assert.fail(name+': '+error.message);}
    assert.deepEqual(found.problems,expected,name);
    compared++;
  }
  assert.ok(compared>50,'compared '+compared);
});

test('the example of the reference page runs',async t=>{
  const page=readFileSync(join(root,'site/ref/utilities.md'),'utf8').split('## Use the compiler in your program')[1];
  const code=/```js\n([\s\S]*?)```/.exec(page)[1].replace("'@maxoperf/miniperf'",JSON.stringify(new URL('../dist/index.js',import.meta.url).href));
  const dir=await folder(t,{'example.mjs':code});
  const printed=[],log=console.log;
  t.after(()=>{console.log=log;});
  console.log=(...args)=>printed.push(args.join(' '));
  await import(join(dir,'example.mjs'));
  console.log=log;
  assert.equal(printed[0],'0 0 Click Sign in from your model');
  assert.match(printed[1],/sourceHash: sha256:/);
});
