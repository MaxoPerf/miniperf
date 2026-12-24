// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AbSingleResponse } from '../dist/executors/classic/ab-status.js';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const execute = promisify(execFile);

test('rejects duplicate status diagnostics, partial headers and native failure counters', () => {
  const start='This is ApacheBench, Version 2.3 <$Revision: 1923142 $>\nLOG: header received:\n';
  const end='\nLOG: Response code = 200\n..done\nComplete requests: 1\nFailed requests: 0\n';
  const header='HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n';
  const read=text=>{ const evidence=new AbSingleResponse();evidence.append(Buffer.from(text));return evidence.finish(); };
  assert.equal(read(start+header+'ok'+end).code,'200');
  // Releases without a source revision end the version line right after 2.3.
  assert.equal(read(start.replace(/ <\$Revision[^>]*>/,'')+header+'ok'+end).code,'200');
  assert.equal(read(start.replace(/Version 2\.3[^\n]*/,'Version 2.30')+header+'ok'+end).code,undefined);
  for(const sample of [start+header+'\nLOG: Response code = 200\n'+end,start+header.slice(0,-2)+end,
    start+header+end.replace('Failed requests: 0','Failed requests: 1'),start+header+end+'Write errors: 1\n',
    start+header+end.replace('code = 200','code = 201'),start+header+'x'.repeat(70000)+end]) assert.equal(read(sample).code,undefined);
});

test('native AB single-response histograms exclude the slow failure and concurrent mixed samples remain unavailable', {
  skip:!process.env.MINIPERF_AB_PATH,timeout:30000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ab-populations-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const observed=[], mixedCodes=[503,200,200,503,200,200], delays=[220,330,20,170,65,95];
  let active=0, peak=0, index=0;
  const server=createServer((req,res)=>{
    const mixed=req.url==='/mixed', i=mixed?index++:0;
    const status=mixed?mixedCodes[i]:req.url==='/slow'?503:200;
    const delay=mixed?delays[i]:status===503?250:15;
    active++;
    peak=Math.max(peak,active);
    setTimeout(()=>{
      observed.push([req.url,status,req.headers['x-fixture']]);
      res.writeHead(status,{'Content-Length':8,'X-Response-Fixture':'response-marker'});
      res.end('bodymark');
      active--;
    },delay);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const base='http://127.0.0.1:'+server.address().port;
  const scenario=path=>({requests:[{url:base+'/'+path,label:path,headers:{'X-Fixture':'request-marker'}}]});
  async function run(name,execution,scenarios) {
    const out=join(dir,name), config=join(dir,name+'.yml');
    await writeFile(config,JSON.stringify({execution,scenarios,settings:{'artifacts-dir':out},
      reporting:[{module:'passfail',criteria:['fail>0, continue as failed']},
        {module:'junit-xml','data-source':'pass-fail',filename:join(out,'criteria.xml')}]}));
    let exit=0;
    try{await execute(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir}});}
    catch(error){exit=error.code;}
    const files=await readdir(out,{recursive:true});
    const rows=(await readFile(join(out,files.find(f=>f.startsWith('maxoperf-kpis.'))),'utf8')).trim().split('\n').map(JSON.parse);
    const logs=await Promise.all(files.filter(f=>f.endsWith('stdout.log')).map(f=>readFile(join(out,f),'utf8')));
    for(const log of logs) assert.doesNotMatch(log,/request-marker|response-marker|bodymark/);
    return {exit,rows,criteria:await readFile(join(out,'criteria.xml'),'utf8')};
  }
  const singles=await run('singles',[{executor:'ab',scenario:'fast'},{executor:'ab',scenario:'slow'}],
    {fast:scenario('fast'),slow:scenario('slow')});
  assert.equal(singles.exit,3);
  assert.match(singles.criteria,/pass\/fail criteria triggered/);
  assert.deepEqual(observed.map(r=>r.slice(0,2)).sort(),[['/fast',200],['/slow',503]]);
  const passed=summarizeKpiRows(singles.rows,{outcome:'passed'}),failed=summarizeKpiRows(singles.rows,{outcome:'failed_error_code'});
  assert.equal(passed.count,1);assert.equal(failed.count,1);
  assert.ok(failed.p95Ms>=225 && passed.p95Ms<failed.p95Ms);
  assert.deepEqual(passed.rtHist,summarizeKpiRows(singles.rows,{label:'fast'}).rtHist);
  const mixed=await run('concurrent',[{executor:'ab',scenario:'mixed',concurrency:3,iterations:2}],{mixed:scenario('mixed')});
  assert.equal(peak,3);
  assert.equal(mixed.exit,0);
  assert.match(mixed.criteria,/Criterion data unavailable/);
  assert.equal(observed.filter(([path,status])=>path==='/mixed' && status===503).length,2);
  assert.ok(observed.every(([, , header])=>header==='request-marker'));
  assert.equal(summarizeKpiRows(mixed.rows).count,6);
  assert.equal(summarizeKpiRows(mixed.rows,{outcome:'passed'}).p95Ms,null);
  assert.equal(summarizeKpiRows(mixed.rows,{outcome:'passed'}).segmentation,'unavailable');
});
