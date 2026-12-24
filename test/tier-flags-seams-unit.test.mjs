// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {PassThrough} from 'node:stream';
import {parseConnectOptions} from '../dist/connect.js';
import {ciCommand,selectCiFiles} from '../dist/journey/ci.js';
import {journeyCommand} from '../dist/journey/cli.js';
import {gitSource} from '../dist/journey/libraries.js';
import {terminalQuestions} from '../dist/journey/questions.js';
import {parseRecordOptions} from '../dist/journey/record.js';

const missing=(flag,code='ERR_PARSE_ARGS_INVALID_OPTION_VALUE')=>({code,message:`Option '${flag} <value>' argument missing`});

// feature: cliFlags/allow cliFlags/publish cliFlags/publish-token cliFlags/register cliFlags/run cliFlags/token-dir cliFlags/ttl
test('connect turns its options into the session that it opens',t=>{
  Object.assign(process.env,{SEAM_SHOP:'shop-token',SEAM_API:'api-token'});
  delete process.env.SEAM_UNSET;
  t.after(()=>{delete process.env.SEAM_SHOP;delete process.env.SEAM_API;});
  const allow=['--allow','shop'],run='run-0123456789';
  const base={file:resolve('connect.yaml'),allow:['shop'],publish:undefined,publishTokens:{},ttlMs:1800000,tokenDir:'.miniperf/connect',managedRun:false};
  for(const [args,change] of [
    [[],{}],
    [['other.yaml','--allow','api'],{file:resolve('other.yaml'),allow:['shop','api']}],
    [['--publish','shop','--publish','api'],{publish:['shop','api']}],
    [['--publish-token','shop=SEAM_SHOP','--publish-token','api=SEAM_API'],{publishTokens:{shop:'shop-token',api:'api-token'}}],
    [['--ttl','1s'],{ttlMs:1000}],
    [['--ttl','10m'],{ttlMs:600000}],
    [['--ttl','8h'],{ttlMs:28800000}],
    [['--token-dir','keys'],{tokenDir:'keys'}],
    [['--register','--run',run],{managedRun:true}],
  ])assert.deepEqual(parseConnectOptions([...allow,...args]).bridge,{...base,...change},args.join(' '));
  const registration=(...args)=>{const {v}=parseConnectOptions([...allow,...args]);return [v.register,v.run];};
  assert.deepEqual(registration(),[undefined,undefined]);
  assert.deepEqual(registration('--register'),[true,undefined]);
  assert.deepEqual(registration('--register','--run',run),[true,run]);
  assert.equal(parseConnectOptions([]).bridge,undefined,'without --allow it is a preview');

  const refused=(args,message)=>assert.throws(()=>parseConnectOptions(args),{name:'CliArgumentError',message},args.join(' '));
  for(const args of [['--publish','shop'],['--publish-token','shop=SEAM_SHOP'],['--ttl','10m'],['--token-dir','keys'],['--register'],['--run',run]])
    refused(args,'Consent to each capability with --allow NAME.');
  for(const ttl of ['0s','9h','10','soon'])refused([...allow,'--ttl',ttl],'--ttl must be between 1s and 8h, such as 10m');
  for(const pairs of [['shop'],['shop=SEAM_UNSET'],['shop=SEAM_SHOP=x'],['shop=SEAM_SHOP','shop=SEAM_API']])
    refused([...allow,...pairs.flatMap(pair=>['--publish-token',pair])],
      '--publish-token requires one NAME=ENV with a set environment variable per capability');
  refused([...allow,'--run',run],'--run requires --register');
  refused([...allow,'--register','--run','run-1'],'--run needs a run ID such as run-0123456789');
  for(const args of [['--allow'],[...allow,'--publish'],[...allow,'--token-dir'],[...allow,'--register=yes']])
    refused(args,/^Unknown or incomplete option\.\nminiperf connect /);
});

// feature: cliFlags/browser cliFlags/executable cliFlags/private cliFlags/frame-origin
test('record turns its options into the browser that it opens and the input that it hides',()=>{
  const record=(...args)=>parseRecordOptions(['https://shop.example/a','--output','out.yaml',...args]);
  const base={url:'https://shop.example/a',trusted:undefined,output:resolve('out.yaml'),browser:undefined,executable:undefined,private:undefined};
  for(const [args,change] of [
    [[],{}],
    [['--browser','firefox'],{browser:'firefox'}],
    [['--executable','/opt/chrome'],{executable:'/opt/chrome'}],
    [['--private'],{private:true}],
    [['--frame-origin','https://pay.example'],{trusted:'https://pay.example'}],
  ])assert.deepEqual(record(...args),{...base,...change},args.join(' '));
  for(const origin of ['https://pay.example/','https://pay.example/form','ftp://pay.example','pay.example'])
    assert.throws(()=>record('--frame-origin',origin),{message:'Use a bare HTTP(S) origin such as https://pay.example.com for --frame-origin'},origin);
  for(const flag of ['--browser','--executable'])assert.throws(()=>record(flag),missing(flag));
  assert.throws(()=>record('--private=yes'),{message:"Option '--private' does not take an argument"});
});

