// From a staged checkout after npm run pack:cli. Optional installed binaries
// let an offline run reuse clean installs of the candidate and npm latest.
import assert from 'node:assert/strict';
import {execFileSync,spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {cpSync,existsSync,globSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {parse} from 'yaml';

const [out,candidateBin,publishedBin]=process.argv.slice(2);
const read=file=>readFileSync(file,'utf8');
const {version}=JSON.parse(read('package.json'));
const root=join(homedir(),'.cache/maxoperf/tmp');
mkdirSync(root,{recursive:true});
const files=execFileSync('git',['ls-files','-z','examples'],{encoding:'utf8'}).split('\0').filter(file=>file&&file!=='examples/.npmignore'&&!file.startsWith('examples/bench-corpus/'));
const books='examples/api/first-run/books.yaml';
const server='examples/api/journey/server.mjs';
const tmp=mkdtempSync(join(root,'miniperf-docs-'));
const env={PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,LANG:'C.UTF-8'};
function installed(folder,pkg,binary){
  if(binary)return resolve(binary);
  const cwd=join(tmp,folder);
  mkdirSync(cwd);
  execFileSync('npm',['install','--prefix',cwd,'--ignore-scripts','--no-fund','--no-audit',pkg],{cwd,env,timeout:120000});
  return join(cwd,'node_modules/.bin/miniperf');
}
function verifyFiles(folder){
  for(const name of files){
    const path=join(folder,name);
    assert.ok(existsSync(path),'Missing '+path);
    assert.ok(readFileSync(path).equals(readFileSync(name)),path+' differs from Git workspace');
  }
}
function verifyExampleTests(installedRoot,zip){
  const run=(cwd,file,expected)=>{
    const result=spawnSync(process.execPath,['--test','--test-reporter=tap',file],{cwd,env,encoding:'utf8',timeout:120000});
    if(result.error)throw result.error;
    assert.equal(result.status,0,file+'\n'+result.stderr+'\n'+result.stdout);
    assert.match(result.stdout,expected);
  };
  // Exercise the previously published command against the actual npm contents.
  run(installedRoot,'examples/reader-plugin/verify.test.mjs',/ok \d+ - reader acme:csv: rejects a malformed fixture/);
  // The guide copies only this directory. Expose the installed candidate as its local dependency.
  const lab=join(tmp,'stock-lab');
  cpSync(join(zip,'examples/extensions/extension'),lab,{recursive:true});
  mkdirSync(join(lab,'node_modules/@maxoperf'),{recursive:true});
  symlinkSync(installedRoot,join(lab,'node_modules/@maxoperf/miniperf'),'junction');
  run(lab,'verify.test.mjs',/ok \d+ - the documented guard overlay loads through the CLI/);
}
function verifyInstructions(file){
  const text=read(file);
  for(const snippet of ['node '+server,'miniperf run '+books+' --json','"completed":1,"failed":0','401','X-Reader','17','Ctrl+C']){
    assert.ok(text.includes(snippet),file+' missing '+snippet);
  }
}
function verifyGitDestinations(git,readme,destinations){
  const links=[...readme.matchAll(/\[([^\]]+)\]\(https:\/\/github\.com\/MaxoPerf\/miniperf\/blob\/main\/([^)#]+)\)/g)]
    .filter(([,label])=>destinations.includes(label));
  assert.deepEqual(links.map(([,label])=>label),destinations);
  for(const [,,name] of links){
    const path=join(git,name);
    for(const [,href] of read(path).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)){
      if(!href.includes(':'))assert.ok(existsSync(join(dirname(path),href)),name+' → '+href);
    }
  }
}
function inspectFailure(cwd,cli){
  // The reader has a terminal on both streams. Only the documented redirection selects JSON.
  const inspect='inspect failed --tier=request --filter=failed_assertion > failed.json';
  const display="JSON.stringify(require('./failed.json').summary)";
  const guide=read(join(out,'library/guide-first-api.md'));
  assert.ok(guide.includes('miniperf run '+books+' --json --output failed'));
  assert.ok(guide.includes('miniperf '+inspect+'\nnode -p "'+display+'"'));
  execFileSync('python3',['-c',[
    'import pty,subprocess,sys',
    'master,terminal=pty.openpty()',
    'subprocess.run(sys.argv[1:],stdin=terminal,stdout=terminal,check=True,timeout=15)'
  ].join('\n'),'sh','-c','exec "$1" '+inspect,'inspect',cli],{cwd,env,timeout:20000});
  const summary=JSON.parse(execFileSync(process.execPath,['-p',display],{cwd,env,timeout:5000}));
  assert.equal(summary.count,1);
  assert.deepEqual(summary.responseCodes,{'401':1});
}
async function exercise(cwd,cli,advanced){
  const run=(args,expected=0)=>{
    const result=spawnSync(cli,args.split(' '),{cwd,env,encoding:'utf8',timeout:45000});
    if(result.error)throw result.error;
    assert.equal(result.status,expected,args+'\n'+result.stderr+'\n'+result.stdout);
    return result.stdout;
  };
  const pass=()=>{
    const result=JSON.parse(run('run '+books+' --json'));
    assert.equal(result.completed,1);
    assert.equal(result.failed,0);
  };
  const path=join(cwd,books);
  const text=read(path);
  const yaml=parse(text);
  assert.deepEqual(Object.values(yaml.scenarios).map(s=>s.steps),[[{request:{
    url:'http://127.0.0.1:41417/api/books',status:200,
    assertJsonpath:[{jsonpath:'$.books[0].id',expectedValue:17}]
  }}]]);
  const child=spawn(process.execPath,[server],{cwd,env,stdio:['ignore','pipe','inherit']});
  const exit=once(child,'exit');
  try{
    const ready=once(child.stdout,'data',{signal:AbortSignal.timeout(5000)});
    const message=await Promise.race([ready,exit]);
    assert.match(String(message[0]),/Library ready at http:\/\/127\.0\.0\.1:41417/);
    const start=performance.now();
    pass();
    const results=join(dirname(path),'.miniperf/results');
    const errors=()=>globSync('*/maxoperf-errors.ldjson',{cwd:results});
    const before=new Set(errors());
    try{
      writeFileSync(path,text.replace(/^headers:\r?\n\s+X-Reader:.*$/m,''));
      run('run '+books+' --json',1);
      const failures=errors().filter(name=>!before.has(name));
      assert.equal(failures.length,1);
      assert.ok(read(join(results,failures[0])).trim().split('\n').map(JSON.parse).some(row=>
        row.sample_kind==='request'&&row.responseCode==='401'&&row.success===false));
      run('run '+books+' --json --output failed',1);
      inspectFailure(cwd,cli);
    }finally{writeFileSync(path,text)}
    pass();
    console.log(cwd,run('--version').trim(),'pass → 401 → pass',Math.round(performance.now()-start),'ms');
    if(advanced){
      assert.ok(run('run --help').includes('examples/api/journey/retry.yaml'));
      for(const folder of ['examples/journey','examples/api/journey']){
        const source=folder+'/miniperf.yaml';
        run('compile '+source);
        const result=JSON.parse(run('run '+source+' --frozen --trust-tools --json'));
        assert.equal(result.completed,1);
        assert.equal(result.failed,0);
      }
      for(const folder of ['examples/checkout','examples/performance/checkout']){
        run('-n '+folder+'/run.yml',3);
      }
    }
  }finally{
    child.kill();
    await exit;
  }
}
try{
  const git=join(tmp,'git'),zip=join(tmp,'zip');
  execFileSync('git',['checkout-index','--all','--prefix='+git+'/']);
  // Only unpack entries identical to tracked files. Reject extras before running any code.
  execFileSync('python3',['-c',[
    'import pathlib,sys,zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as archive:',
    ' for name in archive.namelist():',
    '  file=pathlib.Path(name)',
    '  assert not file.is_absolute() and ".." not in file.parts and file.parts[0]=="examples",name',
    '  assert archive.read(name)==file.read_bytes(),name',
    ' archive.extractall(sys.argv[2])'
  ].join('\n'),join(out,'assets/miniperf-examples.zip'),zip]);
  verifyFiles(git);
  verifyFiles(zip);
  verifyInstructions(join(git,'README.md'));
  const readme=read(join(git,'README.md'));
  const destinations=['Get started','Guides','Reference','Examples','Integrations'];
  verifyGitDestinations(git,readme,destinations);
  assert.ok(readme.includes('hero.gif')&&readme.includes('hero.png')&&readme.includes('hero.mp4'));
  assert.ok(readme.includes('site/guides/extending.md'));
  assert.ok(!readme.includes('assets/miniperf-examples.zip'),'README depends on the new Pages ZIP');
  for(const [,file] of readme.matchAll(/https:\/\/(?:github.com\/MaxoPerf\/miniperf\/blob|raw.githubusercontent.com\/MaxoPerf\/miniperf)\/main\/([^\s"'<>#)]+)/g)){
    assert.ok(existsSync(join(git,file)),file);
  }
  const lesson=join(out,'library/guide-first-api.md');
  verifyInstructions(lesson);
  assert.ok(read(lesson).includes(read(books)),'Tutorial YAML differs from the runnable example');
  const summary='{"users":1,"completed":1,"failed":0,"directory":"…"}';
  assert.ok(readme.includes(summary)&&read(lesson).includes(summary));
  for(const file of ['signal/playground.html','assets/flows/browse.json','assets/flows/sign-in.json']){
    const text=read(join(out,file));
    const commands=file.endsWith('.json')?JSON.parse(text).commands:text;
    const paths=commands.match(/examples\/[\w./-]+\.(?:mjs|yaml)/g);
    assert.ok(paths?.length>=2,file);
    for(const path of paths){
      assert.match(path,/^examples\/(?:api\/journey|performance\/api-load)\//);
      assert.ok(files.includes(path),path);
    }
  }
  const candidate=installed('candidate',resolve('release/maxoperf-miniperf-'+version+'.tgz'),candidateBin);
  const published=installed('latest','@maxoperf/miniperf@latest',publishedBin);
  const installedRoot=resolve(dirname(candidate),'../@maxoperf/miniperf');
  verifyFiles(installedRoot);
  verifyExampleTests(installedRoot,zip);
  verifyInstructions(join(installedRoot,'README.md'));
  assert.equal(read(join(installedRoot,'README.md')),read(join(git,'README.md')));
  await exercise(git,published,false);
  await exercise(zip,candidate,true);
  const packed=join(tmp,'packed');
  cpSync(join(installedRoot,'examples'),join(packed,'examples'),{recursive:true});
  await exercise(packed,candidate,true);
}finally{
  rmSync(tmp,{recursive:true,force:true});
}
