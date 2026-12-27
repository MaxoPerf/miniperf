// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {compilePlan} from '../dist/plan.js';
import {collect} from '../dist/services/cloud-assets.js';

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'cloud-assets-'));t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'assets'));
  await writeFile(join(root,'assets','data.csv'),'name\nlocal\n');
  const config={execution:[],scenarios:{}};
  const run=()=>collect({config,plan:compilePlan(structuredClone(config)),projectDir:root},true);
  return {root,config,run};
}
const bytes=async(found,name)=>Buffer.from(await found.parts.get(name).arrayBuffer());

test('the generated entrypoint name and colliding basenames are rejected',async t=>{
  const f=await fixture(t);await mkdir(join(f.root,'other'));await writeFile(join(f.root,'other','data.csv'),'different');
  await writeFile(join(f.root,'assets','miniperf-cloud.yml'),'caller-owned resource');
  await writeFile(join(f.root,'assets','case.js'),'export default function(){}');
  f.config.scenarios.load={script:'assets/case.js'};
  for(const file of ['assets/miniperf-cloud.yml','other/data.csv']) {
    f.config.execution=[{executor:'k6',scenario:'load',files:['assets/data.csv',file]}];
    await assert.rejects(f.run(),/Reserved or conflicting cloud resource basename/);
  }
});

test('a cloud k6 scenario without a script is refused with a clear message',async t=>{
  const f=await fixture(t);
  f.config.scenarios.load={requests:['http://shop.test/cart']};
  f.config.execution=[{executor:'k6',scenario:'load'}];
  await assert.rejects(f.run(),/A k6 scenario in the cloud needs a script file\. Add script: file\.js to the scenario\. A requests list runs locally only\./);
  await writeFile(join(f.root,'assets','case.js'),'export default function(){}');
  f.config.scenarios.load={script:'assets/case.js'};
  await f.run();
});

for(const mode of ['direct','include']) test('cloud upload hands native JMeter the transferred '+mode+' plan and dependencies',{
  skip:!process.env.MINIPERF_JMETER_PATH && 'requires native JMeter',
},async t=>{
  const {writeJmxWorkload,payload}=await import('./fixtures/cloud-jmx.mjs');
  const f=await fixture(t);const original=await writeJmxWorkload(f.root,mode);
  f.config.execution=[{executor:'jmeter',scenario:'load'}];f.config.scenarios.load={script:'plans/main.jmx'};
  const found=await f.run();
  const deps=mode==='direct'?['rows & names.csv','payload.bin']:['fragment.jmx','rows & names.csv','payload.bin'];
  assert.deepEqual(found.discovered.get('plans/main.jmx'),deps);
  assert.equal(found.replacements.get('plans/main.jmx'),'main.jmx');
  assert.deepEqual([...found.parts.keys()],['main.jmx',...deps]);
  assert.equal(await readFile(join(f.root,'plans/main.jmx'),'utf8'),original.main);
  const target=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
    const file=form.get('document');target.push([req.method,req.url,file.name,Buffer.from(await file.arrayBuffer())]);
    res.end('received');
  });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
  const received=join(f.root,'received');await mkdir(received);
  for(const name of found.parts.keys()) await writeFile(join(received,name),await bytes(found,name));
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
    await writeFile(path,plan(text));await assert.rejects(f.run(),err);
  }
  await writeFile(join(f.root,'assets/fragment.jmx'),plan(field('CSVDataSet','filename','assets/data.csv')));
  for(const order of [[true,false],[false,true]]) {
    await writeFile(path,plan(order.map(include=>include ? field('IncludeController','IncludeController.includepath','fragment.jmx') : field('HTTPFileArg','File.path','fragment.jmx')).join('')));
    await assert.rejects(f.run(),/unchanged file input and a rewritten/);
  }
  await writeFile(join(f.root,'case.js'),'project-root priority');
  const ordinary=prop('Argument.value','assets/data.csv');
  const body=field('CSVDataSet','filename','assets/data.csv')+field('BeanShellSampler','BeanShellSampler.filename','case.js')+
    field('ResultCollector','filename','never-upload.jtl')+field('CSVDataSet','filename','${runtimeCsv}')+
    '<ThreadGroup enabled="false"/><hashTree>'+field('CSVDataSet','filename','not-selected.csv')+'</hashTree>'+
    '<AnotherElement>'+ordinary+'</AnotherElement><hashTree/>';
  await writeFile(path,plan(body));
  const found=await f.run();
  assert.deepEqual([...found.parts.keys()],['main.jmx','data.csv','case.js']);
  assert.equal((await bytes(found,'case.js')).toString(),'project-root priority');
  const data=(await bytes(found,'main.jmx')).toString();for(const original of [ordinary,'${runtimeCsv}','never-upload.jtl','not-selected.csv'])assert.ok(data.includes(original));
});
