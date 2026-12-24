// tier: e2e
import {validate} from '../dist/schemas/index.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile,symlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parse,stringify} from 'yaml';
import {createHash} from 'node:crypto';

test('review model proposals once and replay fresh values without inference', {timeout:150000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'correlate-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  let calls=0,produced=0,consumed=0;
  const pending=new Set();
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    res.setHeader('content-type','application/json');
    if(url.pathname==='/v1/chat/completions'){
      calls++;
      let raw='';
      for await(const part of req)raw+=part;
      assert.doesNotMatch(raw,/recorded-|127\.0\.0\.1/);
      const {candidates}=JSON.parse(JSON.parse(raw).messages[1].content);
      const content=JSON.stringify({ids:[candidates.find(c=>c.path==='$.book.id').id]});
      return res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
    }
    if(url.pathname==='/new'){
      const id='id /?🐝+&% '+(++produced);
      pending.add(id);
      return res.end(JSON.stringify({book:{id},other:'stale'}));
    }
    if(url.pathname==='/lookup'&&pending.delete(url.searchParams.get('item'))){
      consumed++;
      return res.end('{}');
    }
    res.writeHead(400).end('{}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:2}],
    scenarios:{shop:{steps:['new','lookup'].map(id=>({id,request:{url:base+'/'+id,status:200}}))}}});
  const visits=['recorded-one','recorded-two'].map(id=>[
    {id:'new',url:base+'/new',status:200,body:JSON.stringify({book:{id},other:id})},
    {id:'lookup',url:base+'/lookup?item='+id,status:200,body:'{}'}
  ]);
  await writeFile(join(cwd,'api.yaml'),yaml);
  await writeFile(join(cwd,'visits.json'),JSON.stringify(visits));
  // Not the AI settings of the user who runs this test.
  async function cli(...args){
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{cwd,timeout:65000,env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}});
    assert.doesNotMatch(stdout,/recorded-/);
    return JSON.parse(stdout);
  }
  const input=['api.yaml','-correlate','visits.json'];
  const rules=await cli('plan',...input,'--output','review.json');
  assert.equal(rules.candidates.length,2);
  assert.deepEqual(rules.recommended,[]);
  const ai=await cli('plan',...input,'--compile-provider','local','--compile-model','fixture','--compile-endpoint',base+'/v1');
  assert.equal(ai.digest,rules.digest);
  assert.equal(ai.recommended.length,1);
  assert.equal(produced,0);
  const args=['compile',...input,'--approve-correlation',ai.digest,'-accept-correlation',ai.recommended[0],'--accept-ambiguous','--output','reviewed'];
  await writeFile(join(cwd,'api.yaml'),yaml+'# changed\n');
  await assert.rejects(cli(...args));
  await writeFile(join(cwd,'api.yaml'),yaml);
  const numbered=['compile',...input,'--approve-correlation','review.json','--accept-correlation',
    String(1+rules.candidates.findIndex(c=>c.id===ai.recommended[0])),'--accept-ambiguous','--output','numbered'];
  await writeFile(join(cwd,'review.json'),JSON.stringify({...rules,candidates:[...rules.candidates].reverse()}));
  await assert.rejects(cli(...numbered),/changed correlation review/);
  await writeFile(join(cwd,'review.json'),JSON.stringify(rules));
  const short=await cli(...numbered);
  const manifest=await cli(...args);
  assert.deepEqual(short,manifest);
  assert.deepEqual(manifest,JSON.parse(await readFile(join(cwd,'reviewed/correlation.lock.json'),'utf8')));
  const locked=await readFile(join(cwd,'reviewed/api.yaml'),'utf8');
  assert.doesNotMatch(locked,/recorded-/);
  assert.equal(manifest.projectSha256,createHash('sha256').update(locked).digest('hex'));
  assert.match(locked,/\$\.book\.id/);
  await assert.rejects(cli(...args));
  for(const [engine,binding] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',locust:'LOCUST_PATH',gatling:'GATLING_PROJECT'})){
    if(!process.env['MINIPERF_'+binding])continue;
    await t.test('approved AI rule on '+engine,async()=>{
      const before=consumed;
      const result=await cli('run','reviewed/api.yaml','--executor',engine,'--allow-generated');
      assert.equal(result.ok,true);
      assert.deepEqual(result.observed,{requests:8,failed:0});
      assert.equal(consumed-before,4);
      assert.equal(produced,consumed);
      assert.equal(pending.size,0);
      assert.equal(calls,1);
    });
  }
  assert.equal(calls,1);
});

