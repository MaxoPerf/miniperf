import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import { durationMs } from '../../plan.js';
import { caseEvents, type FunctionalCase, type FunctionalIdentity } from './readers.js';

type Settings = Record<string,unknown>;
export function usesDotnetLoad(executor:string, load:Settings) {
  return (executor==='nunit' || executor==='xunit') && (
    ['iterations','concurrency'].some(key=>load[key]!==undefined && load[key]!==1) ||
    ['ramp-up','hold-for'].some(key=>load[key]!==undefined && load[key]!==0));
}
function natural(value:unknown, key:string) {
  const count=typeof value==='string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof count!=='number' || !Number.isSafeInteger(count) || count<0 || count>2147483647) throw new Error(`Invalid .NET ${key}`);
  return count;
}

export async function prepareDotnetLoad(dir:string, assembly:string, command:string, load:Settings,
  identity:FunctionalIdentity, signal:AbortSignal, artifactsDir?:string) {
  if (!assembly.toLowerCase().endsWith('.dll')) throw new Error('Scheduled .NET workloads require a compiled test assembly (.dll)');
  if (!(await stat(assembly)).isFile()) throw new Error('Scheduled .NET workload requires a test assembly file');
  const hold=durationMs(load['hold-for'])/1000, ramp=durationMs(load['ramp-up'])/1000;
  const duration=natural(Math.floor(hold),'duration'), rampSeconds=natural(Math.floor(ramp),'ramp');
  const workers=natural(load.concurrency ?? 1,'concurrency') || 1;
  const iterations=natural(load.iterations ?? 0,'iterations') || (hold || ramp ? 0 : 1);
  const host=join(dir,'host');
  await mkdir(host);
  for(const name of ['FunctionalHost.csproj','packages.lock.json','Program.cs','NUnitSuite.cs','XunitSuite.cs']) {
    await copyFile(new URL('../../../native/dotnet/'+name,import.meta.url),join(host,name));
  }
  try { await promisify(execFile)(command,['build','FunctionalHost.csproj','--disable-build-servers','-p:RestoreLockedMode=true','-p:NuGetAudit=false','--verbosity','quiet'],{
    cwd:host, signal,maxBuffer:2*1024*1024,
  }); } catch (error) {
    if (signal.aborted) throw error;
    const failure=error as Error & {stdout?:string};
    throw new Error(`Could not build the .NET load host: ${failure.stdout?.trim().slice(-2048) || failure.message}`,{cause:error});
  }
  const resultDir=artifactsDir ? await mkdtemp(join(artifactsDir,identity.executor+'-')) : dir;
  const report=join(resultDir,'case-events.ndjson');
  const decoder=new StringDecoder('utf8');
  let offset=0, pending='', count=0;
  return {
    args:[join(host,'bin','Debug','net8.0','FunctionalHost.dll'),identity.executor,assembly,report,
      ...[iterations,duration,workers,rampSeconds].map(String)],
    stop:()=>writeFile(report+'.stop',''),
    async drain(context:LifecycleContext) {
      const file=await open(report,'r').catch(error=>{if(error.code!=='ENOENT')throw error;});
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
          for(const line of lines) {
            const row=JSON.parse(line) as FunctionalCase & {workerId:string;workerAdmittedAtMs:number;startTimeMs:number|null};
            if (!/^worker_[1-9]\d*$/.test(row.workerId) || !row.label || !Number.isSafeInteger(row.timestampMs) ||
                !['passed','failed','skipped','unknown'].includes(row.status) ||
                (row.elapsedMs!==null && (!Number.isFinite(row.elapsedMs) || row.elapsedMs<0))) throw new Error('Invalid .NET native case');
            for(const event of caseEvents([row],identity)) await context.emit({...event,workerId:row.workerId,workerAdmittedAtMs:row.workerAdmittedAtMs,
              ...(row.startTimeMs !== null && {startTimeMs:row.startTimeMs})});
            count++;
          }
        }
      } finally {await file.close();}
    },
    async verifyComplete() {
      if(!count || pending || await readFile(report+'.complete','utf8')!==String(count)) throw new Error('Incomplete .NET native case report');
    },
  };
}
