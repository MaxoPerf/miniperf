import {randomUUID} from 'node:crypto';
import {open,rename,unlink} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {validate} from './schemas/index.js';
import type {InspectionVerdict, RunVerdict, StreamHashes} from './schemas/run-verdict.js';

function recordNames(kpi:string) {
  const match = /^maxoperf-kpis(\.\d+)?\.ldjson$/.exec(kpi);
  if (!match) return;
  const suffix = match[1] ?? '';
  return {error:'maxoperf-errors'+suffix+'.ldjson',identity:'miniperf-run-id'+suffix+'.json', final:'miniperf-verdict'+suffix+'.json'};
}
async function publish(path:string, record:object) {
  const temporary = path+'.'+randomUUID()+'.tmp';
  const file = await open(temporary,'wx',0o600);
  try {
    try { await file.writeFile(JSON.stringify(record)+'\n'); } finally { await file.close(); }
    await rename(temporary,path);
  }
  finally { await unlink(temporary).catch(error=>{ if (error.code !== 'ENOENT') throw error; }); }
}

/** Allocate an invocation identity even when a replay preserves earlier runner IDs. */
export async function beginSavedVerdict(kpiPath:string,errorPath:string) {
  const names = recordNames(basename(kpiPath))!;
  const root = dirname(kpiPath);
  const identity = {schema_version:'1.0.0',artifact_id:randomUUID()};
  await publish(join(root,names.identity),{...identity,kind:'identity'});
  // KPI and error filenames are independently reserved in reused directories.
  if (basename(errorPath) !== names.error) return;
  return (verdict:RunVerdict,streams:StreamHashes) =>
    publish(join(root,names.final),{...identity,kind:'final',streams,verdict});
}

export async function readSavedVerdict(kpi:string, streams:Partial<StreamHashes>, files:readonly string[],
  read:(name:string)=>Promise<string>):Promise<InspectionVerdict> {
  const unknown = {status:'unavailable'} as const;
  const names = recordNames(kpi);
  if (!names || !files.includes(names.identity) || !files.includes(names.final)) return unknown;
  try {
    const identity = JSON.parse(await read(names.identity)), final = JSON.parse(await read(names.final));
    for (const record of [identity,final]) if (validate('saved-run-record','1.0.0',record).length) return unknown;
    if (identity.kind !== 'identity' || final.kind !== 'final' || identity.artifact_id !== final.artifact_id) return unknown;
    if (final.streams.kpi !== streams.kpi || final.streams.error !== streams.error || final.streams.untimed !== streams.untimed) return unknown;
    return final.verdict;
  } catch { return unknown; }
}

export function verdictLines(verdict:InspectionVerdict):string[] {
  if (verdict.status === 'unavailable') return ['Original run verdict unavailable'];
  const exit = verdict.exit_code === null ? verdict.signal : 'exit '+verdict.exit_code;
  const lines = [`Original run ${verdict.status.toUpperCase()} · ${exit}`];
  if ('criterion' in verdict) {
    const where = verdict.criterion.execution ? 'execution '+verdict.criterion.execution : 'run criteria';
    lines.push(`Criterion ${verdict.criterion.rule} · ${where}`);
  }
  return lines;
}