// integration feature: cliFlags/accept-ambiguous
test('numbered approval rejects duplicate review and visit keys before creating any files',async t=>{
  const {correlationCommand}=await import('../dist/journey/api-correlation-cli.js');
  const {discoverApiCorrelation}=await import('../dist/journey/api-correlation.js');
  const cwd=await mkdtemp(join(tmpdir(),'correlation-review-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const file=join(cwd,'api.yaml'), recordings=join(cwd,'visits.json');
  const digest=join(cwd,'review.json'), output=join(cwd,'approved');
  const base='https://shop.example.test';
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],
    scenarios:{shop:{steps:['new','lookup'].map(id=>({id,request:{url:base+'/'+id,status:200}}))}}});
  const visits=['red','blue'].map(id=>[
    {id:'new',url:base+'/new',status:200,body:JSON.stringify({book:{id},other:id,note:'"}: \\"id\\": ['})},
    {id:'lookup',url:base+'/lookup?item='+id,status:200,body:'{}'}
  ]);
  const plan=discoverApiCorrelation(yaml,visits);
  assert.equal(plan.candidates.length,2);
  const review=JSON.stringify(plan,null,2),raw=JSON.stringify(visits,null,2);
  const reversed=JSON.stringify([...plan.candidates].reverse());
  await writeFile(file,yaml);
  const approve=()=>correlationCommand({file,recordings,approval:{digest,ids:['1'],output,acceptAmbiguous:true},signal:t.signal});
  for(const [text,input] of [
    ['{"candidates":'+reversed+','+review.slice(1),raw],
    ['{"candi\\u0064ates":'+reversed+','+review.slice(1),raw],
    [review.replace('"path":','"p\\u0061th": "PRIVATE", "path":'),raw],
    [review.replace('"version":','"version": 2, "version":'),raw],
    [review,raw.replace('"body":','"b\\u006fdy":"PRIVATE", "body":')],
    [review,raw.replace('"status":','"status":503, "status":')],
    ['{"metadata":[{"info":{"PRIVATE":1,"\\u0050RIVATE":2}}],'+review.slice(1),raw],
  ]){
    await writeFile(digest,text);
    await writeFile(recordings,input);
    await assert.rejects(approve(),error=>/JSON.*duplicate/i.test(error.message)&&!error.message.includes('PRIVATE'));
    await assert.rejects(stat(output),{code:'ENOENT'});
  }
  await writeFile(digest,review);
  await writeFile(recordings,raw);
  await assert.rejects(correlationCommand({file,recordings,approval:{digest,ids:['1'],output},signal:t.signal}),/explicit acceptance/);
  await assert.rejects(stat(output),{code:'ENOENT'});
  assert.equal(await approve(),0);
  assert.deepEqual(JSON.parse(await readFile(join(output,'correlation.lock.json'),'utf8')).ids,[plan.candidates[0].id]);
});

