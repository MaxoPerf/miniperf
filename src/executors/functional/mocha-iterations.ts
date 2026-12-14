import {readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {LifecycleContext} from '@maxoperf/miniperf-sdk';
import {durationMs} from '../../plan.js';
import {requireIndependentConfig} from './mocha-discovery.js';
import {caseEvents,type FunctionalIdentity} from './readers.js';

type Options=Record<string,unknown>;
export function mochaLoad(load:Options,scenario:Options,settings:Options) {
  for(const scope of [load,scenario,settings]) {
    if(Object.keys(scope).some(key=>key.startsWith('-') || ['additional-args','additionalArgs','cmdline'].includes(key)))
      throw Error('Unsupported Mocha arguments');
  }
  const holdMs=durationMs(load['hold-for']);
  const iterations=load.iterations ?? 0;
  if(typeof iterations!=='number' || !Number.isSafeInteger(iterations) || iterations<0)
    throw Error('Mocha iterations must be a nonnegative integer');
  if(!holdMs && iterations<=1)return;
  return {iterations,holdMs};
}

const cases=z.array(z.strictObject({
  label:z.string().min(1),caseName:z.string(),timestampMs:z.int().nonnegative(),
  elapsedMs:z.number().nonnegative().nullable(),status:z.enum(['passed','failed','skipped']),
  failureKind:z.enum(['assertion','unknown']).optional(),message:z.string().optional(),stacktrace:z.string().optional(),
})).nonempty();

export async function prepareMochaIterations(dir:string,cwd:string,script:string,load:NonNullable<ReturnType<typeof mochaLoad>>,identity:FunctionalIdentity) {
  await requireIndependentConfig(cwd);
  const info=await stat(script);
  if(!info.isDirectory()&&!info.isFile())throw Error('Mocha requires a file or directory');
  const files=info.isFile()?[script]:(await readdir(script,{withFileTypes:true}))
    .filter(file=>file.isFile() && file.name.endsWith('.js')).map(file=>join(script,file.name)).sort();
  if(!files.length)throw Error('No direct Mocha .js files in directory');
  await writeFile(join(dir,'mocha-iterations.json'),JSON.stringify({files,...load}),{flag:'wx',mode:0o600});
  let iteration=0,total=0,passed=0,failed=0;
  return {
    args:['--no-config','--no-package','--no-parallel','--exit','--reporter','dot','--',
      fileURLToPath(new URL('./mocha-driver.cjs',import.meta.url))],
    async drain(context:LifecycleContext,final=false) {
      // Only sealed passes are visible. Bound per-poll work during long schedules.
      for(let budget=64;final || budget>0;budget--){
        const path=join(dir,'pass-'+(iteration+1)+'.json');
        const info=await stat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
        if(!info)return;
        if(info.size>16*1024*1024)throw Error('Mocha pass exceeds 16 MiB');
        const rows=cases.parse(JSON.parse(await readFile(path,'utf8')));
        await rm(path);
        iteration++;
        for(const row of rows) {
          for(const event of caseEvents([row],identity)) await context.emit({...event,iteration});
          total++;
          if(row.status==='passed')passed++;
          if(row.status==='failed')failed++;
          await context.emit({kind:'diagnostic',timestamp:Date.now(),...identity,
            message:`Mocha iteration ${iteration}, Total:${total} Passed:${passed} Failed:${failed}`});
        }
      }
    },
    async verifyComplete() {
      const completed=await readFile(join(dir,'completed'),'utf8').catch(()=>undefined);
      if(!iteration || completed!==String(iteration) || (load.iterations && iteration>load.iterations) ||
        (!load.holdMs && iteration!==load.iterations))throw Error('Incomplete Mocha execution');
    },
  };
}
