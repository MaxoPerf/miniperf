// tier: e2e
// Every matrix file keeps its recorded outcomes while a new criterion decides the CI exit code (TASK-1956 AC5).
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const root=new URL('./fixtures/import-matrix/',import.meta.url);
const {rows}=JSON.parse(await readFile(new URL('matrix.json',root),'utf8'));
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

for(const row of rows)test(row.format+' keeps its outcomes under a failing and a passing criterion',{timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'matrix-criteria-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await copyFile(new URL(row.file,root),join(dir,row.file));
  const run=async(name,criterion,status,monitor,allow=[])=>{
    await writeFile(join(dir,name+'.json'),JSON.stringify({settings:{'artifacts-dir':name},
      execution:[{executor:'external-results-loader','data-file':row.file,'data-format':row.format,scenario:{}}],
      ...(monitor&&{services:[monitor]}),
      reporting:[{module:'passfail',criteria:[criterion]}]}));
    const out=spawnSync(process.execPath,[cli,'-n',...allow,name+'.json'],{cwd:dir,encoding:'utf8',timeout:30000});
    assert.equal(out.status,status,out.stdout+out.stderr);
    const totals={};
    for(const line of (await readFile(join(dir,name,'maxoperf-kpis.ldjson'),'utf8')).split('\n').filter(Boolean)){
      const kpi=JSON.parse(line);
      const key=kpi.label+' '+kpi.sample_kind+' '+kpi.outcome;
      totals[key]=(totals[key]??0)+kpi.count;
    }
    return totals;
  };
  const passing=await run('passing','hits>1000000',0);
  // Criteria count transactions unless a tier is named. Request-level files need their own tier.
  const tier=Object.keys(passing).some(key=>key.includes(' transaction '))?'transaction':'request';
  // ab-tsv timings are unclassified but still count as hits.
  assert.deepEqual(await run('failing',{subject:'hits',condition:'>',threshold:0,tier},3),passing);
  // A monitoring signal alone can fail the imported run, without changing its recorded outcomes.
  const monitor={module:'monitoring',criteria:[{source:'queue',metric:'lag',above:10}],command:[{label:'queue',metric:'lag',
    interval:'1h',unit:'count',field:'reading',command:[process.execPath,'-e','console.log(JSON.stringify({reading:11}))']}]};
  assert.deepEqual(await run('monitored','hits>1000000',3,monitor,['--allow-monitor','command']),passing);
});
