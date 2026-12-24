// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {stringify} from 'yaml';
import {createBuiltinReporter} from '../dist/services.js';
import {ResultAggregator} from '../dist/results.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const run = promisify(execFile);
const header = 'timeStamp,label,responseCode,elapsed,bytes,Latency,Connect,allThreads,success,responseMessage';
const jtl = [header,
  '1700000000000,read,200,100,10,5,0,1,true,OK',
  '1700000000000,cart,503,300,10,5,0,1,false,Unavailable',
  '1700000001000,cart,200,100,10,5,0,1,true,OK',
  '1700000002000,cart,503,200,10,5,0,1,false,Unavailable'].join('\n')+'\n';

async function project(t, config) {
  const root=await mkdtemp(join(tmpdir(),'service-reporter-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'data.jtl'),jtl);
  await writeFile(join(root,'run.yml'),stringify({
    settings:{'artifacts-dir':'out','check-updates':false},
    execution:[{executor:'external-results-loader','data-file':'data.jtl',scenario:{'data-file':'data.jtl'}}],
    ...config,
  }));
  const {stdout}=await run(process.execPath,[cli,'-n','run.yml'],{cwd:root,env:{...process.env,HOME:root}});
  return {stdout,root};
}

// feature: modules/junit-xml
test('run-at selects shell, JUnit and pass/fail using the configured provisioning name',async t=>{
  const provider='workstation';
  const {root}=await project(t,{provisioning:provider,modules:{[provider]:{class:'vendor.modules.provisioning.Local'}},
    services:[{module:'shellexec','run-at':provider,prepare:'echo selected > selected.txt'},
              {module:'shellexec',runAt:'local',prepare:'echo wrong > wrong.txt'}],
    reporting:[{module:'junit-xml','run-at':provider,filename:'selected.xml'},
               {module:'junit-xml',runAt:'local',filename:'wrong.xml'},
               {module:'passfail','run-at':'local',criteria:['fail>0']}],
  });
  assert.equal((await readFile(join(root,'selected.txt'),'utf8')).trim(),'selected');
  const cases=(await readFile(join(root,'selected.xml'),'utf8')).split('<testcase ').slice(1).map(text=>[/ name="([^"]*)"/.exec(text)[1],text.includes('<error')]);
  assert.deepEqual(cases.sort(),[['cart',true],['read',false]],'only the label with failed samples has an error');
  for (const name of ['wrong.txt','wrong.xml']) await assert.rejects(readFile(join(root,name)),{code:'ENOENT'});
});

test('an explicitly scoped console can suppress the plain terminal for this provider',async t=>{
  const {stdout}=await project(t,{modules:{console:{mode:'plain'},display:{class:'vendor.modules.console.ConsoleStatusReporter'}},
    reporting:[{module:'display','run-at':'cloud'},{module:'final-stats'}]});
  assert.match(stdout,/Samples count: 4/);
  assert.doesNotMatch(stdout,/miniperf completed\. all transactions/);
});

// feature: modules/final-stats
test('default final stats show one row per label in sorted order and record duration',async t=>{
  const {stdout}=await project(t,{reporting:[{module:'final-stats','failed-labels':true}]});
  assert.match(stdout,/Test duration: \d+:\d\d:\d\d/);
  assert.match(stdout,/Samples count: 4, 50.00% failures/);
  assert.match(stdout,/Request label stats:/);
  assert.match(stdout,/cart\s*\|\s*FAIL\s*\|\s*33.33%\s*\|\s*0.200\s*\|\s*Unavailable/);
  assert.match(stdout,/read\s*\|\s*OK\s*\|\s*100.00%\s*\|\s*0.100/);
  assert.ok(stdout.indexOf('cart |')<stdout.indexOf('read |'));
  assert.match(stdout,/2 failed samples: cart/);
  assert.doesNotMatch(stdout,/failed samples: (read|COMBINED)/);
});

test('final stats controls are independent of summary and retained exports',async t=>{
  const {stdout,root}=await project(t,{reporting:[{module:'final-stats',summary:false,percentiles:false,
    'summary-labels':false,'test-duration':false,'dump-xml':'stats.xml'}]});
  assert.doesNotMatch(stdout,/Samples count:|Test duration:|Request label stats:|failed samples:/);
  assert.match(await readFile(join(root,'stats.xml'),'utf8'),/<TestDuration>2\.0<\/TestDuration>/);
});

test('label stats preserve unavailable verdicts and response times in imported observations',async()=>{
  const results=new ResultAggregator();
  results.addHistorical({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'old',sampleKind:'transaction',outcome:'unclassified',elapsedMs:null});
  const output=[];
  await createBuiltinReporter('final-stats',{'failed-labels':true},{results,output:msg=>output.push(msg)}).flush({});
  assert.match(output.join('\n'),/old\s*\|\s*UNKNOWN\s*\|\s*unavailable\s*\|\s*unavailable/);
  assert.doesNotMatch(output.join('\n'),/failed samples: old/);
});
