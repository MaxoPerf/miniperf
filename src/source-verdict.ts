import {basename,dirname,resolve} from 'node:path';
import {loadInspection} from './inspect.js';
import type {RunVerdict} from './schemas/run-verdict.js';

const kpiName = /^maxoperf-kpis(\.\d+)?\.ldjson$/;

/** The saved verdict of the one run whose KPI stream an import replays. Anything ambiguous or unverifiable yields nothing. */
export async function importedSourceVerdict(executions:readonly Record<string,unknown>[],projectDir:string):Promise<RunVerdict|undefined> {
  const files = executions.map(settings => {
    const scenario = typeof settings.scenario==='object'&&settings.scenario ? settings.scenario as Record<string,unknown> : {};
    const file = settings['data-file'] ?? scenario['data-file'], format = settings['data-format'] ?? scenario['data-format'];
    return typeof file==='string' && kpiName.test(basename(file)) && (format===undefined||format==='miniperf-ldjson') ? resolve(projectDir,file) : undefined;
  });
  if (files.length!==1 || !files[0]) return;
  try {
    const saved = await loadInspection(dirname(files[0]));
    return saved.runVerdict.status==='unavailable' ? undefined : saved.runVerdict;
  } catch { return; }
}
