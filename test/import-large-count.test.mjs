// tier: e2e
// A file with more samples than the result buffer must import completely (TASK-1956 AC6).
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

test('a JMeter CSV with 150,000 samples imports every sample once',{timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'import-count-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const rows=['timeStamp,elapsed,label,responseCode,success,responseMessage'];
  for(let i=0;i<150000;i++)rows.push(`${1710000000000+i},25,Cart,${i%100?200:503},${i%100>0},OK`);
  await writeFile(join(dir,'large.jtl'),rows.join('\n')+'\n');
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},execution:[{executor:'external-results-loader','data-file':'large.jtl','data-format':'jmeter-csv',scenario:{}}]}));
  const out=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../dist/cli.js',import.meta.url)),'-n','run.json'],{cwd:dir,maxBuffer:1<<24});
  assert.match(out.stdout+out.stderr,/150000 samples/);
  const kpis=(await readFile(join(dir,'out/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const total=outcome=>kpis.filter(row=>row.label==='Cart'&&row.outcome===outcome&&row.sample_kind==='transaction').reduce((n,row)=>n+row.count,0);
  assert.equal(total('all'),150000);
  assert.equal(150000-total('passed'),1500);
});

// The same line format must not be capped below the block-read bound while uncapped above it.
test('a line-format file under 16 MiB with more than 100,000 samples imports every sample',{timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'import-count-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const row=JSON.stringify({kind:'request',label:'B',timestampMs:1711000000000,elapsedMs:6,outcome:'passed',code:'200',message:'',size:0,users:2,status:200});
  const body=(row+'\n').repeat(100500);
  assert.ok(body.length<16*1024*1024);
  await writeFile(join(dir,'requests.ldjson'),body);
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},execution:[{executor:'external-results-loader','data-file':'requests.ldjson','data-format':'locust-requests',scenario:{}}]}));
  await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../dist/cli.js',import.meta.url)),'-n','run.json'],{cwd:dir,maxBuffer:1<<24});
  const kpis=(await readFile(join(dir,'out/maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(kpis.filter(r=>r.label==='B'&&r.outcome==='all').reduce((n,r)=>n+r.count,0),100500);
});
