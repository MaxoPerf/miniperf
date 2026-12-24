// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createSocket} from 'node:dgram';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {shutdownJmeter} from '../dist/executors/load/jmeter-shutdown.js';

test('a banner for a UDP port outside the child tree cannot stop its owner',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-banner-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const unrelated=createSocket('udp4');unrelated.bind(0,'127.0.0.1');await once(unrelated,'listening');
  let messages=0;unrelated.on('message',()=>messages++);t.after(()=>unrelated.close());
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);await once(child,'spawn');
  const closed=once(child,'close');t.after(async()=>{child.kill();await closed;});
  const stdout=join(dir,'stdout.log');
  await writeFile(stdout,'Waiting for possible Shutdown/StopTestNow/HeapDump/ThreadDump message on port '+unrelated.address().port+'\n');
  assert.equal(await shutdownJmeter(child,stdout,closed),false);await delay(30);assert.equal(messages,0);
});

test('SIGINT drains a held native JMeter sample into its JTL and saved KPI', {
  skip:process.platform!=='linux' || !process.env.MINIPERF_JMETER_PATH, timeout:80000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-drain-')),out=join(dir,'out');
  let release,interrupted=0;
  const server=createServer((_req,res)=>{
    release=()=>res.end('fixture');
    res.on('close',()=>{if(!res.writableEnded)interrupted++;});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const plan=join(dir,'plan.json');
  await writeFile(plan,JSON.stringify({settings:{captureErrorBodies:false,'artifacts-dir':out,'check-interval':'100ms'},
    execution:{executor:'jmeter',concurrency:1,iterations:1,scenario:'held'},
    scenarios:{held:{requests:[{label:'held',url:'http://127.0.0.1:'+server.address().port+'/held'}]}}}));
  const cli=spawn(process.execPath,[resolve('dist/cli.js'),'-n','--quiet',plan],{cwd:dir,env:{...process.env,HOME:dir},stdio:'ignore'});
  const closed=once(cli,'close');
  t.after(async()=>{release?.();if(cli.exitCode===null && cli.signalCode===null)cli.kill('SIGINT');await closed;server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  async function until(f) {
    const end=Date.now()+50000;
    while(Date.now()<end) {if(f())return;if(cli.exitCode!==null)throw Error('CLI exited '+cli.exitCode);await delay(20);}
    assert.fail('Timed out waiting for held native request');
  }
  await until(()=>!!release);
  assert.equal(existsSync(join(out,'GRACEFUL')),false);
  cli.kill('SIGINT');
  await until(()=>existsSync(join(out,'GRACEFUL')));
  await delay(250);release();await closed;
  assert.equal(interrupted,0);assert.equal(existsSync(join(out,'GRACEFUL')),false);
  const files=await readdir(out),native=files.find(f=>f.startsWith('jmeter-'));
  assert.match(await readFile(join(out,native,'samples.jtl'),'utf8'),/held,200,OK/);
  const report=files.find(f=>f.startsWith('maxoperf-kpis.') && f.endsWith('.ldjson'));
  const rows=(await readFile(join(out,report),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(r=>r.label==='held' && r.outcome==='passed').reduce((n,r)=>n+r.count,0),1);
});
