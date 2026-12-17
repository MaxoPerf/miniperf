import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

export async function runGatlingKo(root, mode, overrides={}) {
  await mkdir(root,{recursive:true});
  const target=[];
  const server=createServer(async (req,res)=>{
    const chunks=[];
    for await(const chunk of req) chunks.push(chunk);
    const status=req.url === '/missing' ? 404 : req.url === '/binary' ? 503 : 200;
    target.push({method:req.method,path:req.url,status,body:Buffer.concat(chunks).toString()});
    const body=req.url === '/binary' ? Buffer.from([255,0,254]) : Buffer.from('native reply '+req.url);
    res.writeHead(status,{'content-type':req.url === '/binary'?'application/octet-stream':'text/plain; charset=utf-8','content-length':body.length});
    res.end(body);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const artifacts=join(root,'artifacts'),config=join(root,'case.json');
    const custom=join(root,'logback-test.xml');
    if(mode === 'custom') await writeFile(custom,'<configuration><root level="OFF"/></configuration>');
    await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts,...(mode==='off' && {captureErrorBodies:false})},
      modules:{gatling:{path:join(process.env.MINIPERF_GATLING_PROJECT,'mvnw')}},
      execution:{executor:'gatling',scenario:'journey','scenario-id':'scn-0000000001','scenario-ref':'checkout',iterations:1,
        ...(mode==='java-opts' && {env:{JAVA_OPTS:'-Dfixture.property=customer'}})},
      scenarios:{journey:{'default-address':'http://127.0.0.1:'+server.address().port,requests:[
        {label:'pass',url:'/pass'},{label:'assertion',url:'/assert',method:'POST',headers:{'Content-Type':'text/plain','Authorization':'Bearer fixture-token'},body:'authored payload',assert:['expected different response']},
        {label:'missing',url:'/missing'},{label:'binary',url:'/binary'}]}}}));
    const cli=resolve('dist/cli.js');
    const env={...process.env,...overrides};
    if(mode==='custom') env.JAVA_TOOL_OPTIONS='-Dlogback.configurationFile='+custom;
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[cli,'-n',config],{cwd:root,env,timeout:100000});
    const files=await readdir(artifacts);
    const native=files.find(n=>n.startsWith('gatling-'));
    const output=stdout+stderr+(await readFile(join(artifacts,native,'stdout.log'),'utf8'))+(await readFile(join(artifacts,native,'stderr.log'),'utf8'));
    const readRows=async file=>(await readFile(join(artifacts,file),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    const sums={all:0,passed:0};
    for (const row of await readRows('maxoperf-kpis.ldjson')) {
      if(row.label==='COMBINED' && row.sample_kind==='transaction' && Object.hasOwn(sums,row.outcome)) sums[row.outcome]+=row.count;
    }
    const errors=(await readRows('maxoperf-errors.ldjson')).filter(x=>x.label!=='COMBINED').map(x=>({label:x.label,code:x.responseCode,message:x.responseMessage,type:x.errorType}));
    const file=files.find(n=>n.startsWith('maxoperf-error-bodies.'));
    const items=file ? JSON.parse(await readFile(join(artifacts,file),'utf8')) : [];
    const evidence=items.filter(s=>s.role==='first').map(s=>({label:s.sample_label,scenario:s.scenario_id,ref:s.scenario_ref,source:s.capture_source,
      key:s.error_key,code:s.response_code,message:s.response_message,status:s.response.status,method:s.request.method,path:new URL(s.request.url).pathname,
      request:s.request.body_text,auth:s.request.headers.authorization ?? null,body:s.response.body_text,availability:s.response.body_availability,
      sampledAtNativeTime:Number.isSafeInteger(s.timestamp)&&s.timestamp>0,duration:s.duration_ms})).sort((a,b)=>a.label.localeCompare(b.label));
    return {mode,target,sums,errors:errors.sort((a,b)=>a.label.localeCompare(b.label)),evidence,roles:items.length,exit:0,
      customLoggingDiagnostic:output.includes('capture unavailable with custom JVM logging'),
      nativeBodyLeakedToConsole:['native reply /assert','Bearer fixture-token','authored payload'].some(s=>output.includes(s))};
  } finally {server.closeAllConnections();await new Promise(done=>server.close(done));}
}
