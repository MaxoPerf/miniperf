// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const cli = resolve('dist/cli.js');
const run = promisify(execFile);
test('CSV JTL replay separates a blank label from the rollup and clamps only negative elapsed time', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'jtl-empty-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const config = {settings:{'artifacts-dir':'out'},execution:[{executor:'external-results-loader',scenario:{'data-file':'test.jtl'}}]};
  await writeFile(join(dir,'run.json'), JSON.stringify(config));
  const header = 'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect\n';
  const invoke = async csv => {
    await writeFile(join(dir,'test.jtl'), header + csv);
    return run(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:15000});
  };
  await invoke('1700000000000,-1,,503,Unavailable,group-1,false,10,1,1,0,0\n'+
    '1700000000100,8,[empty],200,OK,group-1,true,10,1,1,0,0\n');
  const filename=(await readdir(join(dir,'out'))).find(f=>f.startsWith('maxoperf-kpi') && f.endsWith('.ldjson'));
  const rows=(await readFile(join(dir,'out',filename),'utf8')).trim().split('\n').map(JSON.parse).filter(r=>r.outcome==='all');
  assert.deepEqual(rows.map(r=>r.label).sort(),['COMBINED','[empty]']);
  for (const row of rows) {
    assert.deepEqual([row.count,row.succ,row.fail,row.sum_rt_ms],[2,1,1,8]);
    assert.deepEqual(row.rt_hist,{'0':1,'8':1});
  }
  for(const [elapsed,stamp,latency,diagnostic] of [['',1,0,'elapsed'],['NaN',1,0,'elapsed'],['-Infinity',1,0,'elapsed'],[1,-1,0,'timestamp'],[1,1,-1,'latency']])
    await assert.rejects(invoke([stamp,elapsed,'label',200,'OK','g-1',true,1,1,1,latency,0].join(',')+'\n'),
      e=>e.code===1 && (e.stdout+e.stderr).includes('Invalid replay '+diagnostic));
});
