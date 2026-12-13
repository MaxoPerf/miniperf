import {aliasFor, YamlKeyConflict} from './yaml-spelling.js';

type Row = Record<string,unknown>;
function mapping(value:unknown):value is Row {
  return !!value && typeof value==='object' && !Array.isArray(value);
}

// The load adapters use the original hyphenated field names internally. Only
// convert options that belong to the workload wrapper. Never walk arbitrary
// nested maps such as request payloads, headers, variables or plugin options.
function normalize(row:Row, keys:string[]):Row {
  const copy={...row};
  for (const key of keys) {
    const alternate=aliasFor(key);
    if (!Object.hasOwn(row,alternate)) continue;
    if (Object.hasOwn(row,key)) throw new YamlKeyConflict(key,alternate);
    copy[key]=row[alternate];
    delete copy[alternate];
  }
  return copy;
}

function scenario(input:unknown) {
  if (!mapping(input)) return input;
  return normalize(input,['default-address','follow-redirects','retrieve-resources','think-time','data-sources','report-granularity','report-exclude-prefix']);
}

export function workloadExecution(input:unknown):unknown {
  if (!mapping(input)) return input;
  const row=normalize(input,['hold-for','ramp-up','start-at','scenario-id','scenario-ref','load-source','live-control','cohort-control']);
  for (const key of ['live-control','cohort-control']) {
    const control=row[key];
    if (mapping(control)) row[key]=normalize(control,['max-vus','plugins-dir']);
  }
  if (mapping(row.scenario)) row.scenario=scenario(row.scenario);
  return row;
}

export function workloadKeys(input:Row):Row {
  const row=normalize(input,['cli-aliases','included-configs','locations-weighted','install-id']);
  if (mapping(row.settings)) row.settings=normalize(row.settings,['default-executor','artifacts-dir','check-interval']);
  if (row.execution!==undefined)
    row.execution=Array.isArray(row.execution) ? row.execution.map(workloadExecution) : workloadExecution(row.execution);
  if (mapping(row.scenarios))
    row.scenarios=Object.fromEntries(Object.entries(row.scenarios).map(([name,value])=>[name,scenario(value)]));
  return row;
}
