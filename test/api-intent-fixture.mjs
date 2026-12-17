import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

export const k6=process.env.MINIPERF_NATIVE_K6_BINARY??process.env.MINIPERF_K6_PATH;
export const locust=process.env.MINIPERF_LOCUST_BINARY;
export const skipK6=!k6&&'Requires native k6 (MINIPERF_NATIVE_K6_BINARY)';
export const jmeterHome=process.env.MINIPERF_JMETER_HOME;
export const skipJMeter=(!jmeterHome||!existsSync(jmeterHome))&&'Requires native JMeter (MINIPERF_JMETER_HOME) and Docker';
export const skipLocust=(!locust||!existsSync(locust))&&'Requires native Locust (MINIPERF_LOCUST_BINARY)';

export const gatlingRepo=process.env.MINIPERF_GATLING_MAVEN_REPOSITORY;
export const skipGatling=(!gatlingRepo||!existsSync(gatlingRepo))&&'Requires Gatling jars (MINIPERF_GATLING_MAVEN_REPOSITORY) and a JDK';

/** javac then the Gatling runner, both from JAVA_HOME or PATH. A failed assertion exits non-zero. */
export async function runGatling(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'intent-gatling-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const jars=(await readdir(gatlingRepo,{recursive:true})).filter(name=>name.endsWith('.jar')).map(name=>join(gatlingRepo,name)).join(':');
  const java=name=>process.env.JAVA_HOME?join(process.env.JAVA_HOME,'bin',name):name;
  const run=(command,args)=>promisify(execFile)(java(command),args,{cwd,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd},timeout:90000});
  await run('javac',['--release','11','-encoding','UTF-8','-d',cwd,'-cp',jars,...Object.keys(files).filter(name=>name.endsWith('.java'))]);
  return run('java',['-Dgatling.data.enableAnalytics=false','-Dlogback.configurationFile='+(files['logback.xml']?'logback.xml':''),
    '--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',cwd+':'+jars,'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',join(cwd,'results')])
    .then(out=>({...out,code:0}),error=>({stdout:error.stdout,stderr:error.stderr,code:error.code}));
}

/** A fixture server. `log` is the ordered (method, path, status) sequence it observed. */
export async function serve(t,handler){
  const log=[];
  const server=createServer((req,res)=>{
    const chunks=[];
    req.on('data',chunk=>chunks.push(chunk));
    req.on('end',()=>{
      const writeHead=res.writeHead.bind(res);
      res.writeHead=(status,...rest)=>{log.push([req.method,req.url.split('?')[0],status]);return writeHead(status,...rest);};
      handler(req,res,Buffer.concat(chunks),log);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {log,base:'http://127.0.0.1:'+server.address().port};
}

export const project=(steps,base,extra='')=>`version: 1
execution:
  - {executor: http, scenario: s, concurrency: 1, iterations: 1}
${extra}scenarios:
  s:
    steps:
${steps.replaceAll('BASE',base)}`;

export async function runK6(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'intent-k6-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  return promisify(execFile)(k6,['run','--no-usage-report','--quiet','main.js'],{cwd,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd},timeout:60000})
    .then(out=>({...out,code:0}),error=>({stdout:error.stdout,stderr:error.stderr,code:error.code}));
}

export async function runLocust(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'intent-locust-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  return promisify(execFile)(locust,['-f','locustfile.py','--headless','--only-summary'],{cwd,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd},timeout:60000})
    .then(out=>({...out,code:0}),error=>({stdout:error.stdout,stderr:error.stderr,code:error.code}));
}

/** JMeter runs in a JVM container on the host network; any failed sample in the results file is a failed run. */
export async function runJMeter(t,files){
  const cwd=await mkdtemp(join(tmpdir(),'intent-jmeter-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const out=await promisify(execFile)('docker',['run','--rm','--network','host','-u',String(process.getuid()),'-e','HOME=/work','-v',jmeterHome+':/jmeter:ro','-v',cwd+':/work','-w','/work','eclipse-temurin:21-jre','/jmeter/bin/jmeter','-n','-t','main.jmx','-l','out.jtl','-j','jmeter.log','-Jjmeter.save.saveservice.output_format=csv'],{timeout:90000})
    .then(r=>({...r,code:0}),error=>({stdout:error.stdout,stderr:error.stderr,code:error.code}));
  const rows=(await readFile(join(cwd,'out.jtl'),'utf8').catch(()=>'')).trim().split('\n').slice(1);
  const failed=!rows.length||rows.some(row=>/,(false),/i.test(row));
  return {...out,code:out.code||(failed?1:0),stderr:(out.stderr??'')+await readFile(join(cwd,'jmeter.log'),'utf8').catch(()=>'')};
}
