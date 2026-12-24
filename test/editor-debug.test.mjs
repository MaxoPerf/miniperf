// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {EventEmitter,once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {attachTerminal} from '../dist/terminal/index.js';
import {ResultAggregator} from '../dist/results.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

test('run --break pauses before the step, hides values and quits without sending it',async t=>{
  const paths=[];
  const server=createServer((request,response)=>{paths.push(request.url);response.setHeader('content-type','application/json');response.end('{"token":"private-value"}');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const directory=await mkdtemp(join(tmpdir(),'mp-break-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'miniperf.yaml');
  await writeFile(file,`scenarios:
  shop:
    steps:
      - request:
          url: ${origin}/login
          extract-jsonpath:
            token: $.token
      - id: cart
        request:
          url: ${origin}/cart
execution:
  - scenario: shop
    executor: http
`);
  async function session(commands){
    paths.length=0;
    const child=spawn(process.execPath,[cli,'run',file,'--break','cart','--json'],{cwd:directory,stdio:['pipe','pipe','pipe'],timeout:60000});
    let errors='';
    child.stderr.on('data',chunk=>{
      const before=errors.includes('"breakpoint"');
      errors+=chunk;
      if(!before&&errors.includes('"breakpoint"')){
        assert.deepEqual(paths,['/login'],'paused before the matching step');
        child.stdin.end(commands);
      }
    });
    const [code]=await once(child,'exit');
    return {code,errors};
  }
  const resumed=await session('v\nc\n');
  assert.equal(resumed.code,0,resumed.errors);
  assert.deepEqual(paths,['/login','/cart']);
  assert.match(resumed.errors,/"name":"token","type":"string"/);
  assert.doesNotMatch(resumed.errors,/private-value/);
  const stopped=await session('q\n');
  assert.notEqual(stopped.code,0);
  assert.deepEqual(paths,['/login']);
});

async function journey(t,body){
  const paths=[];
  const server=createServer((request,response)=>{paths.push(request.url);response.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const directory=await mkdtemp(join(tmpdir(),'mp-break-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'miniperf.yaml');
  await writeFile(file,body.replaceAll('ORIGIN','http://127.0.0.1:'+server.address().port));
  // stdin stays open: only a signal or an explicit command may end a pause.
  const start=(...args)=>{
    const child=spawn(process.execPath,[cli,'run',file,'--json',...args],{cwd:directory,stdio:['pipe','ignore','pipe']});
    t.after(()=>child.kill('SIGKILL'));
    const state={child,errors:'',exit:once(child,'exit')};
    state.paused=new Promise((done,failed)=>{
      child.stderr.on('data',chunk=>{state.errors+=chunk;if(state.errors.includes('"breakpoint"'))done();});
      child.on('exit',()=>failed(Error('Exited without pausing: '+state.errors)));
    });
    state.paused.catch(()=>{});
    return state;
  };
  return {paths,start};
}
const shop=`scenarios:
  shop:
    steps:
      - request: {url: ORIGIN/login}
      - id: cart
        request: {url: ORIGIN/cart}
      - id: pick
        if: true
        then:
          - request: {url: ORIGIN/inner}
      - id: again
        repeat: 1
        steps:
          - id: nested
            request: {url: ORIGIN/nested}
      - transaction: pay
        steps:
          - request: {url: ORIGIN/pay}
execution:
  - scenario: shop
    executor: http
`;

for(const signal of ['SIGINT','SIGTERM'])test(signal+' ends a paused run without another request',{timeout:30000},async t=>{
  const {paths,start}=await journey(t,shop);
  const run=start('--break','cart');
  await run.paused;
  run.child.kill(signal);
  const [code,killed]=await run.exit;
  assert.ok(killed===null&&code!==0,'exited by itself with a failure: '+code+' '+killed+' '+run.errors);
  assert.deepEqual(paths,['/login']);
});

for(const [name,value,message] of [
  ['an unknown id','carrt',/Unknown breakpoint carrt/],
  ['an unknown position','9',/Unknown breakpoint 9/],
  ['an if step','pick',/pick is an if, loop or transaction step/],
  ['a loop step','again',/again is an if, loop or transaction step/],
  ['a transaction position','5',/5 is an if, loop or transaction step/],
])test('--break rejects '+name+' before any request',{timeout:30000},async t=>{
  const {paths,start}=await journey(t,shop);
  const run=start('--break',value);
  const [code]=await run.exit;
  assert.notEqual(code,0);
  assert.match(run.errors,message);
  assert.deepEqual(paths,[]);
});

// feature: cliFlags/break
for(const value of ['nested','3.then.1','5.1'])test('--break pauses on the nested step '+value,{timeout:30000},async t=>{
  const {paths,start}=await journey(t,shop);
  const run=start('--break',value);
  await run.paused;
  run.child.stdin.end('c\n');
  assert.equal((await run.exit)[0],0,run.errors);
  assert.equal(paths.length,5);
});

// Bug: a pause offered no way to see the requests sent so far.
test('the network command lists request steps and masked browser addresses',{timeout:30000},async t=>{
  const {start}=await journey(t,shop);
  const run=start('--break','cart');
  await run.paused;
  run.child.stdin.end('n\nc\n');
  assert.equal((await run.exit)[0],0,run.errors);
  assert.deepEqual(JSON.parse(run.errors.split('\n').find(line=>line.startsWith('{"network"'))).network,
    [{step:'Step 1',status:'200'}]);
  const {breakpoints}=await import('../dist/journey/breakpoints.js');
  const {PassThrough}=await import('node:stream');
  const input=new PassThrough(),output=new PassThrough(),context=new EventEmitter();
  const pause=breakpoints(['1'],{json:false,signal:t.signal,abort(){},input,output});
  t.after(()=>pause.close());
  pause.opened({context:()=>context});
  context.emit('response',{url:()=>'https://user:pw@shop.test/orders/8f3a9c/items?key=private#x',status:()=>200,request:()=>({method:()=>'GET'})});
  context.emit('requestfailed',{url:()=>'data:text/plain,private',method:()=>'GET'});
  input.end('n\nc\n');
  await pause.beforeStep(0,undefined,'1',{},{});
  const text=String(output.read());
  assert.match(text,/GET https:\/\/shop\.test\/orders\/\*\/items 200\nGET data: failed/);
  assert.doesNotMatch(text,/private|pw@/);
});

test('the network command lists a request step in plain text and an empty list before any request',{timeout:30000},async t=>{
  const {breakpoints}=await import('../dist/journey/breakpoints.js');
  const {PassThrough}=await import('node:stream');
  const input=new PassThrough(),output=new PassThrough();
  const pause=breakpoints(['2'],{json:false,signal:t.signal,abort(){},input,output});
  t.after(()=>pause.close());
  input.end('n\nc\n');
  await pause.beforeStep(1,undefined,'2',{},{});
  assert.match(String(output.read()),/No requests\n$/);
  const second=new PassThrough(),shown=new PassThrough();
  const after=breakpoints(['2'],{json:false,signal:t.signal,abort(){},input:second,output:shown});
  t.after(()=>after.close());
  after.sample({sampleKind:'request',stepLabel:'Login',label:'ignored',responseCode:'200',outcome:'passed'});
  after.sample({sampleKind:'request',label:'Fetch',outcome:'failed'});
  second.end('n\nc\n');
  await after.beforeStep(1,undefined,'2',{},{});
  assert.match(String(shown.read()),/Login 200\nFetch failed\n/);
});

const one=`scenarios:
  shop:
    steps:
      - id: cart
        request: {url: ORIGIN/login}
`;
for(const [name,body,args,message=/Use --break with/] of [
  ['two rows of one user',one+'execution:\n  - {scenario: shop, executor: http}\n  - {scenario: shop, executor: http}\n',[]],
  ['two users',one+'execution:\n  - {scenario: shop, executor: http, concurrency: 2}\n',[]],
  ['a browser matrix',one.replace('    steps:','    browsers: [chrome, firefox]\n    steps:'),[]],
  ['a --browsers matrix',one,['--browsers','chrome,firefox']],
  ['a native driver',one+'execution:\n  - {scenario: shop, executor: http, driver: k6}\n',['--allow-generated'],/without debug/],
])test('--break rejects '+name+' with no requests',{timeout:30000},async t=>{
  const {paths,start}=await journey(t,body);
  const run=start('--break','cart',...args);
  const [code]=await run.exit;
  assert.notEqual(code,0);
  assert.match(run.errors,message);
  assert.deepEqual(paths,[]);
});

test('the help overlay runs the first matching command',()=>{
  class Input extends EventEmitter {isTTY=true;setRawMode(){} resume(){} pause(){}}
  class Output extends EventEmitter {isTTY=true;columns=100;rows=30;text='';write(value){this.text=value;return true;}}
  const input=new Input(),output=new Output();
  const ui=attachTerminal({aggregator:new ResultAggregator(),input,output});
  ui.refresh();
  input.emit('data',':time window\r');
  assert.match(output.text,/Latest second/);
  assert.doesNotMatch(output.text,/Keyboard help/);
  assert.match(output.text.split('\n')[0],/Latest second/);
  input.emit('data','?nothing like this\r');
  assert.doesNotMatch(output.text,/Keyboard help/);
  ui.dispose();
});