test('API input files must be regular bounded UTF-8 files',async t=>{
  const {readApiFile}=await import('../dist/journey/api-correlation-cli.js');
  const root=await mkdtemp(join(tmpdir(),'api-files-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'input');
  await writeFile(file,'🦉');
  assert.equal(await readApiFile(file,4),'🦉');
  await assert.rejects(readApiFile(file,3));
  await assert.rejects(readApiFile(file,NaN));
  await assert.rejects(readApiFile(root,32));
  if(process.platform!=='win32'){
    const link=join(root,'link');
    await symlink(file,link);
    await assert.rejects(readApiFile(link,4));
  }
  await writeFile(file,Buffer.from([255]));
  await assert.rejects(readApiFile(file,1));
});

test('a FIFO cannot block API input when no writer is connected',{skip:process.platform==='win32'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'api-fifo-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const fifo=join(root,'visits.json');
  await promisify(execFile)('mkfifo',[fifo]);
  const script="import {readApiFile} from './dist/journey/api-correlation-cli.js';"+
    "import assert from 'node:assert/strict';await assert.rejects(readApiFile(process.argv[1],1024));";
  await promisify(execFile)(process.execPath,['--input-type=module','-e',script,fifo],{timeout:5000,killSignal:'SIGKILL'});
});

test('indexed order correlation survives model review and explicit approval without disclosing captures',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'indexed-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const base='https://orders.example.test';
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],
    scenarios:{shop:{steps:['orders','lookup'].map(id=>({id,request:{url:base+'/'+id,status:200}}))}}});
  const recordings=index=>['capturedAlpha','capturedBeta'].map(id=>{
    const orders=[{id:'unusedValue'},{id:'unusedValue'}];
    orders[index]={id};
    return [
      {id:'orders',url:base+'/orders',status:200,body:JSON.stringify({orders})},
      {id:'lookup',url:base+'/lookup?ref='+id,status:200,body:'{}'}
    ];
  });
  const visits=join(cwd,'visits.json');
  await writeFile(join(cwd,'api.yaml'),yaml);
  const prompts=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    prompts.push(raw);
    const {candidates}=JSON.parse(JSON.parse(raw).messages[1].content);
    const content=JSON.stringify({ids:candidates.map(c=>c.id)});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const captured=/capturedAlpha|capturedBeta|unusedValue/;
  const cli=async (action,...args)=>{
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[
      resolve('dist/cli.js'),action,'api.yaml','--correlate','visits.json',...args,'--json'
    ],{cwd,timeout:15000,env:{...process.env,HOME:cwd,XDG_CONFIG_HOME:cwd}});
    assert.doesNotMatch(stdout+stderr,captured);
    return JSON.parse(stdout);
  };
  // A match at different indexes is not a stable selector.
  await writeFile(visits,JSON.stringify([recordings(0)[0],recordings(1)[1]]));
  assert.deepEqual((await cli('plan')).candidates,[]);
  await writeFile(visits,JSON.stringify(recordings(0)));
  const rules=await cli('plan');
  const report=await cli('plan','--output','review.json','--compile-provider','local',
    '--compile-model','fixture','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1');
  assert.deepEqual(validate('journey-correlation-plan','1.0.0',report),[]);
  assert.equal(report.candidates.length,1);
  const [candidate]=report.candidates;
  assert.equal(candidate.path,'$.orders[0].id');
  assert.deepEqual(report.recommended,[candidate.id]);
  assert.deepEqual(rules.candidates,report.candidates);
  assert.deepEqual(rules.recommended,[candidate.id]);
  assert.equal(prompts.length,1);
  assert.doesNotMatch(prompts[0],captured);
  assert.doesNotMatch(prompts[0],/orders\.example\.test/);
  assert.deepEqual(JSON.parse(JSON.parse(prompts[0]).messages[1].content).candidates,report.candidates);
  assert.deepEqual(JSON.parse(await readFile(join(cwd,'review.json'),'utf8')),report);

  const approve=()=>cli('compile','--approve-correlation','review.json','--accept-correlation','1','--accept-ambiguous','--output','approved');
  await writeFile(visits,JSON.stringify(recordings(1)));
  await assert.rejects(approve(),error=>{
    assert.doesNotMatch(error.stdout+error.stderr,captured);
    return /changed correlation review/.test(error.message);
  });
  await assert.rejects(stat(join(cwd,'approved')),{code:'ENOENT'});
  await writeFile(visits,JSON.stringify(recordings(0)));
  const manifest=await approve();
  assert.deepEqual(validate('journey-correlation-compile','1.0.0',manifest),[]);
  assert.deepEqual(manifest.ids,[candidate.id]);
  assert.equal(manifest.digest,report.digest);
  assert.deepEqual(JSON.parse(await readFile(join(cwd,'approved/correlation.lock.json'),'utf8')),manifest);
  const locked=await readFile(join(cwd,'approved/api.yaml'),'utf8');
  assert.doesNotMatch(locked,captured);
  const [source,target]=parse(locked).scenarios.shop.steps;
  const [name]=Object.keys(source.request.extract);
  assert.deepEqual(source.request.extract,{[name]:'$.orders[0].id'});
  assert.deepEqual(target.request.query,{ref:'${'+name+'}'});
  assert.equal(prompts.length,1);
});

