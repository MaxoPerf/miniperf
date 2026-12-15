import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {loadInspection} from '../dist/inspect.js';

// TASK-1912 AC2: known passes, assertion failures and response-code failures through real load engines.
// Native samples are read independently of MiniPerf's aggregation and compared with the attributed LDJSON,
// histogram bins, two-worker merged p95/p99, retained counts and the filtered (passed only) report.
const N=5, labels=['ok','assert','code'], delay={ok:5,assert:30,code:60};
const env=process.env;
const gatlingProject=env.MINIPERF_GATLING_PROJECT;

const dirFiles=async(dir,prefix)=>join(dir,(await readdir(dir)).find(n=>n.startsWith(prefix)));
const engines={
  jmeter:{skip:!env.MINIPERF_JMETER_PATH,assertFails:true,
    async native(art){
      const xml=await readFile(join(await dirFiles(art,'jmeter-'),'samples.jtl'),'utf8');
      return [...xml.matchAll(/<httpSample t="(\d+)"[^>]*? lb="(\w+)"/g)].map(m=>({label:m[2],ms:Number(m[1])}));
    }},
  k6:{skip:!env.MINIPERF_K6_PATH,assertFails:false, // k6 checks are not sample failures
    async native(art){
      const raw=await readFile(join(await dirFiles(art,'k6-'),'samples.jsonl'),'utf8');
      return raw.trim().split('\n').map(JSON.parse).filter(r=>r.type==='Point'&&r.metric==='http_req_duration')
        .map(r=>({label:r.data.tags.name,ms:r.data.value}));
    }},
  // Locust shares `iterations` as a total request cap, so three labels need three times as many.
  locust:{skip:!env.MINIPERF_LOCUST_PATH,assertFails:true,exit:1,iterations:3*N,sampleKind:'request',
    async native(art){
      const raw=await readFile(join(await dirFiles(art,'locust-'),'samples.jsonl'),'utf8');
      return raw.trim().split('\n').map(JSON.parse).filter(r=>r.kind==='request').map(r=>({label:r.label,ms:r.elapsedMs}));
    }},
  // Vegeta has no body assertions and deletes its binary results, so a pass-through wrapper keeps a copy.
  vegeta:{skip:!env.MINIPERF_VEGETA_PATH,assertFails:false,noAssert:true,exit:0,sampleKind:'request',load:{throughput:3*N,'hold-for':'1s'},
    async wrap(cwd){
      const path=join(cwd,'vegeta');
      await writeFile(path,`#!/bin/sh
"${env.MINIPERF_VEGETA_PATH}" "$@"; rc=$?
for a in "$@"; do case "$a" in -output=*) cp "\${a#-output=}" "${cwd}/native.bin";; esac; done
exit $rc
`,{mode:0o755});
      return {MINIPERF_VEGETA_PATH:path};
    },
    async native(art){
      const raw=execFileSync(env.MINIPERF_VEGETA_PATH,['encode','--to','json',join(art,'..','native.bin')],{encoding:'utf8'});
      return raw.trim().split('\n').map(JSON.parse).map(r=>({label:new URL(r.url).pathname.slice(1),ms:r.latency/1e6}));
    }},
  // Gatling 3.13 writes a binary simulation.log, so only the server's own hits and delays are independent.
  gatling:{skip:!gatlingProject||!env.MINIPERF_GATLING_PATH,assertFails:true,native:null},
};

// Independent of src/hdr.ts: whole milliseconds; every value here is far below the 2048 ms exact range.
// Transaction rows truncate to the millisecond; request rows round half to even (as the reference does).
const bins={transaction:ms=>Math.floor(Math.round(ms*1000)/1000),
  request:ms=>{const low=Math.floor(ms);return ms-low===0.5?low+low%2:Math.round(ms);}};
const histogram=(values,kind='transaction')=>values.reduce((h,v)=>{const b=bins[kind](v);h[b]=(h[b]??0)+1;return h;},{});
const merge=rows=>rows.reduce((h,r)=>{for(const [k,n] of Object.entries(r.rt_hist))h[k]=(h[k]??0)+n;return h;},{});
function percentile(hist,p){
  const entries=Object.entries(hist).map(([k,n])=>[Number(k),n]).sort((a,b)=>a[0]-b[0]);
  const rank=Math.ceil(entries.reduce((s,[,n])=>s+n,0)*p/100);let seen=0;
  for(const [k,n] of entries){seen+=n;if(seen>=rank)return k;}
}

