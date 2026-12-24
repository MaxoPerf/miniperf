// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js'),{env}=process;

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'workload-engine-')),seen=[];
  const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(req.url==='/broken'?500:200).end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(cwd,{recursive:true,force:true});});
  const run=async(id,config,extra={})=>{
    seen.length=0;
    await writeFile(join(cwd,id+'.yml'),JSON.stringify({...config,settings:{'artifacts-dir':'out-'+id,...config.settings}}));
    const result=await new Promise(done=>execFile(process.execPath,[cli,'-n',id+'.yml'],{cwd,env:{...env,HOME:cwd,...extra},timeout:100000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
    const rows=(await readFile(join(cwd,'out-'+id,'maxoperf-kpis.ldjson'),'utf8').catch(()=>'')).split('\n').filter(Boolean).map(JSON.parse);
    return {...result,rows,seen:[...seen]};
  };
  return {cwd,run,address:'http://127.0.0.1:'+server.address().port};
}

// feature: workloadKeys/fail-on-error workloadKeys/molotov
test('fail-on-error turns failed Molotov scenarios into a failed run',{timeout:120000,skip:!env.MINIPERF_MOLOTOV_PATH&&'Set MINIPERF_MOLOTOV_PATH'},async t=>{
  const {cwd,run,address}=await fixture(t);
  await writeFile(join(cwd,'shop.py'),`from molotov import scenario
@scenario()
async def order(session):
    async with session.get('${address}/broken') as response:
        assert response.status == 200
`);
  const start=(id,keys)=>run(id,{modules:{molotov:{path:env.MINIPERF_MOLOTOV_PATH}},execution:[{executor:'molotov',scenario:'shop',concurrency:1,iterations:4,...keys}],
    scenarios:{shop:{script:'shop.py'}}},{MINIPERF_MOLOTOV_PATH:''});
  const all=await start('all',{});
  assert.deepEqual([all.code,all.seen.length],[0,4],all.text);
  const strict=await start('strict',{'fail-on-error':true});
  assert.deepEqual([strict.code,strict.seen.length],[1,4],strict.text);
  assert.match(strict.text,/molotov exited 1/);
  const refused=await start('refused',{'fail-on-error':'yes'});
  assert.deepEqual([refused.code,refused.seen],[1,[]]);
  assert.match(refused.text,/fail-on-error must be boolean/);
});

// feature: workloadKeys/vegeta
test('modules.vegeta selects the Vegeta that runs the load',{timeout:60000,skip:!env.MINIPERF_VEGETA_PATH&&'Set MINIPERF_VEGETA_PATH'},async t=>{
  const {cwd,run,address}=await fixture(t);
  const start=(id,path)=>run(id,{modules:{vegeta:{path,'downloads-disabled':true}},execution:[{executor:'vegeta',scenario:'shop',throughput:2,'hold-for':'1s'}],
    scenarios:{shop:{requests:[{label:'item',url:address+'/item'}]}}},{MINIPERF_VEGETA_PATH:join(cwd,'absent')});
  const found=await start('found',env.MINIPERF_VEGETA_PATH);
  assert.deepEqual([found.code,found.seen],[0,['/item','/item']],found.text);
  assert.equal(found.rows.filter(row=>row.label==='item'&&row.outcome==='passed').reduce((sum,row)=>sum+row.count,0),2);
  const absent=await start('missing',join(cwd,'missing'));
  assert.deepEqual([absent.code,absent.seen],[1,[]],absent.text);
});

const gatling=env.MINIPERF_GATLING_PROJECT&&env.MINIPERF_GATLING_JAVA_HOME&&env.MINIPERF_GATLING_MAVEN_REPOSITORY;
// feature: workloadKeys/java-home
test('java-home selects the Java that runs Gatling',{timeout:140000,skip:!gatling&&'Requires the offline Gatling Maven bundle and JDK'},async t=>{
  const {cwd,run,address}=await fixture(t);
  const start=(id,home,fallback)=>run(id,{modules:{gatling:{path:join(env.MINIPERF_GATLING_PROJECT,'mvnw'),'java-home':home}},
    execution:[{executor:'gatling',scenario:'shop',concurrency:1,iterations:1}],scenarios:{shop:{requests:[address+'/item']}}},{MINIPERF_GATLING_JAVA_HOME:fallback});
  const absent=join(cwd,'no-java'),found=await start('found',env.MINIPERF_GATLING_JAVA_HOME,absent);
  assert.deepEqual([found.code,found.seen],[0,['/item']],found.text);
  const missing=await start('missing',absent,env.MINIPERF_GATLING_JAVA_HOME);
  assert.deepEqual([missing.code,missing.seen],[1,[]],missing.text);
});

// feature: workloadKeys/plugin-timeout
test('plugin-timeout ends a plugin hook that never finishes',{timeout:90000},async t=>{
  const {cwd,run}=await fixture(t),plugin=join(cwd,'node_modules','stuck-plugin');
  await mkdir(plugin,{recursive:true});
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'stuck-plugin',version:'1.0.0',type:'module',main:'entry.js'}));
  // The timer keeps the process alive, as a plugin with an open connection does.
  await writeFile(join(plugin,'entry.js'),`export default {manifest:{id:'stuck',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:[],sampleKinds:[],controls:[],capabilities:[]},contributions:{services:{slow:{create:()=>({
    check:()=>false,shutdown:()=>new Promise(resolve=>setTimeout(resolve,4000))})}}}};`);
  await writeFile(join(cwd,'raw.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,item,200,OK,true\n');
  const start=(id,limit)=>run(id,{settings:{plugins:['stuck-plugin'],'plugin-timeout':limit},services:[{module:'stuck:slow'}],
    execution:[{executor:'external-results-loader','data-file':'raw.jtl',scenario:{}}]},{MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'});
  const [patient,strict,invalid]=await Promise.all([start('patient','30s'),start('strict','200ms'),start('invalid',0)]);
  assert.equal(patient.code,0,patient.text);
  assert.equal(strict.code,1,strict.text);
  assert.match(strict.text,/shutdown\(\) did not finish within 200 ms/);
  assert.equal(invalid.code,1);
  assert.match(invalid.text,/plugin-timeout must be a positive duration/);
});