test('approval records provenance hashes and refuses a source it would have to expand',async t=>{
  const {correlationCommand}=await import('../dist/journey/api-correlation-cli.js');
  const {discoverApiCorrelation}=await import('../dist/journey/api-correlation.js');
  const cwd=await mkdtemp(join(tmpdir(),'correlation-prov-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const base='https://shop.example.test';
  const visits=['red','blue'].map(id=>[
    {id:'new',url:base+'/new',status:200,body:JSON.stringify({book:{id}})},
    {id:'lookup',url:base+'/lookup?item='+id,status:200,body:'{}'}
  ]);
  const raw=JSON.stringify(visits);
  const recordings=join(cwd,'visits.json');
  await writeFile(recordings,raw);
  const steps=['new','lookup'].map(id=>({id,request:{url:base+'/'+id,status:200}}));
  const sha=text=>createHash('sha256').update(text).digest('hex');
  const approve=async(name,yaml)=>{
    const file=join(cwd,name+'.yaml');
    await writeFile(file,yaml);
    const {digest,candidates}=name==='plain'?discoverApiCorrelation(yaml,visits):{digest:'x',candidates:[{id:'x'}]};
    return correlationCommand({file,recordings,approval:{digest,ids:[candidates[0].id],output:join(cwd,name)},signal:t.signal});
  };
  const plain='# keep me\n'+stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps}}});
  assert.equal(await approve('plain',plain),0);
  const lock=JSON.parse(await readFile(join(cwd,'plain/correlation.lock.json'),'utf8'));
  assert.equal(lock.sourceSha256,sha(plain));
  assert.equal(lock.recordingsSha256,sha(raw));
  assert.equal(lock.correlations.length,1);
  assert.deepEqual(Object.keys(lock.correlations[0]).sort(),
    ['alternatives','confidence','consumer','evidence','extractor','id','parameter','producer','scope','transformation','variable']);
  assert.match(await readFile(join(cwd,'plain/api.yaml'),'utf8'),/# keep me/);
  // Every way expansion rewrites the source must fail loudly instead of dropping it.
  await writeFile(join(cwd,'users.csv'),'name\nada\n');
  const withFile=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],datasets:{users:{file:'users.csv'}},
    scenarios:{shop:{steps:[{...steps[0],request:{...steps[0].request,query:{name:'${users.name}'}}},steps[1]]}}});
  await writeFile(join(cwd,'pair.yaml'),'steps:\n'+steps.map(step=>'  - {id: '+step.id+', request: {url: '+step.request.url+', status: 200}}').join('\n')+'\n');
  const withFlow=stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps:[{use:'./pair.yaml'}]}}});
  for(const [name,yaml] of [['file',withFile],['flow',withFlow]]){
    await assert.rejects(approve(name,yaml),/Inline flows, directives and dataset files/);
    await assert.rejects(stat(join(cwd,name)),{code:'ENOENT'});
  }
});