function run(cwd,extra){
  return new Promise(done=>{
    const clean=Object.fromEntries(Object.entries(env).filter(([k])=>!k.startsWith('MAXOPERF_')));
    const c=spawn(process.execPath,[resolve('dist/cli.js'),'t.yml'],{cwd,env:{...clean,...extra,HOME:cwd},stdio:['ignore','pipe','pipe']});
    let out='';c.stdout.on('data',d=>out+=d);c.stderr.on('data',d=>out+=d);c.on('close',code=>done({code,out}));
  });
}

for(const [name,engine] of Object.entries(engines)){
  test(`${name}: passes, assertion and code failures survive into LDJSON, bins, merged percentiles and the passed view`,
    {skip:engine.skip&&`Requires native ${name}`,timeout:180000},async t=>{
    const hits={ok:0,assert:0,code:0};
    const server=createServer((req,res)=>{
      const label=req.url.slice(1);hits[label]++;
      setTimeout(()=>{res.writeHead(label==='code'?500:200,{'content-type':'text/plain'});res.end(label==='assert'?'bad':'ok');},delay[label]);
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const dir=await mkdtemp(join(tmpdir(),`matrix-${name}-`));
    t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
    const base=`http://127.0.0.1:${server.address().port}`;
    const workers=[];
    for(const worker of ['a','b']){
      const cwd=join(dir,worker);await mkdir(cwd);
      const requests=labels.map(label=>({url:`${base}/${label}`,label,...(label!=='code'&&!engine.noAssert&&{assert:[{contains:['ok']}]})}));
      let scenario={requests};
      if(name==='k6'){
        await writeFile(join(cwd,'s.js'),`import http from 'k6/http'; import {check} from 'k6';
export default function(){ for (const p of ${JSON.stringify(labels)}) { const r=http.get('${base}/'+p,{tags:{name:p}}); check(r,{body:x=>x.body==='ok'}); } }`);
        scenario={script:'s.js'};
      }
      await writeFile(join(cwd,'t.yml'),JSON.stringify({execution:[{executor:name,scenario:'s',...(engine.load??{iterations:engine.iterations??N,concurrency:1})}],
        scenarios:{s:scenario},settings:{'artifacts-dir':'./art'}}));
      const {code,out}=await run(cwd,await engine.wrap?.(cwd));
      assert.equal(code,engine.exit??0,out);
      const art=join(cwd,'art');
      const kpis=(await readFile(join(art,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse).filter(r=>labels.includes(r.label));
      const native=engine.native&&await engine.native(art);
      workers.push({art,kpis,native});
    }
    assert.deepEqual(hits,{ok:2*N,assert:2*N,code:2*N});
    const table=[];
    for(const label of labels){
      const failed=label==='code'||(label==='assert'&&engine.assertFails);
      const outcome=!failed?'passed':label==='code'?'failed_error_code':'failed_assertion';
      for(const {art,kpis,native} of workers){
        const rows=kind=>kpis.filter(r=>r.label===label&&r.outcome===kind);
        const total=list=>list.reduce((s,r)=>s+r.count,0);
        assert.equal(total(rows('all')),N,`${label} retained`);
        assert.equal(total(rows(outcome)),N,`${label} ${outcome}`);
        for(const other of ['passed','failed_assertion','failed_error_code'].filter(o=>o!==outcome))assert.equal(total(rows(other)),0,`${label} has no ${other}`);
        assert.equal(rows('all').reduce((s,r)=>s+r.fail,0),failed?N:0);
        const {aggregate}=await loadInspection(art);
        assert.equal(aggregate.snapshot({label,sampleKind:engine.sampleKind}).count,N);
        const passed=aggregate.snapshot({label,outcome:'passed',sampleKind:engine.sampleKind});
        assert.equal(passed.count,failed?0:N,`${label} passed view`);
        if(native){
          const values=native.filter(s=>s.label===label).map(s=>s.ms);
          assert.equal(values.length,N);
          assert.deepEqual(merge(rows('all')),histogram(values,engine.sampleKind),`${label} bins`);
        }
      }
      const merged=merge(workers.flatMap(w=>w.kpis.filter(r=>r.label===label&&r.outcome==='all')));
      const independent=engine.native&&histogram(workers.flatMap(w=>w.native.filter(s=>s.label===label).map(s=>s.ms)),engine.sampleKind);
      for(const p of [95,99]){
        if(independent)assert.equal(percentile(merged,p),percentile(independent,p),`${label} merged p${p}`);
        // Target latency is retained: nothing reports faster than the server's own delay.
        assert.ok(percentile(merged,p)>=delay[label]-1,`${label} p${p} below server delay`);
      }
      table.push({engine:name,label,outcome,retained:Object.values(merged).reduce((a,b)=>a+b,0),p95:percentile(merged,95),p99:percentile(merged,99),
        native_p95:independent?percentile(independent,95):'n/a'});
    }
    t.diagnostic(JSON.stringify(table));
  });
}
