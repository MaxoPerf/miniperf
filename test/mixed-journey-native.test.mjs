// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const k6={skip:!process.env.MINIPERF_K6_PATH||process.platform==='win32',timeout:90000};

async function fixture(t){
  const directory=await mkdtemp(join(tmpdir(),'miniperf-native-journey-'));
  const hits=[];
  const server=createServer((req,res)=>{hits.push({path:req.url,at:performance.now()});res.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(directory,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port;
  const env={...process.env,HOME:directory,TMPDIR:directory};
  const write=(name,value)=>writeFile(join(directory,name),JSON.stringify(value));
  const run=args=>promisify(execFile)(process.execPath,[cli,...args],{cwd:directory,env,timeout:60000});
  // A native script with its own arrival-rate scheduler. MiniPerf does not translate it.
  async function native(path,seconds,rate){
    await writeFile(join(directory,'books.js'),`import http from 'k6/http';
export const options={scenarios:{books:{executor:'constant-arrival-rate',rate:${rate},timeUnit:'1s',
  duration:'${seconds}s',preAllocatedVUs:4}}};
export default function(){http.get('${url}${path}');}
`);
    await write('native.json',{settings:{'artifacts-dir':join(directory,'native')},
      execution:[{executor:'k6',scenario:'books','load-source':'script'}],scenarios:{books:{script:'books.js'}}});
  }
  const kpis=async()=>{
    const files=await readdir(join(directory,'native'));
    const name=files.find(name=>name.startsWith('maxoperf-kpis.'));
    return (await readFile(join(directory,'native',name),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  };
  return {directory,hits,url,env,write,run,native,kpis};
}

test('a native k6 plan and an HTTP journey offer the same traffic at the same rate limit',k6,async t=>{
  const {hits,url,write,run,native}=await fixture(t);
  await native('/native',6,5);
  await write('journey.json',{version:1,
    execution:[{executor:'http',scenario:'books',concurrency:4,arrivalRate:5,duration:'6s'}],
    scenarios:{books:{steps:[{request:{url:url+'/journey',status:200}}]}}});
  await run(['-n','native.json']);
  await run(['run','journey.json','--plain','--output','journey']);
  for(const path of ['/native','/journey']){
    const times=hits.filter(hit=>hit.path===path).map(hit=>hit.at);
    // 5 per second for 6 s. Neither engine may burst past the limit.
    assert.ok(times.length>=25&&times.length<=34,path+' '+times.length);
    assert.ok(times.at(-1)-times[0]>4500,path+' '+(times.at(-1)-times[0]));
  }
});

test('an interrupted native k6 run keeps the requests it completed',k6,async t=>{
  const {directory,hits,env,write,native,kpis}=await fixture(t);
  await native('/native',60,10);
  const child=spawn(process.execPath,[cli,'-n','native.json'],{cwd:directory,env,stdio:'ignore'});
  const exited=once(child,'exit');
  t.after(()=>child.kill('SIGKILL'));
  while(hits.length<20&&child.exitCode===null)await new Promise(done=>setTimeout(done,100));
  child.kill('SIGINT');
  const [code]=await exited;
  assert.notEqual(code,0);
  const count=summarizeKpiRows(await kpis()).count;
  assert.ok(count>0&&count<=hits.length,count+' of '+hits.length);
});

test('a native k6 script without requests reports its iterations, never invented requests',k6,async t=>{
  const {directory,hits,write,run,kpis}=await fixture(t);
  await writeFile(join(directory,'idle.js'),'export default function(){}\n');
  await write('native.json',{settings:{'artifacts-dir':join(directory,'native')},
    execution:[{executor:'k6',scenario:'idle',iterations:1,concurrency:1}],scenarios:{idle:{script:'idle.js'}}});
  await run(['-n','native.json']);
  assert.equal(hits.length,0);
  assert.equal(summarizeKpiRows(await kpis()).count,1);
});
