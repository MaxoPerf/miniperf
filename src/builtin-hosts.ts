// The host parts of the built-in plugin that are not part of a journey: report readers and MCP tool areas.
// The code stays in its file and is imported when a caller takes the part.
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {hostParts,providerContributions} from './journey/builtin-providers.js';
import type {NativeReportFormat} from './executors/import-snapshot.js';
import type {GatlingGroups} from './executors/classic/gatling-groups.js';

export type ReportReader=(data:Buffer,scenarioId:string,scenarioRef?:string,options?:{gatlingGroups?:GatlingGroups})=>Iterable<SampleEvent>;
const reader=(format:NativeReportFormat)=>({load:async():Promise<ReportReader>=>{
  const {readNativeReport}=await import('./executors/import-snapshot.js');
  return (...args)=>readNativeReport(format,...args);
}});
const readers=Object.fromEntries((['testng-tsv','siege-csv','selenium-ldjson','robot-xml','newman-json','molotov-json','mocha-isolated-json',
  'mocha-json','dotnet-ndjson','apiritif-ldjson','gatling-binary','grinder-log','locust-requests','tsung-log','vegeta-json','junit-xml',
  'playwright-json','trx','nunit-xml','xunit-xml','miniperf-capture','miniperf-report'] satisfies NativeReportFormat[]).map(name=>[name,reader(name)]));
/** How the replay executor reads the other formats: line by line, as one completed import, or as phout. */
export type ReplayReader='stream'|'completed'|'phantom';
const replay=(kind:ReplayReader,...names:string[])=>Object.fromEntries(names.map(name=>[name,{load:()=>kind}]));
const replayReaders={
  ...replay('stream','jmeter-csv','jmeter-xml','k6-json','k6-csv','ab-tsv','gatling-text','miniperf-ldjson','functional-ldjson'),
  ...replay('completed','manifest-v1','locust-workers','remote-pytest','remote-selenium','remote-playwright'),
  ...replay('phantom','phantom-phout'),
};

/** The tool areas that live in mcp.ts. */
const inline=<K extends 'compilation'|'browser'|'flows'|'project'|'results'>(area:K)=>({load:async()=>(await import('./mcp.js')).mcpAreas[area]});
const mcpTools={
  compilation:inline('compilation'),
  browser:inline('browser'),
  flows:inline('flows'),
  project:inline('project'),
  results:inline('results'),
  cloud:{load:()=>({
    freeAllowance:async(...args:Parameters<typeof import('./assistant/free-allowance.js').registerFreeAllowance>)=>(await import('./assistant/free-allowance.js')).registerFreeAllowance(...args),
    destination:async(...args:Parameters<typeof import('./assistant/cloud.js').registerCloud>)=>(await import('./assistant/cloud.js')).registerCloud(...args),
  })},
  operator:{load:async()=>(await import('./assistant/operator.js')).registerLocalOperator},
  debug:{load:async()=>({
    journey:(await import('./mcp.js')).mcpAreas.debug.journey,
    browser:async(...args:Parameters<typeof import('./assistant/browser-debug.js').registerBrowserDebug>)=>(await import('./assistant/browser-debug.js')).registerBrowserDebug(...args),
  })},
};

export const hostContributions={...providerContributions,readers:{...readers,...replayReaders},mcpTools};
export const hostPart=hostParts(hostContributions);
