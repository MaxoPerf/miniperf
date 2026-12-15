import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {createBuiltinService, ToolCheckComplete} from '../dist/services.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const k6='vendor.modules.k6.K6Executor';
const newman='vendor.modules.javascript.NewmanExecutor';
const posix={skip:process.platform==='win32' && 'Executable fixtures use POSIX shell'};

async function project(t) {
  const dir=await mkdtemp(join(tmpdir(),'install-aliases-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

async function probe(dir,file,argument,banner) {
  const path=join(dir,file);
  await writeFile(path,`#!/bin/sh
[ "$#" = 1 ] && [ "$1" = "${argument}" ] || exit 7
echo "${banner}"
`,{mode:0o700});
  return path;
}

test('install-tools checks each selected alias with its own executable and reports its authored ID',posix,async t=>{
  const dir=await project(t);
  const primary=await probe(dir,'primary','version','k6 v0.54.0');
  const secondary=await probe(dir,'secondary','version','k6 v0.56.0');
  await probe(dir,'collection','--version','6.2.1');
  const config={
    settings:{artifactsDir:join(dir,'out')},
    modules:{
      k6:{path:join(dir,'not-selected')},
      first:{class:k6,path:primary},
      second:{class:k6,path:secondary},
      postman:{class:newman,command:'./collection'},
      ignored:{class:k6,path:join(dir,'excluded')},
      'install-checker':{include:'first, second, postman, ignored, first',exclude:['ignored'],offline:true},
    },
  };
  const path=join(dir,'install.json');
  await writeFile(path,JSON.stringify(config));
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[cli,'-install-tools',path],{
    cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:15000,
  }).catch(error=>{throw Error(error.stdout+error.stderr,{cause:error});});
  const log=stdout+stderr;
  assert.equal(log.match(/first: 0\.54\.0 \(configured\)/g)?.length,1);
  assert.match(log,/second: 0\.56\.0 \(configured\)/);
  assert.match(log,/postman: 6\.2\.1 \(configured\)/);
  assert.doesNotMatch(log,/(?:k6|ignored): /);
});

// feature: pluginContributions/installers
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

test('install-checker resolves project-relative Vegeta and excludes aliases by configured name',posix,async t=>{
  const dir=await project(t);
  await probe(dir,'local-vegeta','-version','Version: v12.13.0');
  const output=[];
  const options={projectDir:dir,output:line=>output.push(line),
    moduleSettings:{include:'vegeta, ignored',exclude:'ignored',offline:true},
    toolSettings:{vegeta:{path:'./local-vegeta'},ignored:{class:k6,path:123}}};
  const check=()=>createBuiltinService('install-checker',{},options).prepare({signal:t.signal});
  await assert.rejects(check(),ToolCheckComplete);
  assert.deepEqual(output,['vegeta: 12.13.0 (configured)']);
  options.moduleSettings.exclude='vegeta,ignored';
  await assert.rejects(check(),/No tool checks selected/);
});

test('unfiltered checks include aliases once and honor names remapped to other classes',posix,async t=>{
  const dir=await project(t);
  const path=await probe(dir,'k6-alias','version','k6 v0.54.0');
  await probe(dir,'alternate','--version','6.2.1');
  const output=[];
  const options={projectDir:dir,output:line=>output.push(line),
    moduleSettings:{offline:true,exclude:['java','jmeter','vegeta','mocha','newman','pytest','robot','molotov','locust']},
    toolSettings:{k6:{class:newman,command:'./alternate'},alternate:{class:k6,path}}};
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
