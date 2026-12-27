// tier: e2e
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
  // ApacheBench runs one request per execution. Its GNUplot report is the native record.
  ab:{skip:!env.MINIPERF_AB_PATH,noAssert:true,
    config:(base)=>({execution:labels.map(label=>({executor:'ab',scenario:label,iterations:N,concurrency:1})),
      scenarios:Object.fromEntries(labels.map(label=>[label,{requests:[{url:`${base}/${label}`,label}]}]))}),
    async native(art){
      const out=[];
      for(const dir of (await readdir(art)).filter(n=>n.startsWith('ab-'))){
        const label=(await readFile(join(art,dir,'stderr.log'),'utf8')+await readFile(join(art,dir,'stdout.log'),'utf8')).match(/Document Path:\s+\/(\w+)/)?.[1];
        const lines=(await readFile(join(art,dir,'samples.tsv'),'utf8')).trim().split('\n').slice(1);
        out.push(...lines.map(l=>({label,ms:Number(l.split('\t')[4])})));
      }
      return out;
    }},
  // Siege takes URLs only: no labels and no body assertions. It prints whole hundredths of a second.
  siege:{skip:!env.MINIPERF_SIEGE_PATH,noAssert:true,resolution:10,iterations:3*N,key:(base,label)=>`${base}/${label}`,
    config:(base)=>({execution:[{executor:'siege',scenario:'s',iterations:3*N,concurrency:1}],
      scenarios:{s:{requests:labels.map(label=>({url:`${base}/${label}`}))}}}),
    async native(art){
      const out=await readFile(join(await dirFiles(art,'siege-'),'stdout.log'),'utf8');
      return [...out.matchAll(/HTTP\/1\.1,(\d{3}),\s*([\d.]+),[^,]*,https?:\/\/[^/]+\/(\w+),/g)]
        .map(m=>({label:m[3],ms:Math.round(Number(m[2])*1000)}));
    }},
  // Grinder records that a test failed, not why.
  grinder:{skip:!env.MINIPERF_GRINDER_HOME||!env.MINIPERF_GRINDER_JAVA,assertFails:true,unclassified:true,exit:0,
    async config(base,cwd){
      await writeFile(join(cwd,'g.py'),`from net.grinder.script import Test
from java.net import URL
def call(label):
  c=URL("${base}/"+label).openConnection()
  assert c.getResponseCode() == 200
  s=c.getInputStream()
  body=""
  b=s.read()
  while b >= 0:
    body+=chr(b)
    b=s.read()
  assert body == "ok"
tests=[Test(i+1,label).wrap(lambda l=label: call(l)) for i,label in enumerate(["ok","assert","code"])]
class TestRunner:
  def __call__(self):
    for t in tests:
      try: t()
      except AssertionError: pass
`);
      return {execution:[{executor:'grinder',scenario:'s',iterations:N,concurrency:1}],scenarios:{s:{script:'g.py'}}};
    },
    async native(art){
      const dir=await dirFiles(art,'grinder-'), out=[];
      for(const file of (await readdir(dir)).filter(n=>n.endsWith('-data.log'))){
        const [head,...rows]=(await readFile(join(dir,file),'utf8')).trim().split('\n').map(l=>l.split(',').map(v=>v.trim()));
        const test=head.indexOf('Test'), time=head.indexOf('Test time'), errors=head.indexOf('Errors');
        out.push(...rows.map(r=>({label:labels[Number(r[test])-1],ms:Number(r[time]),error:r[errors]!=='0'})));
      }
      return out;
    }},
  // Molotov scenarios are picked by weight, so each label gets its own execution. Its listener report is the record.
  molotov:{skip:!env.MINIPERF_MOLOTOV_PATH,assertFails:true,exit:0,
    async config(base,cwd){
      for(const label of labels)await writeFile(join(cwd,`${label}.py`),`from molotov import scenario

@scenario(name="${label}")
async def run_${label}(session):
    async with session.get("${base}/${label}") as resp:
        resp.raise_for_status()
        assert await resp.text() == "ok"
`);
      return {execution:labels.map(label=>({executor:'molotov',scenario:label,iterations:N,concurrency:1})),
        scenarios:Object.fromEntries(labels.map(label=>[label,{script:`${label}.py`}]))};
    },
    async native(art){
      const out=[];
      for(const dir of (await readdir(art)).filter(n=>n.startsWith('molotov-'))){
        const raw=await readFile(join(art,dir,'samples.jsonl'),'utf8');
        out.push(...raw.trim().split('\n').map(JSON.parse).filter(r=>r.kind==='transaction').map(r=>({label:r.label,ms:r.elapsedMs})));
      }
      return out;
    }},
  // Tsung has no labels or assertions. A native plan fixes the user count. Its protocol dump is the record.
  tsung:{skip:!env.MINIPERF_TSUNG_PATH,noAssert:true,sampleKind:'transaction',exit:0,key:(base,label)=>`${new URL(base).hostname}/${label}`, // the dump names the host without its port
    async config(base,cwd){
      const {hostname,port}=new URL(base);
      await writeFile(join(cwd,'t.xml'),`<?xml version="1.0"?><!DOCTYPE tsung SYSTEM "${env.MINIPERF_TSUNG_DTD??'/usr/share/tsung/tsung-1.0.dtd'}"><tsung loglevel="notice" version="1.0" dumptraffic="protocol_local" backend="text"><clients><client host="localhost" use_controller_vm="true"/></clients><servers><server host="${hostname}" port="${port}" type="tcp"/></servers><load><arrivalphase phase="1" duration="60" unit="second"><users maxnumber="${N}" interarrival="0.2" unit="second"/></arrivalphase></load><sessions><session name="s" probability="100" type="ts_http">${labels.map(label=>`<request><http url="/${label}" method="GET" version="1.1"/></request>`).join('')}</session></sessions></tsung>`);
      return {execution:[{executor:'tsung',scenario:'s'}],scenarios:{s:{script:'t.xml'}}};
    },
    async native(art){
      const logs=join(await dirFiles(art,'tsung-'),'logs'), run=join(logs,(await readdir(logs))[0]);
      const file=(await readdir(run)).find(n=>n.endsWith('.dump'));
      // date;pid;session;method;host;path;status;bytes;milliseconds;...
      const rows=(await readFile(join(run,file),'utf8')).trim().split('\n').filter(l=>!l.startsWith('#')).map(l=>l.split(';'));
      return rows.map(r=>({label:r[5].slice(1),ms:Number(r[8])}));
    }},
  // An authored Java simulation writes Gatling's own responseTimeInMillis for every request: a native record
  // that does not pass through simulation.log or MiniPerf's binary decoder.
  'gatling-native':{skip:!gatlingProject||!env.MINIPERF_GATLING_PATH,assertFails:true,sampleKind:'request',
    async config(base,cwd){
      const java=join(cwd,'src/test/java');await mkdir(java,{recursive:true});
      await writeFile(join(cwd,'pom.xml'),await readFile(join(gatlingProject,'pom.xml')));
      const calls=labels.map(label=>`exec(http("${label}").get("/${label}").check(responseTimeInMillis().saveAs("rt")${label==='code'?'':',substring("ok").exists()'})).exec(s->record("${label}",s))`).join(',');
      await writeFile(join(java,'MatrixSimulation.java'),`import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
import io.gatling.javaapi.core.*;
import java.nio.file.*;

public class MatrixSimulation extends Simulation {
  static synchronized Session record(String label, Session s) {
    try { Files.writeString(Path.of("${join(cwd,'native.csv')}"), label+","+s.getInt("rt")+"\\n", StandardOpenOption.CREATE, StandardOpenOption.APPEND); }
    catch (Exception e) { throw new RuntimeException(e); }
    return s.remove("rt");
  }
  { setUp(scenario("s").repeat(${N}).on(${calls}).injectOpen(atOnceUsers(1))).protocols(http.baseUrl("${base}")); }
}
`);
      return {execution:[{executor:'gatling',scenario:'s'}],scenarios:{s:{script:'src/test/java/MatrixSimulation.java'}}};
    },
    async native(art){
      const raw=await readFile(join(art,'..','native.csv'),'utf8');
      return raw.trim().split('\n').map(l=>l.split(',')).map(([label,ms])=>({label,ms:Number(ms)}));
    }},
  // Gatling 3.13 writes a binary simulation.log, so the generated plan is checked against the server's hits and delays.
  gatling:{skip:!gatlingProject||!env.MINIPERF_GATLING_PATH,assertFails:true,native:null},
  // An authored simulation records each response time inside Gatling, before MiniPerf reads any result log.
  'gatling-authored':{skip:!gatlingProject||!env.MINIPERF_GATLING_PATH,assertFails:true,sampleKind:'request',
    async config(base,cwd){
      await mkdir(join(cwd,'sim'));
      const request=label=>`exec(http("${label}").get("/${label}")${label==='code'?'':'.check(substring("ok"))'}
        .transformResponse((response, session) -> { record("${label}", response.endTimestamp() - response.startTimestamp()); return response; }))`;
      await writeFile(join(cwd,'sim','Matrix.java'),`import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
import io.gatling.javaapi.core.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;

public class Matrix extends Simulation {
  static synchronized void record(String label, long ms) {
    try {
      Files.writeString(Path.of(${JSON.stringify(join(cwd,'native.tsv'))}), label + "\\t" + ms + "\\n",
        StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    } catch (java.io.IOException error) { throw new java.io.UncheckedIOException(error); }
  }
  {
    setUp(scenario("s").repeat(${N}).on(${labels.map(request).join('.')})
      .injectOpen(atOnceUsers(1))).protocols(http.baseUrl("${base}"));
  }
}
`);
      return {execution:[{executor:'gatling',scenario:'s'}],scenarios:{s:{script:join(cwd,'sim'),simulation:'Matrix'}}};
    },
    async native(art){
      return (await readFile(join(art,'..','native.tsv'),'utf8')).trim().split('\n')
        .map(line=>line.split('\t')).map(([label,ms])=>({label,ms:Number(ms)}));
    }},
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

