// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ResultAggregator} from '../dist/results.js';
import {replayGauge} from '../dist/replay-concurrency.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

test('closed seconds sum active reader maxima and carry only a silent reader’s last labels', () => {
  const aggregate = new ResultAggregator('west');
  const east = new ResultAggregator('east');
  const add = (data, timestampMs, label, value, reader = 'a') => data.add({
    timestampMs, label, scenarioId:'same', executor:'external-results-loader', sampleKind:'transaction',
    outcome:'passed', elapsedMs:10, concurrency:value, partitionId:reader, [replayGauge]:{source:reader,value}
  });
  // Two runners use the same local reader ID. Samples arrive out of event-time order.
  add(aggregate,2200,'cart',1);
  add(aggregate,1200,'cart',9);
  add(aggregate,1300,'buy',2);
  add(east,1100,'cart',4);
  add(east,3100,'buy',12);
  add(aggregate,4100,'cart',0);
  aggregate.merge(east);
  const point = (label, second) => {
    const summary = aggregate.snapshot({label, ...(second && {fromMs:second,toMs:second+1000})});
    return aggregate.reportConcurrency(summary,label,second);
  };
  assert.deepEqual([1000,2000,3000,4000].map(second => point(undefined,second)),[13,5,13,12]);
  // At 3000 west's latest point only contains cart. At 4000 east has replaced cart with buy.
  assert.equal(point('buy',3000),12);
  assert.equal(point('cart',4000),0);
  assert.equal(point(),13);
  assert.equal(point('cart'),13);
  assert.equal(aggregate.snapshot().concurrency,12);
  assert.deepEqual(aggregate.snapshot().rtHist,{'10':6});
  aggregate.add({timestampMs:1200,scenarioId:'native',executor:'stub',label:'cart',sampleKind:'transaction',
    elapsedMs:20,outcome:'passed',concurrency:1,partitionId:'native'});
  assert.equal(point(),null);
  assert.equal(point('buy'),12);
});

test('a later point can lower the current gauge, a late row revises the peak and missing coverage stays unavailable', () => {
  const aggregate = new ResultAggregator();
  const add = (timestampMs,value) => aggregate.add({timestampMs,scenarioId:'a',executor:'external-results-loader',
    label:'cart',sampleKind:'transaction',elapsedMs:1,outcome:'passed', [replayGauge]:{source:'reader',value},
    ...(value !== null && {concurrency:value,partitionId:'reader'})});
  const cumulative = () => aggregate.reportConcurrency(aggregate.snapshot());
  add(1010,4);
  assert.equal(cumulative(),4);
  add(2010,0);
  assert.equal(cumulative(),4);
  assert.equal(aggregate.snapshot().concurrency,0);
  add(1050,8);
  assert.equal(cumulative(),8);
  add(3010,null);
  assert.equal(cumulative(),null);
});

const execute = promisify(execFile);
const cli = resolve('dist/cli.js');
test('JTL final CSV/XML and cumulative criteria use the reader peaks while saved readings retain each host', async t => {
  const dir = await mkdtemp(join(tmpdir(),'jtl-peaks-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const header = 'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect,Hostname';
  const save = (name, rows) => writeFile(join(dir,name+'.jtl'),[header,...rows.map(([t,label,vu,host]) =>
    [1700000000000+t,10,label,200,'OK','workers-1',true,1,77,vu,5,0,host].join(','))].join('\n')+'\n');
  await save('a',[[2010,'checkout',1,'west'],[10,'checkout',9,'west'],[280,'other',2,'east'],[2199,'free',1,'west']]);
  await save('b',[[111,'checkout',4,'west'],[122,'checkout',4,'west']]);
  const cfg = {settings:{'artifacts-dir':'out'}, execution:['a','b'].map(id => ({
    executor:'external-results-loader','data-file':id+'.jtl','scenario-id':id,scenario:{'data-file':id+'.jtl'}
  })),reporting:[{module:'final-stats','dump-csv':'summary.csv','dump-xml':'summary.xml'},
    {module:'passfail',criteria:['concurrency>12, continue as failed']}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(cfg));
  await assert.rejects(execute(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000}),err => err.code===3);
  const [head,...lines] = (await readFile(join(dir,'summary.csv'),'utf8')).trimEnd().split('\n').map(l=>l.split(','));
  const column = head.indexOf('concurrency');
  assert.deepEqual(Object.fromEntries(lines.map(row=>[row[0],Number(row[column])])),{'':13,checkout:13,other:2,free:1});
  assert.match(await readFile(join(dir,'summary.xml'),'utf8'), /<Group label="">[^]*?<concurrency value="13">/);
  const kpi = (await readdir(join(dir,'out'))).find(f=>f.startsWith('maxoperf-kpi'));
  const rows = (await readFile(join(dir,'out',kpi),'utf8')).trim().split('\n').map(JSON.parse);
  // Latest west=1 and east=2 in reader A, west=4 in reader B.
  assert.equal(summarizeKpiRows(rows).concurrency,7);
});

test('a cumulative concurrency criterion excludes the ramp while its current interval still counts', async t => {
  const dir = await mkdtemp(join(tmpdir(),'jtl-ramp-peak-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const header = 'timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect';
  const lines = [[1,13],[2010,5],[3010,2]].map(([ms,users]) =>
    [1700000000000+ms,10,'cart',200,'OK','workers-1',true,1,users,users,4,0].join(','));
  await writeFile(join(dir,'raw.jtl'),[header,...lines,''].join('\n'));
  for (const [index, [rule, exit]] of [
    ['concurrency>4, continue as failed',3], ['concurrency>7, continue as failed',0],
    ['concurrency>9 for 1s, continue as failed',3]
  ].entries()) {
    const config = {
      settings:{'artifacts-dir':'out-'+index,'ramp-up-exclude':true,'check-interval':'10ms'},
      execution:[{executor:'external-results-loader','data-file':'raw.jtl',scenario:{'data-file':'raw.jtl'},
        'ramp-up':'2s','results-timeout':'10ms'}],
      reporting:[{module:'final-stats','dump-csv':index+'.csv'},{module:'passfail',criteria:[rule]}]
    };
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    const result = execute(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000});
    if (exit) await assert.rejects(result,err=>err.code===exit);
    else await result;
    const [header,...records]=(await readFile(join(dir,index+'.csv'),'utf8')).trimEnd().split('\n').map(line=>line.split(','));
    for (const row of records) {
      assert.equal(Number(row[header.indexOf('throughput')]),2);
      assert.equal(Number(row[header.indexOf('concurrency')]),5);
    }
    assert.equal(records.length,2);
  }
});
