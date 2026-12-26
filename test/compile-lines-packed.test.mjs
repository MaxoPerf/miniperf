// tier: e2e
// The packed package, the way a server uses it: compile on a real page, ask, cancel, resume, then run the steps with the command.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {stringify} from 'yaml';

const root=new URL('..',import.meta.url).pathname;
const server=`
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {compileLines} from '@maxoperf/miniperf/compiler/server';

const browser=await chromium.launch({headless:true});
const page=await browser.newPage();
const base=process.argv[2];
const provider={compile:async(instruction)=>{
  const last=String(instruction).split('\\n').at(-1);
  if(/^Hang/.test(last))return new Promise(()=>{});
  return [{go:base+'/'},{done:true}];
}};
createServer(async(request,response)=>{
  const chunks=[];
  for await(const chunk of request)chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks).toString()||'{}');
  const stop=new AbortController();
  response.on('close',()=>stop.abort(new Error('the caller left')));
  try{
    const out=await compileLines({page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},provider,onEvent(){},signal:stop.signal,...body});
    response.end(JSON.stringify(out));
  }catch(error){response.statusCode=499;response.end(JSON.stringify({error:error.message}));}
}).listen(0,'127.0.0.1',function(){console.log('LISTEN '+this.address().port);});
`;

async function shop(){
  const site=createServer((request,response)=>{
    response.setHeader('content-type','text/html');
    response.end('<title>Shop</title><h1>Welcome</h1><button id="b1" onclick="document.title=\'one\'">Buy</button><button id="b2" onclick="document.title=\'two\'">Buy</button>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>site.once('listening',done));
  return {site,base:'http://127.0.0.1:'+site.address().port};
}

test('a small server compiles, asks, cancels and resumes with the packed package, and the steps run',{timeout:240_000},async t=>{
  const work=await mkdtemp(join(tmpdir(),'packed-lines-'));
  t.after(()=>rm(work,{recursive:true,force:true}));
  const packed=spawnSync('npm',['pack','--ignore-scripts','--pack-destination',work,'--json'],{cwd:root,encoding:'utf8'});
  assert.equal(packed.status,0,packed.stderr);
  const [{filename}]=JSON.parse(packed.stdout);
  const app=join(work,'app'),modules=join(app,'node_modules');
  await mkdir(join(modules,'@maxoperf'),{recursive:true});
  // The dependencies are the ones of this checkout: nothing is installed.
  for(const name of await readdir(join(root,'node_modules')))
    if(name!=='@maxoperf'&&name!=='.bin')await symlink(join(root,'node_modules',name),join(modules,name));
  await symlink(join(root,'node_modules/@maxoperf/miniperf-sdk'),join(modules,'@maxoperf/miniperf-sdk'));
  const untar=spawnSync('tar',['-xzf',join(work,filename),'-C',work],{encoding:'utf8'});
  assert.equal(untar.status,0,untar.stderr);
  const installed=join(modules,'@maxoperf/miniperf');
  const moved=spawnSync('mv',[join(work,'package'),installed],{encoding:'utf8'});
  assert.equal(moved.status,0,moved.stderr);
  const {site,base}=await shop();
  t.after(()=>site.close());
  await writeFile(join(app,'server.mjs'),server);
  const child=spawn(process.execPath,['server.mjs',base],{cwd:app,stdio:['ignore','pipe','inherit']});
  t.after(()=>child.kill('SIGKILL'));
  const port=await new Promise((resolve,reject)=>{
    child.once('exit',code=>reject(Error('the server exited with '+code)));
    child.stdout.on('data',data=>{const found=/LISTEN (\d+)/.exec(String(data));if(found)resolve(found[1]);});
  });
  const call=(body,signal)=>fetch('http://127.0.0.1:'+port,{method:'POST',body:JSON.stringify(body),signal}).then(response=>response.json());
  const lines=[{lineId:'a',text:'Go to '+base+'/'},{lineId:'b',text:'Click Buy'}];

  const asked=await call({lines});
  assert.deepEqual(asked.lines.map(line=>line.lineId+':'+line.status),['a:compiled','b:question']);
  const {question}=asked.lines[1];
  const resumed=await call({lines,applied:['a'],base:[{lineId:'a',steps:asked.lines[0].steps}],answers:{[question.id]:'b2'}});
  assert.deepEqual(resumed.lines.map(line=>line.lineId+':'+line.status),['a:reused','b:compiled']);
  assert.deepEqual(resumed.lines[1].steps,[{click:{role:'button',name:'Buy',elementId:'b2'}}]);

  // The caller leaves while the provider is still thinking: the call ends at once.
  const leaving=new AbortController();
  const hung=call({lines:[{lineId:'h',text:'Hang for ever'}]},leaving.signal).catch(error=>error.name);
  await new Promise(done=>setTimeout(done,500));
  const left=Date.now();
  leaving.abort();
  assert.equal(await hung,'AbortError');
  assert.ok(Date.now()-left<2000);
  assert.ok((await call({lines:[lines[0]]})).lines[0].status==='compiled','the page is still usable after a cancel');

  const file=join(work,'shop.yaml');
  await writeFile(file,stringify({version:1,browser:'chromium',scenarios:{main:{steps:[{transaction:'Main',steps:[...resumed.lines.flatMap(line=>line.steps)]}]}},
    execution:[{scenario:'main',iterations:1}]}));
  // Not spawnSync: the shop answers from this process.
  const run=spawn(process.execPath,[join(installed,'dist/cli.js'),'run',file,'--output',join(work,'out')],{cwd:work});
  let output='';
  for(const stream of [run.stdout,run.stderr])stream.on('data',data=>{output+=data;});
  const status=await new Promise(done=>run.once('close',done));
  assert.equal(status,0,output);
});
