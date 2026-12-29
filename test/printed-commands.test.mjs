// tier: e2e
import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {packCli} from '../scripts/cli-archive.mjs';

// A stranger who can only copy and paste: the packed code comes from a local registry under its real name, the home
// folder is empty and each printed command goes to a shell exactly as it was printed.
const windows=process.platform==='win32';
const name='@maxoperf/miniperf';
const running=new Set(),servers=[];
let root,env,origin,hits=0;

async function listen(handler){
  const server=createServer(handler);
  servers.push(server);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  return 'http://127.0.0.1:'+server.address().port;
}

function kill(child){
  try{
    if(windows)execFileSync('taskkill',['/pid',String(child.pid),'/t','/f'],{stdio:'ignore'});
    else process.kill(-child.pid,'SIGKILL');
  }catch{/* Already gone. */}
}

/** Run a line as typed. `until` stops a command as soon as it has shown that it started. */
function shell(line,cwd,{path=[],until}={}){
  // PowerShell reports only success or failure by itself, and nothing at all for a command that it cannot find.
  const [command,args]=windows
    ?['powershell',['-NoProfile','-ExecutionPolicy','Bypass','-Command','$global:LASTEXITCODE=127\n'+line+'\nexit $LASTEXITCODE']]
    :['/bin/sh',['-c',line]];
  return new Promise((done,fail)=>{
    const child=spawn(command,args,{cwd,detached:!windows,stdio:['ignore','pipe','pipe'],
      env:{...env,PATH:[...path,env.PATH].join(delimiter)}});
    running.add(child);
    let all='',started=false;
    const read=chunk=>{
      all+=chunk;
      if(until&&!started&&until.test(all)){started=true;kill(child);}
    };
    child.stdout.on('data',read);
    child.stderr.on('data',read);
    const timer=setTimeout(()=>kill(child),150000);
    child.on('error',fail);
    child.on('close',status=>{clearTimeout(timer);running.delete(child);done({status,started,all});});
  });
}

async function ok(line,cwd,options){
  const result=await shell(line,cwd,options);
  assert.equal(result.status,0,'$ '+line+'\n'+result.all);
  return result.all;
}

/** A command without a placeholder must start: the shell finds it and MiniPerf answers, whatever it decides. */
async function answers(command,cwd){
  const result=await shell(command,cwd);
  assert.ok(result.status<126&&/miniperf|secret|ai use/i.test(result.all),'$ '+command+'\nexit '+result.status+'\n'+result.all);
  assert.doesNotMatch(result.all,/command not found|: not found|is not recognized|could not determine executable/i,command);
  return result;
}

/** The command that a text shows between two fixed pieces of its sentence. */
function printed(output,before,after='$'){
  const found=output.match(new RegExp(before+'(.+?)'+after,'m'));
  assert.ok(found,'No command after "'+before+'" in:\n'+output);
  return found[1];
}

/** Every command in `commands` starts with `prefix`, and no hand-written one is left in the text. */
function starts(prefix,commands,output=''){
  for(const command of commands)assert.ok(command.startsWith(prefix+' '),'Expected "'+prefix+' ...", got: '+command);
  if(prefix.startsWith('npx @'))assert.doesNotMatch(output,/(?<![\w@/.-])miniperf (?:run|init|inspect|compile|ai|secret|ci|--)/);
}

function folder(label){
  const dir=join(root,label);
  mkdirSync(dir,{recursive:true});
  return dir;
}

/** Type the first command of README, then both commands that it prints. */
async function quickStart(typed,prefix,dir,options){
  const output=await ok(typed+' run '+origin+'/ --users 1 --duration 1s',dir,options);
  const again=printed(output,'Edit it and run: '),report=printed(output,'Report: ');
  const before=hits;
  await ok(again,dir,options);
  assert.ok(hits>before,'The second run sent no request');
  await ok(report,dir,options);
  const file=report.match(/--html (\S+)/)[1];
  assert.ok(existsSync(join(dir,file)),'No report file '+file);
  starts(prefix,[again,report],output);
}

before(async()=>{
  assert.ok(existsSync(new URL('../dist/cli.js',import.meta.url)),'Run npm run build first');
  // The space checks the quotes around printed paths.
  root=mkdtempSync(join(tmpdir(),'stranger '));
  const {archives:[archive],pkg}=await packCli(join(root,'pack'));
  const bytes=readFileSync(archive);
  const integrity='sha512-'+createHash('sha512').update(bytes).digest('base64');
  const file='/'+name+'/-/miniperf-'+pkg.version+'.tgz';
  const registry=await listen((req,res)=>{
    const path=decodeURIComponent(req.url);
    if(path==='/'+name){
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({name,'dist-tags':{latest:pkg.version},
        versions:{[pkg.version]:{...pkg,dist:{tarball:registry+file,integrity}}}}));
    }else if(path===file)res.end(bytes);
    // The SDK travels inside the archive. The bare name must never come from the public registry.
    else if(path==='/miniperf'||path.includes('miniperf-sdk'))res.writeHead(404).end();
    else res.writeHead(302,{location:'https://registry.npmjs.org'+req.url}).end();
  });
  origin=await listen((req,res)=>{
    hits++;
    res.writeHead(req.url==='/broken'?500:200,{'content-type':'application/json'}).end('{"id":"1"}');
  });

  // Only node, npm, npx and the system tools: no miniperf and no AI agent of this machine.
  let path;
  if(windows){
    const system=join(process.env.SystemRoot,'System32');
    path=[dirname(process.execPath),system,join(system,'WindowsPowerShell','v1.0')];
  }else{
    const bin=folder('bin');
    symlinkSync(process.execPath,join(bin,'node'));
    for(const tool of ['npm','npx'])symlinkSync(join(dirname(process.execPath),tool),join(bin,tool));
    path=[bin,'/usr/bin','/bin'];
  }
  const home=folder('home');
  env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>
    !/^(path|ci|npm_.*|github_.*|miniperf_.*|.*_api_key)$/i.test(key))),
  PATH:path.join(delimiter),HOME:home,USERPROFILE:home,XDG_CONFIG_HOME:join(home,'config'),
  APPDATA:join(home,'appdata'),LOCALAPPDATA:join(home,'localappdata'),
  npm_config_cache:join(root,'cache'),npm_config_userconfig:join(home,'npmrc'),
  npm_config_globalconfig:join(home,'global-npmrc'),npm_config_registry:registry,npm_config_yes:'true',
  npm_config_audit:'false',npm_config_fund:'false',npm_config_update_notifier:'false'};
  assert.notEqual((await shell('miniperf --version',home)).status,0,'A miniperf is already on the PATH');
},{timeout:120000});

