import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {parse,stringify} from 'yaml';
import {providerWorkloadType} from '../dist/display-names.js';
import {createCloudProvisioner} from '../dist/services/hosted.js';

const cli=resolve('dist/cli.js');
async function fixture(t,opts={}) {
  const calls=[],uploads=[];
  const project={id:6,workspaceId:3,name:'Project'},saved={id:7,projectId:6,name:'Upload',configuration:{type:'taurus'}};
  const wsp={id:3,accountId:1,enabled:true,name:'Workspace',locations:[
    {id:'us-central1-a',title:'Central',sandbox:false},{id:'eu-demo',title:'Europe',sandbox:true}]};
  const server=createServer(async(req,res)=>{
    const u=new URL(req.url,'http://fixture'),method=req.method,path=u.pathname;
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const raw=Buffer.concat(chunks),call={method,path,query:u.searchParams};calls.push(call);
    let value;
    if(path==='/api/v4/tests/7/files' && method==='POST') {
      const parts=await new Response(raw,{headers:{'content-type':req.headers['content-type']}}).formData();
      const names=[];for(const [field,file] of parts) names.push({field,name:file.name,type:file.type,bytes:Buffer.from(await file.arrayBuffer())});uploads.push(names);
      if(opts.failUpload===uploads.length) {res.writeHead(503);res.end(JSON.stringify({error:'raw peer error: '+providerWorkloadType}));return;}
      value=opts.rejectUpload ? false : [];
    } else {
      if(raw.length)call.body=JSON.parse(raw);
      const data={'/api/v4/accounts':[{id:1,name:'Account'}],'/api/v4/workspaces':[wsp],'/api/v4/user':{defaultProject:{id:6,accountId:1,workspaceId:3}},
        '/api/v4/projects/6':project,'/api/v4/tests':method==='POST'?saved:opts.existing?[saved]:[],'/api/v4/tests/7':saved,
        '/api/v4/tests/7/files':opts.existing?[{name:'previous + asset.csv'}]:[],'/api/v4/tests/7/delete-file':true,
        '/api/v4/tests/7/validate':{success:!opts.rejectValidation},'/api/v4/tests/7/validations':[{fileName:'taurus.yml',status:100,warnings:[],fileWarnings:[]}],
        '/api/v4/tests/7/start':{id:9},'/api/v4/masters/9/status':{progress:140},'/api/v4/masters/9/full':{sessions:[]},
        '/api/v4/masters/9/reports/aggregatereport/data':[{label:'load',samples:4}],'/api/v4/masters/9/reports/errorsreport/data':[]};
      value=data[path];if(value===undefined){res.writeHead(404);res.end('{}');return;}
      if(opts.dropStart && path.endsWith('/start')) {req.socket.destroy();return;}
    }
    res.end(JSON.stringify({result:value}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const root=await mkdtemp(join(tmpdir(),'provider-upload-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));
  const script="const data = open('./data.csv');\nexport default function(){ if (!data.includes('local')) throw Error('Missing fixture data'); }\n",csv="name\nlocal\n";
  await writeFile(join(root,'assets','case.js'),script);await writeFile(join(root,'assets','data.csv'),csv);
  const settings={address:'http://127.0.0.1:'+server.address().port,token:'fixture-credential',test:'Upload','default-location':'us-central1-a'};
  const config={provisioning:'cloud',settings:{'artifacts-dir':'results'},modules:{cloud:settings},
    scenarios:{load:{script:'assets/case.js'}},execution:[
      {executor:'k6',scenario:'load',files:['assets/data.csv'],concurrency:{local:4,cloud:2},iterations:2},
      {executor:'k6',scenario:'load',locations:{'eu-demo':1}}]};
  const run=async()=>{await writeFile(join(root,'run.yml'),stringify(config));return promisify(execFile)(process.execPath,[cli,'-n','run.yml'],{cwd:root,timeout:14000});};
  return {root,settings,script,csv,config,calls,uploads,run};
}
test('cloud CLI creates, uploads, validates, starts and finishes a YAML workload with mapped assets and locations',async t=>{
  const f=await fixture(t);
  const criterion={module:'passfail',criteria:['fail>0%']};
  f.config.reporting=['blazemeter',criterion];
  const result=await f.run();
  assert.match(result.stdout+result.stderr,/Remote test completed/);
  const writes=f.calls.filter(c=>c.method!=='GET');
  assert.deepEqual(writes.map(x=>[x.method,x.path]),[
    ['POST','/api/v4/tests'],['POST','/api/v4/tests/7/files'],...Array(4).fill(['PATCH','/api/v4/tests/7']),
    ['POST','/api/v4/tests/7/validate'],['POST','/api/v4/tests/7/start']]);
  assert.deepEqual(writes[0].body,{name:'Upload',projectId:6,configuration:{type:'taurus',plugins:{taurus:{filename:''}}}});
  assert.deepEqual(writes.slice(2,6).map(x=>x.body),[{configuration:{executionType:null}},{shouldSendReportEmail:false},{overrideExecutions:[]},{configuration:{scriptType:'taurus'}}]);
  assert.deepEqual(writes[6].body,{files:[{fileName:'taurus.yml'}],performDataMerge:false});
  const [parts]=f.uploads;assert.deepEqual(parts.map(({field,name})=>[field,name]),[['script','taurus.yml'],['files[0]','case.js'],['files[1]','data.csv']]);
  const yaml=parts[0].bytes.toString(),doc=parse(yaml);
  assert.deepEqual(doc.execution,[{...f.config.execution[0],concurrency:2,files:['data.csv'],locations:{'us-central1-a':1}},f.config.execution[1]]);
  assert.deepEqual(doc.scenarios,{load:{script:'case.js'}});
  assert.deepEqual(doc.reporting,[criterion]);assert.deepEqual(parts.map(p=>p.type),['application/yaml','text/javascript','text/csv']);
  assert.equal(parts[1].bytes.toString(),f.script);assert.equal(parts[2].bytes.toString(),f.csv);
  if(process.env.MINIPERF_K6_PATH) {
    const received=join(f.root,'received');await mkdir(received);
    for(const part of parts.slice(1)) await writeFile(join(received,part.name),part.bytes);
    const native=await promisify(execFile)(process.env.MINIPERF_K6_PATH,['run','--quiet','--no-usage-report','--iterations','2','case.js'],{cwd:received,timeout:10000});
    assert.match(native.stdout,/iterations\.+:\s+2\s/);assert.doesNotMatch(native.stderr,/Missing fixture data|level=error/);
  }
  assert.doesNotMatch(yaml,/fixture-credential|TAURUS_ARTIFACTS_DIR|artifacts-dir|provisioning:/);
  const out=join(f.root,'results'),aggregate=(await readdir(out)).find(name=>name.startsWith('provider-aggregate'));
  assert.deepEqual(JSON.parse(await readFile(join(out,aggregate),'utf8')),[{label:'load',samples:4}]);
});
test('creation uses the same default name as lookup and keeps caller-owned uploaded values intact',async t=>{
  const f=await fixture(t);
  delete f.settings.test;
  const externalText='case '+providerWorkloadType.toUpperCase();
  f.config.scenarios.load.variables={unchanged:externalText};
  const scriptBytes=Buffer.from('// '+externalText+'\n'+f.script);
  await writeFile(join(f.root,'assets','case.js'),scriptBytes);
  const {stdout,stderr}=await f.run();
  const name=f.calls.find(c=>c.method==='GET' && c.path==='/api/v4/tests').query.get('name');
  assert.ok(name.toLowerCase().includes(providerWorkloadType));
  assert.equal(f.calls.find(c=>c.method==='POST' && c.path==='/api/v4/tests').body.name,name);
  assert.ok(![stdout,stderr].some(output=>output.toLowerCase().includes(providerWorkloadType)));
  const [yaml,script]=f.uploads[0];
  assert.equal(parse(yaml.bytes.toString()).scenarios.load.variables.unchanged,externalText);
  assert.deepEqual(script.bytes,scriptBytes);
});
test('existing generated JMeter upload rewrites literal request resources and respects global location weights',async t=>{
  const f=await fixture(t,{existing:true});f.config.execution=[{executor:'jmeter',scenario:'load'}];
  f.config.scenarios.load={'data-sources':[{path:'assets/data.csv'}],requests:[{url:'http://fixture.invalid','body-file':'assets/case.js'}]};
  f.config.locations={'eu-demo':2};await f.run();
  assert.ok(!f.calls.some(c=>c.method==='POST' && c.path==='/api/v4/tests'));
  const deletion=f.calls.find(c=>c.path.endsWith('/delete-file'));assert.deepEqual(deletion.query.getAll('fileName'),['previous + asset.csv']);
  const doc=parse(f.uploads[0][0].bytes.toString());
  assert.deepEqual(doc.locations,{'eu-demo':2});assert.equal(doc.execution[0].locations,undefined);
  assert.equal(doc.scenarios.load['data-sources'][0].path,'data.csv');assert.equal(doc.scenarios.load.requests[0]['body-file'],'case.js');
});
test('failed second multipart chunk cannot start a partially uploaded workload',async t=>{
  const f=await fixture(t,{failUpload:2});
  for(let i=0;i<50;i++) {await writeFile(join(f.root,'assets',i+'.txt'),String(i));f.config.execution[0].files.push('assets/'+i+'.txt');}
  await assert.rejects(f.run(),e=>e.code===1 && /503/.test(e.stdout+e.stderr) && ![e.stdout,e.stderr].some(output=>output.includes(providerWorkloadType) || output.includes('raw peer error')));
  assert.deepEqual(f.uploads.map(x=>x.length),[51,2]);
  assert.deepEqual(f.uploads[1].map(x=>x.field),['files[0]','files[1]']);
  assert.ok(!f.calls.some(c=>c.method==='PATCH' || c.path.endsWith('/start')));
});
test('a project file with the provider workload basename is rejected before contacting the peer',async t=>{
  const f=await fixture(t);
  await f.run();
  const reserved=f.uploads[0].find(part=>part.field==='script').name;
  assert.equal(f.calls.find(call=>call.path.endsWith('/validate')).body.files[0].fileName,reserved);
  const previousCalls=f.calls.length;
  await writeFile(join(f.root,'assets',reserved),'caller-owned resource');
  f.config.execution[0].files.push('assets/'+reserved);
  await assert.rejects(f.run(),error=>{
    assert.equal(error.code,1);
    assert.match(error.stdout+error.stderr,/Reserved or conflicting cloud resource basename/);
    for(const text of [error.stdout,error.stderr]) assert.ok(!text.toLowerCase().includes(providerWorkloadType));
    return true;
  });
  assert.equal(f.calls.length,previousCalls);
  assert.equal(await readFile(join(f.root,'assets',reserved),'utf8'),'caller-owned resource');
});
test('unsafe collisions, unavailable locations and rejected validation stop before the next mutation',async t=>{
  const f=await fixture(t);await mkdir(join(f.root,'other'));await writeFile(join(f.root,'other','data.csv'),'different');
  f.config.execution[0].files.push('other/data.csv');
  await assert.rejects(f.run(),e=>e.code===1 && /conflicting cloud resource/.test(e.stdout+e.stderr));assert.equal(f.calls.length,0);
  f.config.execution[0].files.pop();f.config.execution[0].locations={absent:1};
  await assert.rejects(f.run(),e=>e.code===1 && /unavailable cloud workload location/.test(e.stdout+e.stderr));assert.ok(f.calls.every(c=>c.method==='GET'));
  const g=await fixture(t,{rejectValidation:true});await assert.rejects(g.run(),e=>e.code===1 && /validation was rejected/.test(e.stdout+e.stderr));
  assert.ok(!g.calls.some(c=>c.path.endsWith('/start')));
});
test('generated cloud scenario with no assets sends its config, and a negative upload acknowledgement blocks start',async t=>{
  const f=await fixture(t,{rejectUpload:true});
  f.config.execution=[{executor:'jmeter',scenario:'load'}];f.config.scenarios.load={requests:['http://fixture.invalid']};
  await assert.rejects(f.run(),e=>e.code===1 && /did not acknowledge/.test(e.stdout+e.stderr));
  assert.deepEqual(f.uploads[0].map(x=>x.name),['taurus.yml']);assert.ok(!f.calls.some(c=>c.method==='PATCH' || c.path.endsWith('/start')));
});
test('concurrent or repeated startup cannot duplicate an ambiguous accepted start',async t=>{
  const f=await fixture(t,{dropStart:true});
  const mod=createCloudProvisioner({}, {...f.settings,'test-id':7,detach:true},{explicitHosted:true});
  await mod.prepare();
  const results=await Promise.allSettled([mod.startup(),mod.startup()]);assert.ok(results.every(x=>x.status==='rejected'));
  await assert.rejects(mod.startup());assert.equal(f.calls.filter(c=>c.path.endsWith('/start')).length,1);
});

for(const mode of ['direct','include']) test('cloud CLI hands native JMeter the transferred '+mode+' plan and dependencies',{
  skip:!process.env.MINIPERF_JMETER_PATH && 'requires native JMeter',
},async t=>{
  const {writeJmxWorkload,payload}=await import('./fixtures/cloud-jmx.mjs');
  const f=await fixture(t);const original=await writeJmxWorkload(f.root,mode);
  f.config.execution=[{executor:'jmeter',scenario:'load'}];f.config.scenarios.load={script:'plans/main.jmx'};
  await f.run();
  const parts=f.uploads[0],doc=parse(parts[0].bytes.toString());
  const deps=mode==='direct'?['rows & names.csv','payload.bin']:['fragment.jmx','rows & names.csv','payload.bin'];
  assert.deepEqual(doc.execution[0].files,deps);
  assert.equal(doc.scenarios.load.script,'main.jmx');
  assert.deepEqual(parts.slice(1).map(x=>x.name),['main.jmx',...deps]);
  assert.equal(await readFile(join(f.root,'plans/main.jmx'),'utf8'),original.main);
  const target=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
    const file=form.get('document');target.push([req.method,req.url,file.name,Buffer.from(await file.arrayBuffer())]);
    res.end('received');
  });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const received=join(f.root,'received');await mkdir(received);
  for(const p of parts.slice(1)) await writeFile(join(received,p.name),p.bytes);
  await promisify(execFile)(process.env.MINIPERF_JMETER_PATH,['-n','-t','main.jmx','-l','results.jtl','-JtargetPort='+server.address().port],{cwd:received,timeout:60000,env:{...process.env,HEAP:'-Xms32m -Xmx256m',JAVA_TOOL_OPTIONS:[process.env.JAVA_TOOL_OPTIONS,'-XX:ActiveProcessorCount=2'].filter(Boolean).join(' ')}}).catch(async e=>{throw Error((await readFile(join(received,'jmeter.log'),'utf8')).slice(-1600),{cause:e});});
  assert.deepEqual(target,[['POST','/orders/from-uploaded-csv','payload.bin',payload]]);
  assert.match(await readFile(join(received,'results.jtl'),'utf8'),/,Upload,200,/);
});

test('cloud JMX assets enforce the project boundary, collision rules and active input scope before upload',async t=>{
  const {symlink}=await import('node:fs/promises');
  const f=await fixture(t);const path=join(f.root,'assets','main.jmx');
  f.config.execution=[{executor:'jmeter',scenario:'load'}];f.config.scenarios.load={script:'assets/main.jmx'};
  f.config.scenarios.unused={script:'other-plan.jmx'};
  const prop=(field,v)=>'<stringProp name="'+field+'">'+v+'</stringProp>';
  const plan=body=>'<jmeterTestPlan><hashTree><TestPlan/><hashTree>'+body+'</hashTree></hashTree></jmeterTestPlan>';
  const field=(tag,key,value)=>'<'+tag+'>'+prop(key,value)+'</'+tag+'><hashTree/>';
  const outside=await mkdtemp(join(tmpdir(),'jmx-exterior-'));t.after(()=>rm(outside,{recursive:true,force:true}));
  await writeFile(join(outside,'private.csv'),'outside');await symlink(outside,join(f.root,'outside-link'));
  await mkdir(join(f.root,'other'));await writeFile(join(f.root,'other/data.csv'),'conflicting');
  for(const [text,err] of [
    [field('CSVDataSet','filename',join(outside,'private.csv')), /outside the project/],
    [field('CSVDataSet','filename','outside-link/private.csv'), /outside the project/],
    [field('CSVDataSet','filename','missing.csv'), /not found/],
    [field('CSVDataSet','filename','assets/data.csv')+field('CSVDataSet','filename','other/data.csv'), /conflicting/],
    [field('IncludeController','IncludeController.includepath','main.jmx'), /Recursive JMeter/],
    ['<CSVDataSet>',/Invalid authored JMeter XML/],
  ]) {
    await writeFile(path,plan(text));await assert.rejects(f.run(),e=>e.code===1 && err.test(e.stdout+e.stderr));assert.deepEqual(f.calls,[]);
  }
  await writeFile(join(f.root,'assets/fragment.jmx'),plan(field('CSVDataSet','filename','assets/data.csv')));
  for(const order of [[true,false],[false,true]]) {
    await writeFile(path,plan(order.map(include=>include ? field('IncludeController','IncludeController.includepath','fragment.jmx') : field('HTTPFileArg','File.path','fragment.jmx')).join('')));
    await assert.rejects(f.run(),e=>e.code===1 && /unchanged file input and a rewritten/.test(e.stdout+e.stderr));assert.deepEqual(f.calls,[]);
  }
  await writeFile(join(f.root,'case.js'),'project-root priority');
  const ordinary=prop('Argument.value','assets/data.csv');
  const body=field('CSVDataSet','filename','assets/data.csv')+field('BeanShellSampler','BeanShellSampler.filename','case.js')+
    field('ResultCollector','filename','never-upload.jtl')+field('CSVDataSet','filename','${runtimeCsv}')+
    '<ThreadGroup enabled="false"/><hashTree>'+field('CSVDataSet','filename','not-selected.csv')+'</hashTree>'+
    '<AnotherElement>'+ordinary+'</AnotherElement><hashTree/>';
  await writeFile(path,plan(body));await f.run();
  const parts=f.uploads[0];assert.deepEqual(parts.slice(1).map(p=>p.name),['main.jmx','data.csv','case.js']);
  assert.equal(parts[3].bytes.toString(),'project-root priority');
  const data=parts[1].bytes.toString();for(const original of [ordinary,'${runtimeCsv}','never-upload.jtl','not-selected.csv'])assert.ok(data.includes(original));
});

test('copied test links never create a new test or send page state in the workload',async t=>{
  const f=await fixture(t);
  const link='https://a.blazemeter.com/app/#/accounts/1/workspaces/3/projects/6/tests/';
  f.settings.test=link+'7/history/details?filter=private-tab';
  await f.run();
  assert.ok(!f.calls.some(c=>c.path==='/api/v4/tests'||c.path==='/api/v4/user'));
  assert.ok(f.calls.some(c=>c.path==='/api/v4/tests/7/start'));
  assert.doesNotMatch(f.uploads[0][0].bytes.toString(),/private-tab|blazemeter\.com\/app/);
  for(const id of ['','7other','9007199254740992','missing']){
    f.calls.length=0;
    f.settings.test=link+id;
    await assert.rejects(f.run(),e=>e.code===1 && /Invalid provider test link/.test(e.stdout+e.stderr));
    assert.deepEqual(f.calls,[]);
  }
});

test('both YAML styles stop at read-only preflight and reject ambiguous modes before I/O',async t=>{
  const f=await fixture(t,{existing:true});
  for(const [key,location] of [['prepareOnly','defaultLocation'],['prepare-only','default-location']]){
    f.calls.length=0;
    f.config.modules.cloud={...f.settings,[key]:true};
    delete f.config.modules.cloud['default-location'];
    f.config.modules.cloud[location]='eu-demo';
    const result=await f.run();
    assert.ok(f.calls.length>0 && f.calls.every(c=>c.method==='GET'));
    assert.match(result.stdout+result.stderr,/default location eu-demo/);
    assert.deepEqual(f.uploads,[]);
  }
  for(const flags of [{prepareOnly:true,'prepare-only':true},{'prepare-only':false,prepareOnly:true},
      {prepareOnly:'invalid'},{'prepare-only':'invalid'}]){
    f.calls.length=0;
    f.config.modules.cloud={...f.settings,...flags};
    await assert.rejects(f.run(),e=>e.code===1 && /not both|must be a boolean/.test(e.stdout+e.stderr));
    assert.deepEqual(f.calls,[]);
  }
});
