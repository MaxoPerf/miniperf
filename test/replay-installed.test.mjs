// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
test('packed installed CLI replays weighted KPI rows and enforces criteria', {timeout:90000},t=>{
 const dir=mkdtempSync(join(tmpdir(),'replay-install-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const home=join(dir,'home'),project=join(dir,'project'),prepare=join(dir,'prepare');mkdirSync(home);mkdirSync(project);mkdirSync(prepare);const npmEnv={...process.env,npm_config_cache:join(dir,'npm-cache')};
 const pack=folder=>join(dir,JSON.parse(execFileSync('npm',['pack','--json','--ignore-scripts','--pack-destination',dir],{cwd:folder,encoding:'utf8',env:npmEnv}))[0].filename);
 const sdk=pack(join(root,'packages/sdk')),pkg=pack(root);writeFileSync(join(project,'package.json'),'{"name":"replay-fixture","version":"1.0.0","private":true}');
 copyFileSync(join(project,'package.json'),join(prepare,'package.json'));execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund','--prefer-offline',sdk,pkg],{cwd:prepare,stdio:'pipe',env:npmEnv});for(const name of ['package.json','package-lock.json'])copyFileSync(join(prepare,name),join(project,name));execFileSync('npm',['ci','--ignore-scripts','--no-audit','--no-fund','--offline'],{cwd:project,stdio:'pipe',env:npmEnv});
 const base={schema_version:1,source_kind:'kpi',timestamp:1700000000,scenario_id:'cart',scenario_ref:'cart',executor:'jmeter',label:'checkout',sample_kind:'transaction'};
 const row=(outcome,count,sum,sumsq,hist,min,max)=>({...base,outcome,count,sum_rt_ms:sum,sumsq_rt_ms:sumsq,min_rt_ms:min,max_rt_ms:max,rt_hist:hist});
 const rows=[row('all',4,130,10300,{'10':3,'100':1},10,100),row('passed',3,30,300,{'10':3},10,10),row('failed_assertion',1,100,10000,{'100':1},100,100)];writeFileSync(join(project,'kpi.ldjson'),rows.map(JSON.stringify).join('\n')+'\n');
 writeFileSync(join(project,'side.xml'),'<?xml version="1.0"?><testResults><httpSample t="10" ts="1700000000000" s="false" lb="checkout" rc="200" rm="OK"><assertionResult><failure>true</failure><failureMessage>missing</failureMessage></assertionResult></httpSample></testResults>');
 const cfg={settings:{'artifacts-dir':join(project,'artifacts')},execution:[{executor:'external-results-loader','data-file':'kpi.ldjson','errors-file':'side.xml',scenario:'x'}],scenarios:{x:{}},services:[{module:'passfail',criteria:['fail>20%']}]};writeFileSync(join(project,'run.json'),JSON.stringify(cfg));
 const result=spawnSync(process.execPath,[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'-n','run.json'],{cwd:project,encoding:'utf8',timeout:30000,env:{...process.env,HOME:home}});assert.equal(result.status,3,result.stdout+result.stderr);const written=readFileSync(join(project,'artifacts','maxoperf-kpis.ldjson'),'utf8').trim().split('\n').map(JSON.parse);assert.equal(written.length,3);assert.equal(written[0].count,4);assert.deepEqual(written[0].rt_hist,{'10':3,'100':1});assert.equal(JSON.parse(readFileSync(join(project,'artifacts','maxoperf-errors.ldjson'),'utf8')).sample_count,1);
 const err={schema_version:1,source_kind:'error',aggregation:'1s',timestamp:1700000000,scenario_id:'cart',scenario_ref:'cart',executor:'jmeter',label:'checkout',responseCode:'503',responseMessage:'unavailable',errorType:'error',sample_count:2};writeFileSync(join(project,'errors.ldjson'),JSON.stringify(err)+'\n');cfg.settings['artifacts-dir']=join(project,'error-artifacts');cfg.execution[0]['data-file']='errors.ldjson';delete cfg.execution[0]['errors-file'];delete cfg.services;writeFileSync(join(project,'errors-run.json'),JSON.stringify(cfg));const second=spawnSync(process.execPath,[join(project,'node_modules/@maxoperf/miniperf/dist/cli.js'),'-n','errors-run.json'],{cwd:project,encoding:'utf8',timeout:30000,env:{...process.env,HOME:home}});assert.equal(second.status,0,second.stdout+second.stderr);assert.equal(JSON.parse(readFileSync(join(project,'error-artifacts','maxoperf-errors.ldjson'),'utf8')).sample_count,2);
});