after(()=>{
  running.forEach(kill);
  for(const server of servers){server.closeAllConnections();server.close();}
  if(root)rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
});

test('npx: both commands printed by a URL run work',{timeout:300000},async()=>{
  await quickStart('npx '+name,'npx '+name,folder('url'));
});

test('npx: the command printed by init works',{timeout:300000},async()=>{
  const dir=folder('init');
  const output=await ok('npx '+name+' init --url '+origin+'/',dir);
  const next=printed(output,'Next: ');
  await ok(next,dir);
  starts('npx '+name,[next],output);
});

test('npx: a failed run prints commands that work',{timeout:300000},async()=>{
  const dir=folder('failed');
  const output=(await shell('npx '+name+' run '+origin+'/broken --users 1 --duration 1s',dir)).all;
  const commands=['Edit it and run: ','Next: ','Report: '].map(label=>printed(output,label));
  // The first one is the run that fails again, with exit 3. A second run can be compared with the first.
  const again=await shell(commands[0],dir);
  assert.equal(again.status,3,again.all);
  commands.push(printed(again.all,'Compare with the run before: '));
  for(const command of commands.slice(1))await ok(command,dir);
  starts('npx '+name,commands,output+again.all);
});

test('npx: hints for a missing secret and a missing provider work',{timeout:300000},async()=>{
  const dir=folder('hints');
  const journey=step=>'version: 1\nbaseURL: '+origin+'\nscenarios:\n  a:\n    steps:\n      - '+step+'\n';
  writeFileSync(join(dir,'secret.yaml'),journey('request: {url: /, headers: {x: "${secret.TOKEN}"}}'));
  writeFileSync(join(dir,'english.yaml'),journey('click the buy button'));
  const secret=(await shell('npx '+name+' run secret.yaml',dir)).all;
  const run=(await shell('npx '+name+' run english.yaml',dir)).all;
  const compile=printed(run,'Compile first: ',', then commit');
  const provider=(await shell(compile,dir)).all;
  const commands=[printed(secret,'Run: '),compile,printed(provider,'Set one up once: ',' \\(or claude'),
    printed(provider,'or with a key: ',' \\(or anthropic')];
  starts('npx '+name,commands,secret+run+provider);
  // The last one holds the placeholder NAME. The others start, and MiniPerf answers each of them.
  for(const command of commands.slice(0,2))await answers(command,dir);
  // No agent is installed here, so the answer names the command that looks for one.
  const discover=printed((await answers(commands[2],dir)).all,'Installed agents: ');
  starts('npx '+name,[discover]);
  await ok(discover,dir);
});

test('npx: the commands in the short help start',{timeout:300000},async()=>{
  const dir=folder('help');
  const output=await ok('npx '+name+' --help',dir);
  const example=printed(output,'^Example: '),ci=printed(output,'^In CI: ');
  const ai=printed(output,'Change it: '),more=printed(output,'^More: ');
  starts('npx '+name,[example,ci,ai,more],output);
  // The example loads our public demo store. Stop it at its first line.
  const first=await shell(example,dir,{until:/Load test: /});
  assert.ok(first.started,'$ '+example+'\n'+first.all);
  await ok(more,dir);
  for(const command of [ci,ai])await answers(command,dir);
});

test('a global install prints the plain command',{timeout:300000},async()=>{
  const prefix=folder('global');
  await ok("npm install -g --prefix '"+prefix+"' "+name,folder('global-run'));
  await quickStart('miniperf','miniperf',folder('global-run'),{path:[windows?prefix:join(prefix,'bin')]});
});

test('a project dependency prints npx miniperf',{timeout:300000},async()=>{
  const dir=folder('project');
  writeFileSync(join(dir,'package.json'),'{"name":"shop","private":true}\n');
  await ok('npm install '+name,dir);
  await quickStart('npx miniperf','npx miniperf',dir);
});

test('in a clone of MiniPerf the printed command has @latest',{timeout:300000},async()=>{
  const dir=folder('clone');
  writeFileSync(join(dir,'package.json'),JSON.stringify({name,version:'0.0.0'})+'\n');
  await quickStart('npx '+name+'@latest','npx '+name+'@latest',dir);
});
