// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {compileConfig} from '../dist/config.js';
import {convertJmx} from '../dist/converters/core.js';
import {jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const converter=fileURLToPath(new URL('../dist/converters/jmx2yaml.js',import.meta.url));
const plan=xml=>'<jmeterTestPlan version="1.2" properties="5.0"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Shop" enabled="true"><elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan><hashTree>'
  + '<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="shop" enabled="true"><stringProp name="ThreadGroup.num_threads">1</stringProp>'
  + '<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop" enabled="true"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp>'
  + '<stringProp name="ThreadGroup.ramp_time">0</stringProp></ThreadGroup><hashTree>'+xml+'</hashTree></hashTree></hashTree></jmeterTestPlan>';
const url='https://example.test/items';
const tree=(request,options)=>jmeterRequestTree({requests:[{url,method:'POST',...request}]},{},options);

test('HTTP handler preserves the secure scheme and validates form and file inputs before dispatch', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-bodies-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const options={projectDir:dir,fileSearchPaths:[join(dir,'inputs')]};
  await mkdir(join(dir,'inputs'));
  await writeFile(join(dir,'inputs','post.txt'),'hello');
  assert.match(tree({protocol:'https'}),/name="HTTPSampler.protocol">https</);
  assert.match(tree({protocol:'http'}),/name="HTTPSampler.protocol">https</);
  assert.match(tree({bodyFile:'post.txt'},options),/name="File.path">[^<]*inputs[/\\]post.txt</);
  assert.doesNotMatch(tree({bodyFile:'missing',body:''},options),/HTTPFileArg/);
  assert.throws(()=>tree({protocol:'https',url:'http://example.test'}),/protocol/);
  assert.throws(()=>tree({protocol:'mqtt'}),/protocol/);
  assert.doesNotMatch(tree({method:'GET',bodyFile:'post.txt'},options),/HTTPFileArg/);
  assert.throws(()=>tree({bodyFile:'missing'},options),/body-file/);
  assert.throws(()=>tree({bodyFile:'inputs'},options),/body-file/);
  assert.throws(()=>tree({bodyFile:'post.txt','body-file':'post.txt'},options),/not both/);
  assert.throws(()=>tree({body:{bad:['x']}}),/form/);
  assert.throws(()=>tree({body:{'':'x'}}),/form/);
});

test('YAML aliases work within branches without recasing literal form names',async()=>{
  const body={'body-file':'a',bodyFile:'b',extractBoundary:'c'};
  const read=(leaf,overrides=[])=>compileConfig(['case.yaml'],{overrides,readSource:async path=>({path,
    content:stringify({scenarios:{shop:{requests:[{if:true,then:[{url,...leaf}]}]}}})})});
  const result=await read({bodyFile:'unused',body,extractBoundary:{item:{left:'a',right:'b',matchNo:1}}},
    ['scenarios.shop.requests.0.then.0.body-file=replaced']);
  assert.deepEqual(result.config.scenarios.shop.requests[0].then[0],
    {url,body,'body-file':'replaced','extract-boundary':{item:{left:'a',right:'b','match-no':1}}});
  await assert.rejects(read({bodyFile:'one','body-file':'two'}),/not both/);
});

test('JMX uses Argument.name and refuses lossy form and upload conversions',()=>{
  const xml=tree({body:{item:'Pen & paper',count:2}});
  const read=source=>convertJmx(plan(source)).scenarios.shop.requests[0];
  assert.deepEqual(read(xml.replace('name="item"','name=""')).body,{item:'Pen & paper',count:'2'});
  assert.throws(()=>read(xml.replace('>count<','>item<')),/duplicate/i);
  assert.throws(()=>read(xml.replace('>count<','>0<')),/ordering/i);
  assert.throws(()=>read(xml.replace('</HTTPSamplerProxy>','<stringProp name="File.path">missing</stringProp></HTTPSamplerProxy>')),/file/i);
  assert.throws(()=>read(xml.replace('always_encode">true','always_encode">false')),/encod/i);
  assert.throws(()=>read(xml.replace('</HTTPSamplerProxy>','<elementProp elementType="HTTPFileArg"><stringProp name="File.path">x</stringProp></elementProp></HTTPSamplerProxy>')),/file/i);
});

test('real JMeter round trip sends the original file bytes, literal POST form and GET parameters',{
  skip:!process.env.MINIPERF_JMETER_PATH,timeout:75000,
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'jmeter-form-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'project');
  await mkdir(dir);
  const traffic=[];
  const server=createServer(async (req,res)=>{
    const parts=[];
    for await(const part of req)parts.push(part);
    traffic.push([req.url,req.method,req.headers['content-type']?.split(';')[0],Buffer.concat(parts)]);
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const bytes=Buffer.concat([Buffer.from([0,255,1,16]),Buffer.from('\r\n${marker}\n')]);
  const filename='upload & file.bin';
  await writeFile(join(dir,filename),bytes);
  const xml=jmeterRequestTree({requests:[
    {url:origin+'/form',method:'POST',protocol:'http',body:{'book title':'Café + A&B',empty:'',page:2}},
    {url:origin+'/query',method:'GET',body:{q:'red & blue'}},
    {url:origin+'/file',method:'POST','body-file':filename,headers:{'Content-Type':'application/octet-stream'}},
  ]},{},{projectDir:dir});
  const config=convertJmx(plan(xml));
  assert.equal(config.scenarios.shop.requests[2]['body-file'],join(dir,filename));
  const source=join(dir,'source.jmx');
  await writeFile(source,plan(xml));
  const run=async (tool,args,cwd=dir)=>promisify(execFile)(tool,args,{cwd,timeout:22000,env:{...process.env,HOME:root},signal:t.signal})
    .catch(error=>assert.fail(error.stdout+error.stderr+error.message));
  const expected=[
    ['/form','POST','application/x-www-form-urlencoded',Buffer.from('book+title=Caf%C3%A9+%2B+A%26B&empty=&page=2')],
    ['/query?q=red+%26+blue','GET',undefined,Buffer.alloc(0)],
    ['/file','POST','application/octet-stream',bytes],
  ];
  await run(process.env.MINIPERF_JMETER_PATH,['-n','-t',source,'-j',join(root,'reference.log')]);
  assert.deepEqual(traffic.splice(0),expected);
  await run(process.execPath,[converter,source,'-q','-o','converted.yaml']);
  const converted=join(dir,'converted.yaml');
  assert.match(await readFile(converted,'utf8'),/body-file:/);
  const launch=path=>run(process.execPath,[cli,'-n',path,'-o','settings.defaultExecutor=jmeter','-o','settings.artifactsDir='+join(root,'out')],root);
  await launch(converted);
  assert.deepEqual(traffic.splice(0),expected);
  // Project-relative camelCase paths must also work outside the project cwd.
  const file=config.scenarios.shop.requests[2];
  delete file['body-file'];
  file.bodyFile=filename;
  const camel=join(dir,'camel.yaml');
  await writeFile(camel,stringify(config));
  await launch(camel);
  assert.deepEqual(traffic,expected);
});
