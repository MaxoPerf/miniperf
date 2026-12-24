// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {stringify} from 'yaml';
import {jmeterHandlerNames, jmeterRequestTree} from '../dist/executors/jmeter-dsl.js';
import {JmeterXmlReader} from '../dist/executors/load/jmeter-xml.js';
import {rteProjectionScenario,rteScenario} from './fixtures/jmeter-rte.mjs';

const registration={rte:'vendor.jmx.rte.RTEProtocolHandler'};
const jarDir=process.env.MINIPERF_TEST_JMETER_RTE_JARS;
const protocolCache=process.env.MINIPERF_TEST_JMETER_PROTOCOL_CACHE;

test('generated RTE requires its registered handler and supports terminal fields, waits and extractors',()=>{
  const scenario=rteScenario(12345);
  assert.throws(()=>jmeterRequestTree(scenario),/requires protocol-handlers.rte/);
  const full = rteProjectionScenario();
  const xml=jmeterRequestTree(full,{},{protocolHandlers:jmeterHandlerNames(registration)});
  assert.equal(jmeterRequestTree(full,{},{protocolHandlers:jmeterHandlerNames({rte:'rte'})}),xml);
  for(const [name,value] of [['RTEConnectionConfig.server','127.0.0.1'],['RTEConnectionConfig.port','12345'],
    ['RTESampler.waitSyncTimeout',60000],['RTESampler.waitCursorColumn',5],['RTESampler.waitCursorTimeout',3000],
    ['RTESampler.waitSilentTime',65],['RTESampler.waitTextRegex','hello&lt;'],['RTESampler.waitTextAreaRight',4],
    ['CoordInputRowGUI.row',4],['Input.input','x&lt;'],['LabelInputRowGUI.label','login'],['TabulatorInputOffsetGUI.column',0],
    ['RTEExtractor.positionType','CURSOR_POSITION'],['RTEExtractor.positionType','NEXT_FIELD_POSITION'],['RTEExtractor.offset',0]]) {
    assert.ok(xml.includes('<stringProp name="'+name+'">'+value+'</stringProp>'),name);
  }
  assert.equal((xml.match(/<[\w.]+\.rte\.extractor\.RTEExtractor /g)||[]).length,2);
});

test('RTE attention keys do not require an empty list and the transport must be explicit',()=>{
  const options={protocolHandlers:jmeterHandlerNames(registration)};
  const scenario=rteScenario(12345);
  const generate=()=>jmeterRequestTree(scenario,{},{...options});
  const expected=generate();
  delete scenario.requests[1].fields;
  assert.equal(generate(),expected);
  delete scenario['rte-config'].ssl;
  assert.throws(generate,/ssl/);
});

