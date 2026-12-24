// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {prepareJmeterRequestTree} from '../dist/executors/jmeter-dsl.js';
import {prepareJmeterCsv} from '../dist/executors/load/jmeter-csv.js';
import {csvFixture} from './fixtures/jmeter-csv.mjs';

async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'jmeter-wide-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {projectDir:root,artifactsDir:join(root,'results'),signal:new AbortController().signal};
}

const inventory='sku;description\r\nblue;"first;item"\r\ngreen;"q""uote"\r\n';
const le=text=>Buffer.from('\ufeff'+text,'utf16le');
const be=text=>le(text).swap16();

test('the generated sequential JMX points to a private UTF-8 copy and preserves CSV semantics',async t=>{
  const inputs=await setup(t);
  const original=join(inputs.projectDir,'inventory.csv');
  await writeFile(original,le(inventory));
  const spec={path:'inventory.csv',quoted:true,loop:false};
  const tree=await prepareJmeterRequestTree({'data-sources':[spec],requests:['http://127.0.0.1/${sku}']},{},inputs);
  const csv=await prepareJmeterCsv(spec,inputs);
  assert.notEqual(csv.path,original);
  assert.equal(dirname(dirname(csv.path)),inputs.artifactsDir);
  assert.equal(await readFile(csv.path,'utf8'),inventory);
  assert.deepEqual(await readFile(original),le(inventory));
  if(process.platform!=='win32') assert.equal((await stat(csv.path)).mode&0o077,0);
  const filename=csv.path.replaceAll('&','&amp;');
  assert.equal(tree.match(/<CSVDataSet .*?<\/CSVDataSet><hashTree><\/hashTree>/s)?.[0],
    '<CSVDataSet guiclass="TestBeanGUI" testclass="CSVDataSet" testname="CSV inventory.csv" enabled="true">'+
    '<stringProp name="filename">'+filename+'</stringProp><stringProp name="delimiter">;</stringProp>'+
    '<stringProp name="variableNames"></stringProp><boolProp name="quotedData">true</boolProp>'+
    '<boolProp name="recycle">false</boolProp><boolProp name="stopThread">true</boolProp>'+
    '</CSVDataSet><hashTree></hashTree>');
});

test('UTF-16BE preserves first-row data, quotes and split surrogate pairs with an explicit tab delimiter',async t=>{
  const inputs=await setup(t);
  const path=join(inputs.projectDir,'orders.tsv');
  const text='a'.repeat(32766)+'🍏\t"line one\r\nline two"\r\n🍎\tlast';
  await writeFile(path,be(text));
  const csv=await prepareJmeterCsv({path,delimiter:'TAB','variable-names':'sku,notes',quoted:true},inputs);
  assert.equal(csv.variables,'sku,notes');
  assert.equal(csv.delimiter,'\t');
  assert.equal(csv.loop,true);
  assert.equal(await readFile(csv.path,'utf8'),text);
  const tree=await prepareJmeterRequestTree({
    'data-sources':[{path,delimiter:'TAB','variable-names':'sku,notes','random-order':true}],
    requests:['http://127.0.0.1/']
  },{},inputs);
  assert.ok(tree.includes('<stringProp name="filename">'+csv.path.replaceAll('&','&amp;')+'</stringProp>'+
    '<stringProp name="delimiter">\t</stringProp><stringProp name="variableNames">sku,notes</stringProp>'+
    '<stringProp name="fileEncoding">UTF-8</stringProp><boolProp name="randomOrder">true</boolProp>'+
    '<boolProp name="ignoreFirstLine">false</boolProp><boolProp name="rewindOnTheEndOfList">true</boolProp>'+
    '<boolProp name="independentListPerThread">false</boolProp>'));
});

test('malformed wide input leaves no staged file and dynamic or UTF-8 sources keep native paths',async t=>{
  const inputs=await setup(t);
  const path=join(inputs.projectDir,'orders.csv');
  await writeFile(path,Buffer.concat([le(inventory),Buffer.from([1])]));
  await assert.rejects(prepareJmeterCsv({path,delimiter:';'},inputs),/utf-16/i);
  for (const prefix of [[0xff,0xfe,0,0],[0,0,0xfe,0xff]]) {
    await writeFile(path,Buffer.from(prefix));
    await assert.rejects(prepareJmeterCsv({path,delimiter:';'},inputs),/utf-32/i);
  }
  assert.deepEqual(await readdir(inputs.artifactsDir),[]);
  await writeFile(path,inventory);
  assert.equal((await prepareJmeterCsv(path,inputs)).path,path);
  assert.equal((await prepareJmeterCsv('${dataFile}',inputs)).path,'${dataFile}');
  const stopped=AbortSignal.abort();
  await assert.rejects(prepareJmeterCsv(path,{...inputs,signal:stopped}),{name:'AbortError'});
});

test('a downloaded UTF-16BE CSV is decoded before inferring the delimiter',async t=>{
  const inputs=await setup(t);
  const server=createServer((_request,response)=>response.end(be(inventory)));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const csv=await prepareJmeterCsv('http://127.0.0.1:'+server.address().port+'/input.csv',inputs);
  assert.equal(csv.delimiter,';');
  assert.equal(await readFile(csv.path,'utf8'),inventory);
});

const tool=process.env.MINIPERF_JMETER_PATH;
for(const [encoding,bytes,options] of [
  ['UTF-16LE',le(inventory),{}],
  ['UTF-16BE',be(inventory.slice(inventory.indexOf('\n')+1)),{delimiter:';','variable-names':'sku,description'}],
]) test('native JMeter uses '+encoding+' rows through included requests and stops at EOF',
  {skip:tool?false:'requires JMeter 5.6.3',timeout:90_000},async t=>{
    const {projectDir,artifactsDir}=await setup(t);
    const fixture=await csvFixture(projectDir);
    t.after(fixture.close);
    await writeFile(join(fixture.config,'inventory.csv'),bytes);
    const scenarios=fixture.scenario('finite');
    scenarios.orders['data-sources']=[{path:'inventory.csv',quoted:true,loop:false,...options}];
    const plan=join(fixture.config,'plan.yml');
    await writeFile(plan,stringify({
      settings:{'artifacts-dir':artifactsDir},modules:{jmeter:{path:tool,'downloads-disabled':true}},
      execution:[{scenario:'orders',executor:'jmeter',concurrency:1,iterations:5}],scenarios,
    }));
    await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',plan],{cwd:projectDir,timeout:80_000});
    assert.deepEqual(fixture.seen.map(([method,path,,body])=>[method,path,body]),[
      ['POST','/first/blue','first;item'],['POST','/second/blue','first;item'],
      ['POST','/first/green','q"uote'],['POST','/second/green','q"uote']
    ]);
    const metrics=(await readFile(join(artifactsDir,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const combined=metrics.filter(r=>r.label==='COMBINED'&&r.outcome==='all');
    assert.equal(combined.reduce((n,r)=>n+r.succ,0),4);
    assert.equal(combined.reduce((n,r)=>n+r.fail,0),0);
  });
