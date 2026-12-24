// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createTools} from '../dist/journey/tools.js';

const run=promisify(execFile);
const sha=value=>createHash('sha256').update(value).digest('hex');

async function workspace(t){
  const cwd=await mkdtemp(resolve('.library-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const project=join(cwd,'project');
  await mkdir(project);
  await writeFile(join(project,'miniperf.yaml'),'scenarios: {}\n');
  const cli=async(args,env={})=>(await run(process.execPath,[resolve('dist/cli.js'),'project','add-library',...args],
    {cwd:project,timeout:30000,env:{...process.env,MAXOPERF_API_KEY:'',...env}})).stdout;
  return {cwd,project,cli};
}
async function repository(cwd){
  const repo=join(cwd,'repo');
  await mkdir(join(repo,'pages'),{recursive:true});
  const git=async(...args)=>(await run('git',['-C',repo,'-c','user.name=fixture','-c','user.email=fixture@example.test',...args])).stdout.trim();
  await run('git',['init','-q',repo]);
  await writeFile(join(repo,'pages','login.mjs'),"import {greet} from './greet.mjs';\nexport const login=({user})=>greet(user);\n");
  await writeFile(join(repo,'pages','greet.mjs'),"export const greet=user=>'hello '+user;\n");
  await writeFile(join(repo,'pages','.env'),'SECRET=1\n');
  await writeFile(join(repo,'outside.mjs'),'export const no=1;\n');
  await git('add','-A');
  await git('commit','-qm','one');
  return {repo,git,url:'file://'+repo,commit:await git('rev-parse','HEAD')};
}

// feature: cliFlags/commit
test('a Git library is reviewed, vendored at its pinned commit and runs as an ordinary tool',async t=>{
  const {cwd,project,cli}=await workspace(t);
  const {url,commit,repo,git}=await repository(cwd);
  const select=['auth','--git',url,'--commit',commit,'--path','pages','--json'];
  const preview=JSON.parse(await cli(select));
  assert.equal(preview.applied,false);
  assert.deepEqual(preview.files.map(f=>f.path),['greet.mjs','login.mjs']);
  await assert.rejects(stat(join(project,'libraries')),{code:'ENOENT'});

  // A moving branch never changes what the pinned commit installs.
  await writeFile(join(repo,'pages','greet.mjs'),"export const greet=()=>'changed';\n");
  await git('commit','-qam','two');
  const applied=JSON.parse(await cli([...select,'--apply','--revision',preview.revision]));
  assert.equal(applied.applied,true);
  const record=JSON.parse(await readFile(join(project,'libraries','auth','library.json'),'utf8'));
  assert.equal(record.commit,commit);

  const tools=createTools({tools:{auth:'libraries/auth/login.mjs'}},project,AbortSignal.timeout(10000));
  t.after(()=>tools.close());
  assert.equal(await tools.call('auth.login',{user:'ada'},{}),'hello ada');

  // An existing library is never overwritten.
  await assert.rejects(cli([...select,'--apply','--revision',preview.revision]),/already exists/);
});

// feature: cliFlags/path
test('library sources must be pinned, safe and match the reviewed revision',async t=>{
  const {cwd,project,cli}=await workspace(t);
  const {url,commit,repo,git}=await repository(cwd);
  for(const bad of [
    ['auth','--git',url,'--commit','main'],
    ['auth','--git','ext::sh -c true','--commit',commit],
    ['auth','--git','https://user:hunter2@example.test/x.git','--commit',commit],
    ['auth','--git','--upload-pack=true','--commit',commit],
    ['../auth','--git',url,'--commit',commit],
    ['auth','--git',url,'--commit',commit,'--path','../outside'],
    ['auth','--git',url,'--commit',commit,'--apply'],
    ['auth','--git',url,'--commit',commit,'--apply','--revision','0'.repeat(64)],
  ]) await assert.rejects(cli(bad),error=>!error.stderr.includes('hunter2'),bad.join(' '));
  await symlink('/etc/hostname',join(repo,'pages','link.mjs'));
  await git('add','-A');
  await git('commit','-qm','link');
  await assert.rejects(cli(['auth','--git',url,'--commit',await git('rev-parse','HEAD'),'--path','pages']),/link or submodule/);
  await assert.rejects(stat(join(project,'libraries')),{code:'ENOENT'});
});

// feature: cliFlags/library
test('a workspace library is downloaded from MaxoPerf with hash checks',async t=>{
  const {project,cli}=await workspace(t);
  const body="export const login=()=>'from workspace';\n";
  const seen=[];
  let digest=sha(body);
  const server=createServer((req,res)=>{
    seen.push({url:req.url,authorization:req.headers.authorization,account:req.headers['x-account-id']});
    const reply=value=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
    if(req.url.startsWith('/v1/libraries?'))return reply({libraries:[{libraryId:'lib-0123456789',name:'auth',latestVersion:3}]});
    reply({version:3,files:[{path:'login.mjs',sha256:digest,contentBase64:Buffer.from(body).toString('base64')}]});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const env={MAXOPERF_API_URL:'http://127.0.0.1:'+server.address().port,MAXOPERF_API_KEY:'mpak_fixture',MAXOPERF_ACCOUNT_ID:'acn-0123456789'};
  const preview=JSON.parse(await cli(['auth','--library','auth','--json'],env));
  assert.equal(preview.version,3);
  await cli(['auth','--library','auth@3','--apply','--revision',preview.revision,'--json'],env);
  assert.equal(await readFile(join(project,'libraries','auth','login.mjs'),'utf8'),body);
  assert.ok(seen.every(r=>r.authorization==='Bearer mpak_fixture'&&r.account==='acn-0123456789'));
  assert.ok(seen.some(r=>r.url==='/v1/libraries/lib-0123456789/versions/3/files'));
  digest='0'.repeat(64);
  await assert.rejects(cli(['other','--library','auth','--json'],env),/invalid library/);
  await assert.rejects(cli(['other','--library','auth'],{...env,MAXOPERF_API_KEY:''}),/MAXOPERF_API_KEY/);
});

// feature: cliFlags/git
test('Git URLs cannot carry a token or query into the project record',async t=>{
  const {project,cli}=await workspace(t);
  const commit='0'.repeat(40);
  for(const url of ['https://ghp_SECRET@example.invalid/x.git','https://user:SECRET@example.invalid/x.git',
    'https://example.invalid/x.git?token=SECRET','https://example.invalid/x.git#SECRET','file:///tmp/x?SECRET',
    'ssh://git:SECRET@example.invalid/x.git','https://SECRET\\@example.invalid/x.git'])
    await assert.rejects(cli(['auth','--git',url,'--commit',commit]),
      error=>/without credentials/.test(error.stderr)&&!(error.stderr+error.stdout).includes('SECRET'),url);
  // An SSH account name is not a credential.
  for(const url of ['ssh://git@example.invalid/x.git','git@example.invalid:x.git'])
    await assert.rejects(cli(['auth','--git',url,'--commit',commit],{GIT_SSH_COMMAND:'false'}),/Cannot fetch/,url);
  await assert.rejects(stat(join(project,'libraries')),{code:'ENOENT'});
});