// feature: workloadKeys/rte-config workloadKeys/rte-protocol workloadKeys/rte-server workloadKeys/protocol-handlers
for (const [protocol,file] of [['VT420','jmeter-rte'],['TN3270','tn3270'],['TN5250','tn5250']])
test('native JMeter RTE performs a '+protocol+' loopback session and reports a failed text wait', {
  timeout:60000,skip:!process.env.MINIPERF_JMETER_PATH || (!jarDir && !protocolCache),
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-rte-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const fixture=await import('./fixtures/'+file+'.mjs');
  const terminal=await fixture.terminalFixture(); t.after(terminal.close);
  const cache=jarDir ? join(dir,'cache') : protocolCache;
  if (jarDir) for (const file of (await readdir(jarDir)).filter(f=>f.endsWith('.jar'))) {
    const bytes=await readFile(join(jarDir,file)),digest=createHash('sha256').update(bytes).digest('hex');
    const target=join(cache,'jmeter-plugins',digest,file);
    await mkdir(dirname(target),{recursive:true}); await writeFile(target,bytes);
  }
  if(protocol==='VT420'){
    const check={services:['install-checker'],modules:{'install-checker':{include:['jmeter'],offline:true},
      jmeter:{path:process.env.MINIPERF_JMETER_PATH,'cache-dir':cache,plugins:['bzm-rte=3.3.1']}}};
    const checkFile=join(dir,'install.yml');
    const cli=resolve('dist/cli.js');
    const checkPlugins=()=>promisify(execFile)(process.execPath,[cli,'-n',checkFile],{cwd:dir,timeout:25000});
    await writeFile(checkFile,stringify(check)); await checkPlugins();
    check.modules.jmeter['cache-dir']=join(dir,'empty-cache');
    await writeFile(checkFile,stringify(check));
    await assert.rejects(checkPlugins(),error=>error.code===1 && /missing or corrupt/i.test(error.stderr+error.stdout));
  }
  const artifacts=join(dir,'artifacts');
  const session=fixture.rteScenario(terminal.port);
  assert.equal(session['rte-protocol'],protocol);
  // One key press uses the short form, the second the explicit collection.
  delete session.requests[1].fields;
  const config={settings:{'artifacts-dir':artifacts,captureErrorBodies:true},modules:{jmeter:{
    path:process.env.MINIPERF_JMETER_PATH,'cache-dir':cache,'downloads-disabled':true,'protocol-handlers':{rte:'rte'}}},
    execution:[{executor:'jmeter',concurrency:1,iterations:1,scenario:'session'}],scenarios:{session},
    reporting:[{module:'passfail',criteria:['fail>0%']}]};
  await writeFile(join(dir,'run.yml'),stringify(config));
  let exit=0,diagnostic='';
  try {await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.yml'],{cwd:dir,timeout:45000});}
  catch (error) {exit=error.code;diagnostic=error.stdout+error.stderr;}
  const native=join(artifacts,(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'))??'');
  if (process.env.MINIPERF_JMETER_RTE_ARTIFACTS) await cp(dir,join(process.env.MINIPERF_JMETER_RTE_ARTIFACTS,protocol),{recursive:true,filter:file=>file!==cache});
  assert.equal(exit,3,diagnostic);
  const rows=new JmeterXmlReader().write(await readFile(join(native,'samples.jtl'),'utf8'),true);
  assert.deepEqual(rows.map(s=>[s.label,s.success]),[['Open',true],['Enter',true],['Missing',false],['Close',true]],(await readFile(join(native,'jmeter.log'),'utf8')).slice(-5000));
  assert.equal(rows[2].code,'java.util.concurrent.TimeoutException');
  assert.deepEqual(terminal.witness(),{connections:1,enters:2,closed:1});
  const kpis=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  for(const row of rows) {
    const n=outcome=>kpis.filter(k=>k.label===row.label && k.outcome===outcome).reduce((n,k)=>n+k.count,0);
    assert.equal(n('all'),1);assert.equal(n('passed'),Number(row.success));
  }
  if(process.env.MINIPERF_JMETER_RTE_ARTIFACTS){
    const samples=rows.map(({label,code,success})=>({label,code,success}));
    const receipt={samples,wire:terminal.witness()};
    await writeFile(join(process.env.MINIPERF_JMETER_RTE_ARTIFACTS,protocol,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
  }
});

test('RTE validates the native terminal model and enum values without consuming variables',()=>{
  const scenario=rteScenario(12345);
  const generate=()=>jmeterRequestTree(scenario,{},{protocolHandlers:['rte']});
  const config=scenario['rte-config'];
  for(const [key,value] of [['ssl','tls'],['terminal-type','IBM-3179-2'],['terminal-type','']]){
    const original=config[key];config[key]=value;
    assert.throws(generate,new RegExp(key));
    config[key]=original;
  }
  scenario['rte-protocol']='invalid';
  assert.throws(generate,/rte-protocol/);
  scenario['rte-protocol']='TN3270';
  config['terminal-type']='IBM-3278-M5-E';
  assert.ok(generate().includes('IBM-3278-M5-E'));
  config['terminal-type']='IBM-3278-${model}';
  config.ssl='${transport}';
  scenario['rte-protocol']='${protocol}';
  for(const token of ['${transport}','${protocol}','${model}'])assert.ok(generate().includes(token));
  scenario.requests[1]['rte-action']='SEND';
  assert.throws(generate,/rte-action/);
});

test('RTE input fields have one unambiguous address and keep zero offsets',()=>{
  const scenario=rteProjectionScenario();
  const generate=fields=>{
    scenario.requests[0].fields=fields;
    return jmeterRequestTree(scenario,{},{protocolHandlers:['rte']});
  };
  for(const entry of [{row:2},{label:'X',tabs:0},{tabs:0.5},{tabs:2147483648},
    {row:2,column:-1},{'(2,3)junk':'x'},{'(label)':'x','(2,3)':'y'}]){
    assert.throws(()=>generate([{text:'value',...entry}]),/RTE field/);
  }
  const xml=generate([{row:0,column:0,text:'OK'},{tabs:'${tabs}',text:'next'}]);
  assert.match(xml,/CoordInputRowGUI.row">0</);
  assert.ok(xml.includes('${tabs}'));
});
