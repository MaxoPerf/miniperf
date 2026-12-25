// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {chmod, copyFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {nativeToolManifests} from '../dist/native-tools.js';
import {functionalCommand, resolveFunctionalTool} from '../dist/prerequisites/functional.js';
import {createBuiltinService, ToolCheckComplete} from '../dist/services.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const k6='vendor.modules.k6.K6Executor';
const newman='vendor.modules.javascript.NewmanExecutor';

async function project(t) {
  const dir=await mkdtemp(join(tmpdir(),'install-aliases-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

// A shebang script cannot run on Windows. A copy of Node is a native k6 stand-in on every platform:
// the preload answers only when the running binary is one of the copies and was asked for `version`.
async function k6Probes(t,dir,banners) {
  const suffix=process.platform==='win32'?'.exe':'';
  const paths={};
  for(const name of Object.keys(banners)) {
    paths[name]=join(dir,name+suffix);
    await copyFile(process.execPath,paths[name]);
    await chmod(paths[name],0o755);
  }
  const preload=join(dir,'probe.cjs');
  await writeFile(preload,`const {basename}=require('node:path');
const banner=${JSON.stringify(banners)}[basename(process.execPath).replace(/\\.exe$/i,'')];
if(banner) { console.log(banner); process.exit(process.argv.length===2 && basename(process.argv[1])==='version' ? 0 : 7); }
`);
  const before=process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS=`${before??''} --require ${JSON.stringify(preload.replaceAll('\\','/'))}`;
  t.after(()=>{if(before===undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS=before;});
  return paths;
}

// Newman is a JavaScript entrypoint: Windows runs it through Node, other platforms through its shebang.
const newmanProbe=(dir,file,version)=>writeFile(join(dir,file),`#!${process.execPath}
if(process.argv[2]!=='--version') process.exit(7);
console.log('${version}');
`,{mode:0o700});

// Node cannot stand in for Vegeta because it rejects `-version`. Use the pinned release when the
// fixtures provide it, and a shell script otherwise.
const vegetaBinary=process.env.MINIPERF_NATIVE_VEGETA_BINARY;
const vegetaVersion=vegetaBinary ? nativeToolManifests[`vegeta:${process.platform}:${process.arch}`]?.version ?? '12.13.0' : '12.13.0';
async function vegetaProbe(dir,file) {
  const path=join(dir,file+(process.platform==='win32'?'.exe':''));
  if(vegetaBinary) await copyFile(vegetaBinary,path);
  else await writeFile(path,`#!/bin/sh
[ "$#" = 1 ] && [ "$1" = "-version" ] || exit 7
echo "Version: v${vegetaVersion}"
`);
  await chmod(path,0o755);
  return './'+basename(path);
}

test('install-tools checks each selected alias with its own executable and reports its authored ID',async t=>{
  const dir=await project(t);
  const {primary,secondary}=await k6Probes(t,dir,{primary:'k6 v0.54.0',secondary:'k6 v0.56.0'});
  await newmanProbe(dir,'collection.cjs','6.2.1');
  const config={
    settings:{artifactsDir:join(dir,'out')},
    modules:{
      k6:{path:join(dir,'not-selected')},
      first:{class:k6,path:primary},
      second:{class:k6,path:secondary},
      postman:{class:newman,command:'./collection.cjs'},
      ignored:{class:k6,path:join(dir,'excluded')},
      'install-checker':{include:'first, second, postman, ignored, first',exclude:['ignored'],offline:true},
    },
  };
  const path=join(dir,'install.json');
  await writeFile(path,JSON.stringify(config));
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[cli,'-install-tools',path],{
    cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:90000,
  }).catch(error=>{throw Error(error.stdout+error.stderr,{cause:error});});
  const log=stdout+stderr;
  assert.equal(log.match(/first: 0\.54\.0 \(configured\)/g)?.length,1);
  assert.match(log,/second: 0\.56\.0 \(configured\)/);
  assert.match(log,/postman: 6\.2\.1 \(configured\)/);
  assert.doesNotMatch(log,/(?:k6|ignored): /);
});

test('install-checker reports unknown names, aliases and plugin failures together without rewriting plugin config',async t=>{
  const dir=await project(t);
  const plugin={class:'project-helper',version:'1'};
  const installed=[];
  const settings={
    broken:{class:k6,path:123},
    conflicting:{class:newman,command:'other',path:'also-set'},
    'fixture:helper':plugin,
  };
  const checker=createBuiltinService('install-checker',{},{
    projectDir:dir,output:assert.fail,toolSettings:settings,
    moduleSettings:{include:['unknown','broken','conflicting','fixture:helper','ignored'],exclude:'ignored',offline:true},
    installers:new Map([['fixture:helper',{install(config,ctx){
      installed.push([config,ctx.provenance.path,ctx.offline]);
      throw Error('installer failed');
    }}]]),
  });
  await assert.rejects(checker.prepare({signal:t.signal}),error=>{
    assert.match(error.message,/Tool checks failed: unknown/);
    assert.match(error.message,/broken \(.*path must be a string/);
    assert.match(error.message,/conflicting \(Specify either command or path/);
    assert.match(error.message,/fixture:helper \(installer failed\)/);
    assert.doesNotMatch(error.message,/ignored/);
    return true;
  });
  assert.deepEqual(installed,[[{class:'project-helper',version:'1'},'modules.fixture:helper',true]]);
  assert.equal(settings.broken.class,k6);
});

test('install-checker resolves project-relative Vegeta and excludes aliases by configured name',{
  skip:process.platform==='win32' && !vegetaBinary && 'Requires native vegeta',
},async t=>{
  const dir=await project(t);
  const vegeta=await vegetaProbe(dir,'local-vegeta');
  const output=[];
  const options={projectDir:dir,output:line=>output.push(line),
    moduleSettings:{include:'vegeta, ignored',exclude:'ignored',offline:true},
    toolSettings:{vegeta:{path:vegeta},ignored:{class:k6,path:123}}};
  const check=()=>createBuiltinService('install-checker',{},options).prepare({signal:t.signal});
  await assert.rejects(check(),ToolCheckComplete);
  assert.deepEqual(output,[`vegeta: ${vegetaVersion} (configured)`]);
  options.moduleSettings.exclude='vegeta,ignored';
  await assert.rejects(check(),/No tool checks selected/);
});

test('unfiltered checks include aliases once and honor names remapped to other classes',async t=>{
  const dir=await project(t);
  const {'k6-alias':path}=await k6Probes(t,dir,{'k6-alias':'k6 v0.54.0'});
  await newmanProbe(dir,'alternate.cjs','6.2.1');
  const output=[];
  const options={projectDir:dir,output:line=>output.push(line),
    moduleSettings:{offline:true,exclude:['java','jmeter','vegeta','mocha','newman','pytest','robot','molotov','locust']},
    toolSettings:{k6:{class:newman,command:'./alternate.cjs'},alternate:{class:k6,path}}};
  const check=()=>createBuiltinService('install-checker',{},options).prepare({signal:t.signal});
  await assert.rejects(check(),ToolCheckComplete);
  assert.deepEqual(output,['k6: 6.2.1 (configured)','alternate: 0.54.0 (configured)']);
  options.toolSettings.k6={class:'vendor.modules.monitoring.Monitoring',path};
  options.moduleSettings.include=['k6'];
  await assert.rejects(check(),/Tool checks failed: k6$/);
});

test('a configured k6 alias uses the same binary for prewarm and the first request', {
  timeout:30000, skip:!process.env.MINIPERF_NATIVE_K6_BINARY && 'Requires native k6',
},async t=>{
  const dir=await project(t);
  const hits=[];
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const config={
    modules:{
      'install-checker':{include:['load'],offline:true},
      load:{class:k6,path:process.env.MINIPERF_NATIVE_K6_BINARY,downloadsDisabled:true},
    },
    execution:[{executor:'load',scenario:'shop',iterations:1}],
    scenarios:{shop:{requests:['http://127.0.0.1:'+server.address().port+'/catalog']}},
  };
  await writeFile(join(dir,'case.yaml'),JSON.stringify(config));
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args,'case.yaml'],{
    cwd:dir,signal:t.signal,env:{...process.env,MINIPERF_K6_PATH:join(dir,'not-the-alias')},
  });
  const result=await run('--install-tools');
  assert.match(result.stdout+result.stderr,/load: .*\(configured\)/);
  assert.deepEqual(hits,[]);
  await run();
  assert.deepEqual(hits,['/catalog']);
});

test('Windows runs a configured Newman or Mocha JavaScript entrypoint through Node',t=>{
  const platform=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...platform,value:'win32'});
  t.after(()=>Object.defineProperty(process,'platform',platform));
  const script=join(tmpdir(),'collection.cjs');
  for(const tool of ['newman','mocha']) {
    const {file,args}=functionalCommand(tool,script,['--version']);
    assert.deepEqual({file,args},{file:process.execPath,args:[script,'--version']});
  }
  const {file,args}=functionalCommand('pytest',script,['--version']);
  assert.deepEqual({file,args},{file:script,args:['--version']});
});

test('Windows discovers an npm-installed Newman or Mocha NAME.cmd shim on PATH',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'npm-shim-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const platform=Object.getOwnPropertyDescriptor(process,'platform'), path=process.env.PATH;
  t.after(()=>{Object.defineProperty(process,'platform',platform);process.env.PATH=path;});
  Object.defineProperty(process,'platform',{...platform,value:'win32'});
  process.env.PATH=dir;
  for(const tool of ['newman','mocha']) {
    const target=join(dir,'node_modules',tool,'bin',tool+'.js');
    await mkdir(join(dir,'node_modules',tool,'bin'),{recursive:true});
    await writeFile(target,"console.log('9.8.7')");
    await writeFile(join(dir,tool+'.cmd'),'@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\'+tool+'\\bin\\'+tool+'.js" %*\r\n');
    assert.deepEqual(await resolveFunctionalTool(tool,{'downloads-disabled':true},dir,t.signal,dir),
      {source:'path',path:target,version:'9.8.7'});
  }
});
