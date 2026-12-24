// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {consolidatedLabels} from '../dist/consolidator-filter.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
test('label folding is per reader, case-sensitive for ignore and preserves the sample tier',()=>{
  const project=consolidatedLabels({modules:{consolidator:{'generalize-labels':1,'ignore-labels':['skip']}}});
  const sample=(label,id='one',sampleKind='transaction')=>({kind:'observation',scenarioId:id,executor:'jmeter',sampleKind,label,timestamp:1000});
  assert.equal(project(sample('skip sample')),undefined);
  assert.equal(project(sample('cart-1')).label,'cart-1');
  assert.equal(project(sample('cart-2')).label,'cart-1');
  assert.equal(project(sample('CART-1')).label,'CART-1');
  assert.equal(project(sample('cart-2','two')).label,'cart-2');
  assert.equal(project(sample('skip sample','one','request')).label,'skip sample');
  assert.equal(project(sample('Skip sample','three')).label,'Skip sample');
  const wider=consolidatedLabels({modules:{consolidator:{'generalize-labels':4}}});
  assert.equal(wider(sample('checkout cart item number 100')).label,'checkout cart item number 100');
  assert.equal(wider(sample('checkout cart item number 101')).label,'checkout cart item number 100');
  assert.equal(wider(sample('billing')).label,'billing');
  const disabled=consolidatedLabels({modules:{consolidator:{'generalize-labels':0,'ignore-labels':[]}}});
  assert.equal(disabled(sample('ignore sample')).label,'ignore sample');
  assert.equal(disabled(sample('')).label,'[empty]');
});

// feature: workloadKeys/ramp-up-exclude
test('native JTL, saved replay, current intervals and cumulative ramp criteria',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-fold-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,threadName,success,bytes,grpThreads,allThreads,Latency,Connect';
  await writeFile(join(dir,'raw.jtl'),[header,
    '1700000000001,10,ignore health,500,bad,group-1,false,10,1,1,0,0',
    '1700000000020,11,cart-1,503,bad,group-1,false,10,1,1,0,0',
    '1700000002030,12,cart-2,200,OK,group-1,true,10,1,1,0,0',''].join('\n'));
  async function run(name,file,rules) {
    const config={settings:{'artifacts-dir':name,'ramp-up-exclude':true,'check-interval':'10ms'},
      modules:{consolidator:{'generalize-labels':1}},execution:[{executor:'external-results-loader',scenario:{'data-file':file},'data-file':file,'ramp-up':'1s','results-timeout':'10ms'}],
      reporting:[{module:'passfail',criteria:rules},{module:'final-stats','dump-csv':name+'.csv'}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    return spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:dir,encoding:'utf8',timeout:20000});
  }
  for(const [name,file] of [['live','raw.jtl'],['saved','live/maxoperf-kpis.ldjson']]){
    const res=await run(name,file,['fail>0, continue as failed']);
    assert.equal(res.status,0,res.stdout+res.stderr);
    const rows=(await readFile(join(dir,name,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.deepEqual(rows.filter(r=>r.label!=='COMBINED' && r.outcome==='all').map(r=>[r.timestamp,r.label,r.count,r.fail]),[
      [1700000000,'cart-1',1,1],[1700000002,'cart-1',1,0]]);
    const inspected=spawnSync(process.execPath,[cli,'inspect',name,'--filter=all'],{cwd:dir,encoding:'utf8'});
    assert.equal(inspected.status,0,inspected.stderr+inspected.stdout);
    const summary=JSON.parse(inspected.stdout).summary;
    assert.equal(summary.count,1);assert.equal(summary.knownFailures,0);assert.equal(summary.sumRtMs,12);
  }
  const timed=await run('timed','raw.jtl',['fail>0 for 1s, continue as failed']);
  assert.equal(timed.status,3,timed.stdout+timed.stderr);
});