// feature: executors/jmeter executors/k6 executors/locust executors/vegeta executors/ab executors/siege executors/grinder executors/molotov executors/tsung executors/gatling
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
    const workers=[], key=label=>engine.key?.(base,label)??label, keys=labels.map(key);
    for(const worker of ['a','b']){
      const cwd=join(dir,worker);await mkdir(cwd);
      const requests=labels.map(label=>({url:`${base}/${label}`,label,...(label!=='code'&&!engine.noAssert&&{assert:[{contains:['ok']}]})}));
      let scenario={requests};
      if(name==='k6'){
        await writeFile(join(cwd,'s.js'),`import http from 'k6/http'; import {check} from 'k6';
export default function(){ for (const p of ${JSON.stringify(labels)}) { const r=http.get('${base}/'+p,{tags:{name:p}}); check(r,{body:x=>x.body==='ok'}); } }`);
        scenario={script:'s.js'};
      }
      const plan=await engine.config?.(base,cwd)??{execution:[{executor:name,scenario:'s',...(engine.load??{iterations:engine.iterations??N,concurrency:1})}],scenarios:{s:scenario}};
      await writeFile(join(cwd,'t.yml'),JSON.stringify({...plan,settings:{'artifacts-dir':'./art'}}));
      const {code,out}=await run(cwd,await engine.wrap?.(cwd));
      assert.equal(code,engine.exit??0,out);
      const art=join(cwd,'art');
      const kpis=(await readFile(join(art,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse).filter(r=>keys.includes(r.label));
      const native=engine.native&&await engine.native(art);
      workers.push({art,kpis,native});
    }
    assert.deepEqual(hits,{ok:2*N,assert:2*N,code:2*N});
    const table=[];
    for(const label of labels){
      const failed=label==='code'||(label==='assert'&&engine.assertFails);
      // An engine that does not say why a test failed leaves the failure without a class.
      const outcome=!failed?'passed':engine.unclassified?undefined:label==='code'?'failed_error_code':'failed_assertion';
      for(const {art,kpis,native} of workers){
        const rows=kind=>kpis.filter(r=>r.label===key(label)&&r.outcome===kind&&(engine.sampleKind??'transaction')===r.sample_kind);
        const total=list=>list.reduce((s,r)=>s+r.count,0);
        assert.equal(total(rows('all')),N,`${label} retained`);
        if(outcome)assert.equal(total(rows(outcome)),N,`${label} ${outcome}`);
        for(const other of ['passed','failed_assertion','failed_error_code'].filter(o=>o!==outcome))assert.equal(total(rows(other)),0,`${label} has no ${other}`);
        assert.equal(rows('all').reduce((s,r)=>s+r.fail,0),failed?N:0);
        const {aggregate}=await loadInspection(art);
        assert.equal(aggregate.snapshot({label:key(label),sampleKind:engine.sampleKind??'transaction'}).count,N);
        const passed=aggregate.snapshot({label:key(label),outcome:'passed',sampleKind:engine.sampleKind??'transaction'});
        assert.equal(passed.count,failed?0:N,`${label} passed view`);
        if(native){
          const values=native.filter(s=>s.label===label).map(s=>s.ms);
          assert.equal(values.length,N);
          assert.deepEqual(merge(rows('all')),histogram(values,engine.sampleKind),`${label} bins`);
        }
      }
      const merged=merge(workers.flatMap(w=>w.kpis.filter(r=>r.label===key(label)&&r.outcome==='all'&&r.sample_kind===(engine.sampleKind??'transaction'))));
      const independent=engine.native&&histogram(workers.flatMap(w=>w.native.filter(s=>s.label===label).map(s=>s.ms)),engine.sampleKind);
      for(const p of [95,99]){
        if(independent)assert.equal(percentile(merged,p),percentile(independent,p),`${label} merged p${p}`);
        // Target latency is retained: nothing reports faster than the server's own delay.
        assert.ok(percentile(merged,p)>=delay[label]-(engine.resolution??1),`${label} p${p} below server delay`);
      }
      table.push({engine:name,label,outcome:outcome??'failed, unclassified',retained:Object.values(merged).reduce((a,b)=>a+b,0),p95:percentile(merged,95),p99:percentile(merged,99),
        native_p95:independent?percentile(independent,95):'n/a'});
    }
    t.diagnostic(JSON.stringify(table));
  });
}
