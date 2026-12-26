import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { rootCertificates } from 'node:tls';
import { promisify } from 'node:util';
import { appendFile, writeFile, copyFile, mkdir, mkdtemp, open, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../../plan.js';
import { dotnetSchedule } from './dotnet-schedule.js';
import { dotnetCase } from './dotnet-results.js';
import { caseEvents, type FunctionalIdentity } from './readers.js';

type Settings = Record<string,unknown>;
export function usesDotnetLoad(executor:string, load:Settings) {
  return (executor==='nunit' || executor==='xunit') && (
    ['iterations','concurrency'].some(key=>load[key]!==undefined && load[key]!==1) ||
    ['ramp-up','hold-for'].some(key=>load[key]!==undefined && load[key]!==0));
}

/** Select before launch. Retrying an empty TRX run could repeat test side effects. */
export async function standaloneAssembly(executor:string, script:string):Promise<boolean> {
  if ((executor!=='nunit' && executor!=='xunit') || !/\.dll$/i.test(script)) return false;
  const manifest=script.slice(0,-4)+'.deps.json';
  let text:string;
  try {
    const info=await stat(manifest);
    if (!info.isFile()) throw new Error('Expected a .NET dependency manifest file: '+manifest);
    if (info.size>16*1024*1024) throw new Error('.NET dependency manifest exceeds 16 MiB');
    text=await readFile(manifest,'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return false;
    throw error;
  }
  let metadata;
  try { metadata=JSON.parse(text.replace(/^\uFEFF/,'')); }
  catch { throw new Error('Invalid .NET dependency manifest: '+manifest); }
  if (!metadata?.libraries || typeof metadata.libraries!=='object' || Array.isArray(metadata.libraries)) {
    throw new Error('Invalid .NET dependency manifest: '+manifest);
  }
  const packages=Object.keys(metadata.libraries).map(id=>id.split('/')[0].toLowerCase());
  const adapters=['microsoft.net.test.sdk','microsoft.testplatform.testhost','nunit3testadapter','xunit.runner.visualstudio'];
  return packages.includes(executor) && !packages.some(id=>adapters.includes(id));
}

function natural(value:unknown, key:string) {
  const count=typeof value==='string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof count!=='number' || !Number.isSafeInteger(count) || count<0 || count>2147483647) throw new Error(`Invalid .NET ${key}`);
  return count;
}

// Keep the build retry policy local to the .NET subprocess tree. On Windows
// differently cased copies of an environment key compete at spawn time.
export function dotnetEnvironment(base:NodeJS.ProcessEnv, certificateFolder='/etc/ssl/certs'):NodeJS.ProcessEnv {
  const env={...base};
  // .NET trusts only the system certificates, and a bare Linux image has none, so the NuGet restore of the load host fails.
  // Node brings its own roots: they go into a file in the MiniPerf cache. Certificates that the machine or the user set win.
  if(process.platform==='linux' && !env.SSL_CERT_FILE && !env.SSL_CERT_DIR && !existsSync(certificateFolder)){
    const folder=join(env.XDG_CACHE_HOME || join(homedir(),'.cache'),'miniperf'), file=join(folder,'node-ca.pem'), bundle=rootCertificates.join('\n')+'\n';
    // Runs in parallel share the file: write a temporary file and rename it, so that a reader never sees half of it. An equal file stays.
    // A folder that cannot be written is not a reason to stop: the run goes on with the environment as it is.
    try {
      mkdirSync(folder,{recursive:true});
      if(!existsSync(file) || readFileSync(file,'utf8')!==bundle){
        const temporary=`${file}.${process.pid}.${randomUUID()}.tmp`;
        try { writeFileSync(temporary,bundle); renameSync(temporary,file); }
        catch(error){ rmSync(temporary,{force:true}); throw error; }
      }
      env.SSL_CERT_FILE=file;
    } catch { /* keep the environment unchanged */ }
  }
  if(process.platform==='win32'){
    for(const key of Object.keys(env))if(key.toLowerCase()==='copyretrycount')delete env[key];
  }
  env.CopyRetryCount='100';
  return env;
}

export function dotnetLimits(load:Settings) {
  const hold=durationMs(load['hold-for'])/1000, ramp=durationMs(load['ramp-up'])/1000;
  const duration=natural(Math.floor(hold),'duration'), rampSeconds=natural(Math.floor(ramp),'ramp');
  const workers=natural(load.concurrency ?? 1,'concurrency') || 1;
  const iterations=natural(load.iterations ?? 0,'iterations') || (hold || ramp ? 0 : 1);
  return {iterations,duration,workers,rampSeconds};
}

export async function prepareDotnetLoad(dir:string, assembly:string, command:string, load:Settings,
  identity:FunctionalIdentity, signal:AbortSignal, artifactsDir?:string) {
  if (!assembly.toLowerCase().endsWith('.dll')) throw new Error('Scheduled .NET workloads require a compiled test assembly (.dll)');
  if (!(await stat(assembly)).isFile()) throw new Error('Scheduled .NET workload requires a test assembly file');
  const limits=dotnetLimits(load);
  const host=join(dir,'host');
  await mkdir(host);
  for(const name of ['FunctionalHost.csproj','packages.lock.json','Program.cs','NUnitSuite.cs','XunitSuite.cs']) {
    await copyFile(new URL('../../../native/dotnet/'+name,import.meta.url),join(host,name));
  }
  try { await promisify(execFile)(command,['build','FunctionalHost.csproj','--disable-build-servers','-p:RestoreLockedMode=true','-p:NuGetAudit=false','--verbosity','quiet'],{
    cwd:host, env:dotnetEnvironment(process.env), signal,maxBuffer:2*1024*1024,
  }); } catch (error) {
    if (signal.aborted) throw error;
    const failure=error as Error & {stdout?:string};
    throw new Error(`Could not build the .NET load host: ${failure.stdout?.trim().slice(-2048) || failure.message}`,{cause:error});
  }
  const resultDir=artifactsDir ? await mkdtemp(join(artifactsDir,identity.executor+'-')) : dir;
  const report=join(resultDir,'case-events.ndjson');
  const callbacks=join(dir,'native-callbacks.ndjson');
  const decoder=new StringDecoder('utf8');
  let offset=0, pending='', count=0;
  const channel=randomUUID();
  const schedule=dotnetSchedule(limits,channel);
  return {
    args:[join(host,'bin','Debug','net8.0','FunctionalHost.dll'),identity.executor,assembly,callbacks,channel],
    bind:schedule.bind, stop:schedule.stop, control:schedule.control,
    async drain(context:LifecycleContext) {
      const file=await open(callbacks,'r').catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(!file) return;
      try {
        const buffer=Buffer.alloc(64*1024);
        for(;;) {
          const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
          if(!bytesRead) break;
          offset+=bytesRead;
          const lines=(pending+decoder.write(buffer.subarray(0,bytesRead))).split('\n');
          pending=lines.pop()!;
          if (pending.length>16*1024*1024) throw new Error('.NET case record exceeds 16 MiB');
          const rows=lines.map(line=>dotnetCase(JSON.parse(line),identity.executor));
          if (rows.length) await appendFile(report,rows.map(row=>JSON.stringify(row)+'\n').join(''));
          for(const row of rows) {
            for(const event of caseEvents([row],identity)) await context.emit({...event,workerId:row.workerId,workerAdmittedAtMs:row.workerAdmittedAtMs,iteration:row.iteration,
              ...(event.kind === 'functional-case' && row.properties && {properties:row.properties}),
              ...(row.startTimeMs !== null && {startTimeMs:row.startTimeMs})});
            count++;
          }
        }
      } finally {await file.close();}
    },
    async verifyComplete() {
      schedule.verify();
      if(!count || pending || await readFile(callbacks+'.complete','utf8')!==String(count)) throw new Error('Incomplete .NET native case report');
      await writeFile(report+'.complete',String(count));
    },
  };
}