// feature: cliFlags/git cliFlags/commit cliFlags/path
test('add-library accepts one full commit of a Git URL without a secret, and a directory in it',()=>{
  const git='https://git.example/pages.git',commit='a'.repeat(40);
  for(const [change,source] of [
    [{},{git,commit}],
    [{git:'ssh://git@git.example/pages.git'},{git:'ssh://git@git.example/pages.git',commit}],
    [{git:'git@git.example:team/pages.git'},{git:'git@git.example:team/pages.git',commit}],
    [{commit:'b'.repeat(64)},{git,commit:'b'.repeat(64)}],
    [{path:'src/pages//'},{git,commit,path:'src/pages'}],
    [{path:'/'},{git,commit}],
  ])assert.deepEqual(gitSource({git,commit,...change}),source,JSON.stringify(change));
  const refused=(key,values,message)=>{for(const value of values)assert.throws(()=>gitSource({git,commit,[key]:value}),{message},value);};
  refused('git',['ext::sh -c true','--upload-pack=true','http://git.example/pages.git','https://user:pass@git.example/pages.git',
    'https://token@git.example/pages.git','ssh://git:pass@git.example/pages.git',git+'?key=1',git+'#main'],
  'Use an https, ssh or file Git URL without credentials, query or fragment. Configure credentials in Git.');
  refused('commit',['main','a'.repeat(39),'A'.repeat(40)],'--commit needs a full commit SHA, not a branch or tag');
  refused('path',['../outside','/etc','src/.git'],'--path must be a directory inside the repository');
});

// feature: cliFlags/since
test('ci --since selects the projects that the changed paths reach',async t=>{
  const root=await mkdtemp(join(tmpdir(),'seam-flags-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=step=>'version: 1\nbrowser: {name: chrome}\nscenarios:\n  s:\n    steps:\n      - go: https://shop.example/\n'+step;
  await writeFile(join(root,'a.yaml'),project('      - upload: {css: "#f", file: data.txt}\n'));
  await writeFile(join(root,'b.yaml'),project(''));
  await writeFile(join(root,'data.txt'),'one\n');
  const select=(since,paths)=>selectCiFiles({root,tests:'*.yaml',since},paths);
  const skipped=file=>({file,reason:'no change since v1 reaches it'});
  for(const [paths,expected] of [
    [['data.txt'],{selected:['a.yaml'],fullRun:false,skipped:[skipped('b.yaml')]}],
    [['b.lock.yaml'],{selected:['b.yaml'],fullRun:false,skipped:[skipped('a.yaml')]}],
    [['.miniperf/ci-history.json'],{selected:[],fullRun:false,skipped:[skipped('a.yaml'),skipped('b.yaml')]}],
    [['data.txt','build.toml'],{selected:['a.yaml','b.yaml'],skipped:[],fullRun:true,reason:'unattributable change: build.toml'}],
  ])assert.deepEqual(await select('v1',paths),expected,paths.join());
  assert.deepEqual(await select(undefined,['data.txt']),{selected:['a.yaml','b.yaml'],skipped:[],fullRun:true,reason:'no --since given'});
  await assert.rejects(ciCommand(['--since']),missing('--since'));
});

// feature: cliFlags/ask
test('compile --ask writes the question to one stream and reads the choice from the other',async()=>{
  const question={id:'q1',path:'s/1',prompt:'Which one?',options:[{id:'first',label:'Buy'},{id:'text',label:'Type an answer'}]};
  // Every prompt gets the next answer.
  const ask=async(json,answers)=>{
    const input=new PassThrough(),output=new PassThrough(),prompts=[];
    output.on('data',text=>input.write(answers[prompts.push(String(text))-1]+'\n'));
    try{return {reply:await terminalQuestions(json,input,output)(question,new AbortController().signal),prompts};}
    finally{input.destroy();}
  };
  const chosen=await ask(false,['1']);
  assert.deepEqual(chosen.reply,{questionId:'q1',optionId:'first'});
  assert.deepEqual(chosen.prompts,['s/1 · Which one?\n1) Buy\n2) Type an answer\nChoose a number or press Enter to cancel: ']);
  assert.deepEqual((await ask(false,['2',' Sell '])).reply,{questionId:'q1',optionId:'text',text:'Sell'});
  const answer={questionId:'q1',optionId:'first'},json=await ask(true,[JSON.stringify(answer)]);
  assert.deepEqual([json.reply,JSON.parse(json.prompts[0])],[answer,{question}]);
  for(const line of ['','3','Buy'])await assert.rejects(ask(false,[line]),{message:'Compilation cancelled'},line);
  await assert.rejects(ask(true,['1x']),{message:'Expected a JSON answer with questionId and optionId'});
  const closed=new PassThrough();
  closed.destroy();
  await assert.rejects(terminalQuestions(false,closed,new PassThrough())(question,new AbortController().signal),{message:'Compilation input closed'});
  await assert.rejects(journeyCommand('compile',['p.yaml','--ask'],{interactive:false}),{message:'Use --ask with compile --live, or with --allow-generated'});
});
