// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

const cli=resolve('dist/cli.js');
const run=promisify(execFile);
const columns='timeStamp,label,responseCode,elapsed,bytes,Latency,Connect,allThreads,grpThreads,Hostname,success,responseMessage';
const input=(name,scenario)=>({executor:'external-results-loader','data-file':name,scenario:{'data-file':name},'scenario-id':scenario});
test('CLI replays JTL JVM gauges across hosts, input files, labels and seconds',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jtl-gauges-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config={settings:{'artifacts-dir':'out'},execution:[input('first.jtl','a'),input('second.jtl','b')]};
  const go=async()=>{await writeFile(join(dir,'run.json'),JSON.stringify(config));return run(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:18000});};
  // A JVM keeps its highest reading of the second, as in the JMeter run that wrote the file; grpThreads is unrelated.
  await writeFile(join(dir,'first.jtl'),columns+'\n'+[
    '1700000000100,read,200,100,10,5,0,9,71,west,true,OK',
    '1700000000300,cart,503,300,30,15,0,2,71,west,false,Unavailable',
    '1700000000200,read,200,100,10,5,0,4,71,east,true,OK',
    '1700000001100,cart,200,100,10,5,0,0,71,west,true,OK'].join('\n')+'\n');
  await writeFile(join(dir,'second.jtl'),columns+'\n1700000000100,read,200,100,10,5,0,3,71,west,true,OK\n');
  await go();
  const kpi=(await readdir(join(dir,'out'))).find(x=>x.startsWith('maxoperf-kpi') && x.endsWith('.ldjson'));
  const rows=(await readFile(join(dir,'out',kpi),'utf8')).trim().split('\n').map(JSON.parse);
  const combined=rows.filter(x=>x.timestamp===1700000000 && x.label==='COMBINED');
  assert.equal(summarizeKpiRows(combined).concurrency,16);
  assert.equal(combined.filter(r=>r.outcome==='all').flatMap(r=>r.concurrency_partitions).length,3);
  config.execution=[input('first.jtl','a')];
  config.settings['artifacts-dir']='malformed';
  await writeFile(join(dir,'first.jtl'),columns+'\n1700000000000,cart,503,100,10,5,0,-1,71,west,false,down\n');
  await assert.rejects(go(),error=>error.code===1 && /Invalid JMeter allThreads/.test(error.stdout+error.stderr));
});
