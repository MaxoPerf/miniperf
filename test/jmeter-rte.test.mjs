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
import {rteProjectionScenario,rteScenario,terminalFixture} from './fixtures/jmeter-rte.mjs';

const registration={rte:'bzt.jmx.rte.RTEProtocolHandler'};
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
  assert.equal((xml.match(/<com\.blazemeter\.jmeter\.rte\.extractor\.RTEExtractor /g)||[]).length,2);
});

test('native JMeter RTE performs a VT420 loopback session and reports a failed text wait', {
  timeout:60000,skip:!process.env.MINIPERF_JMETER_PATH || (!jarDir && !protocolCache),
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-rte-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const terminal=await terminalFixture(); t.after(terminal.close);
  const cache=jarDir ? join(dir,'cache') : protocolCache;
  if (jarDir) for (const file of (await readdir(jarDir)).filter(f=>f.endsWith('.jar'))) {
    const bytes=await readFile(join(jarDir,file)),digest=createHash('sha256').update(bytes).digest('hex');
    const target=join(cache,'jmeter-plugins',digest,file);
    await mkdir(dirname(target),{recursive:true}); await writeFile(target,bytes);
  }
  const check={services:['install-checker'],modules:{'install-checker':{include:['jmeter'],offline:true},
    jmeter:{path:process.env.MINIPERF_JMETER_PATH,'cache-dir':cache,plugins:['bzm-rte=3.3.1']}}};
  const checkFile=join(dir,'install.yml');
  const cli=resolve('dist/cli.js');
  const checkPlugins=()=>promisify(execFile)(process.execPath,[cli,'-n',checkFile],{cwd:dir,timeout:25000});
  await writeFile(checkFile,stringify(check)); await checkPlugins();
  check.modules.jmeter['cache-dir']=join(dir,'empty-cache');
  await writeFile(checkFile,stringify(check));
  await assert.rejects(checkPlugins(),error=>error.code===1 && /missing or corrupt/i.test(error.stderr+error.stdout));
  const artifacts=join(dir,'artifacts');
  const config={settings:{'artifacts-dir':artifacts,captureErrorBodies:true},modules:{jmeter:{
    path:process.env.MINIPERF_JMETER_PATH,'cache-dir':cache,'downloads-disabled':true,'protocol-handlers':{rte:'rte'}}},
    execution:[{executor:'jmeter',concurrency:1,iterations:1,scenario:'session'}],scenarios:{session:rteScenario(terminal.port)},
    reporting:[{module:'passfail',criteria:['fail>0%']}]};
  await writeFile(join(dir,'run.yml'),stringify(config));
  let exit=0,diagnostic='';
  try {await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.yml'],{cwd:dir,timeout:45000});}
  catch (error) {exit=error.code;diagnostic=error.stdout+error.stderr;}
  const native=join(artifacts,(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'))??'');
  if (process.env.MINIPERF_JMETER_RTE_ARTIFACTS) await cp(dir,process.env.MINIPERF_JMETER_RTE_ARTIFACTS,{recursive:true,filter:file=>file!==cache});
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
});
