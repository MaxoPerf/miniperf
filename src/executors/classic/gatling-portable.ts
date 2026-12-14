import {mkdir, writeFile} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import type {LifecycleContext} from '@maxoperf/miniperf-sdk';
import {defaults} from '../../defaults.js';
import {generatedFailure} from './gatling-generated.js';
import type {GatlingRequest} from './gatling-log.js';

type Fields = Record<string,unknown>;
export type GatlingBudget = {name:string; perStep:number|null; ids:Set<string>};

export async function portableGatling(config:Fields, scenario:Fields, settings:Fields) {
  const {concurrency} = config;
  const timed = config['hold-for'] !== undefined || config['ramp-up'] !== undefined;
  const iterations = timed ? null : config.iterations;
  const name = config['scenario-ref'] ?? config.scenarioName ?? config.scenarioId;
  if (typeof name !== 'string' || (config.executor !== undefined && config.executor !== 'gatling') ||
      ['delay','start-at','env','throughput'].some(key=>config[key] !== undefined) ||
      typeof concurrency !== 'number' || !Number.isSafeInteger(concurrency) || concurrency < 1 ||
      (timed && config['load-source'] !== 'yaml') ||
      (iterations !== null && (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 1)))
    throw Error('Portable Gatling requires positive integer concurrency and iterations, or loadSource: yaml with holdFor for timed requests');
  if (Object.keys(settings).some(key=>key !== 'properties' ||
      !isDeepStrictEqual(settings.properties,defaults.modules.gatling.properties)))
    throw Error('Portable Gatling requires the default module options');

  let files: Record<string,string>;
  let ids: Set<string>;
  const allowed = ['MiniPerfSimulation.java','logback.xml'];
  if (config['load-source'] === 'yaml') {
    const {validateGatlingRequests,loadTiming} = await import('../../journey/bundle.js');
    const schedule = iterations === null ? loadTiming(config,'gatling') : {iterations};
    validateGatlingRequests(scenario,name,concurrency,iterations);
    const offset = scenario['data-offset'] ?? 0;
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
      throw Error('Gatling data-offset must be a non-negative integer');
    const {gatlingRequests} = await import('./gatling-requests.js');
    ({files,ids} = await gatlingRequests(config,scenario,offset,schedule));
    allowed.push('rows.txt');
  } else {
    if (iterations === null) throw Error('Portable Gatling steps require positive integer iterations');
    const {portableGatlingFiles} = await import('../../journey/api-portable-jmeter.js');
    files = portableGatlingFiles(scenario,name,concurrency,iterations);
    ids = new Set((scenario.steps as {id:string}[]).map(step=>step.id));
    allowed.push('MiniPerfCorrelation.java');
  }
  if (!files['MiniPerfSimulation.java'] || Object.keys(files).some(key=>!allowed.includes(key)))
    throw Error('Unexpected portable Gatling files');
  const budget = {name,perStep:iterations === null ? null : concurrency*iterations,ids};

  // Neither a project-local mvnw nor the source directory's logging, build
  // options or classpath may influence a portable worker.
  const bundle = process.env.MINIPERF_GATLING_PROJECT;
  const binary = process.env.MINIPERF_GATLING_PATH ?? (bundle && join(bundle,'mvnw'));
  const repository = process.env.MINIPERF_GATLING_MAVEN_REPOSITORY ?? (bundle && join(bundle,'.m2/repository'));
  const java = process.env.MINIPERF_GATLING_JAVA_HOME ?? process.env.JAVA_HOME;
  if (!binary || !repository || !isAbsolute(binary) || !isAbsolute(repository) ||
      (java !== undefined && !isAbsolute(java)))
    throw Error('Portable Gatling requires MINIPERF_GATLING_PROJECT or absolute Maven and repository paths');
  const env = {
    PATH:process.env.PATH, HOME:process.env.HOME, TMPDIR:process.env.TMPDIR,
    JAVA_HOME:java, REPO_HOME:repository, MAVEN_SKIP_RC:'true',
  };
  return {files,budget,binary,repository,env};
}

export async function stagePortableGatling(stage:string, files:Record<string,string>) {
  const java = join(stage,'src/test/java');
  const resources = join(stage,'src/test/resources');
  await mkdir(java,{recursive:true});
  await mkdir(resources);
  const options = {mode:0o600,flag:'wx'};
  await writeFile(join(resources,'gatling.conf'),'gatling.data.enableAnalytics = false\n',options);
  if (files['rows.txt'] !== undefined)
    await writeFile(join(resources,'rows.txt'),files['rows.txt'],options);
  // Never dump resolved request URLs, headers or session state on a KO.
  await writeFile(join(resources,'logback-test.xml'),files['logback.xml'] ??
    '<configuration><root level="OFF"/></configuration>\n',options);
  for (const file of ['MiniPerfSimulation.java','MiniPerfCorrelation.java']) {
    if (files[file]) await writeFile(join(java,file),files[file],options);
  }
}

export async function emitPortableGatling(context:LifecycleContext, scenarioId:string,
    {name,ids,perStep}:GatlingBudget, rows:GatlingRequest[]) {
  const counts = new Map<string,number>();
  let failed = 0;
  for (const row of rows) {
    const count = (counts.get(row.label) ?? 0) + 1;
    if (!ids.has(row.label) || (perStep !== null && count > perStep) || row.groups.length)
      throw Error('Unexpected portable Gatling request measurement');
    counts.set(row.label,count);
    const base = {
      kind:'observation', timestamp:row.timestampMs, timestampMs:row.timestampMs,
      scenarioId, scenarioRef:name, executor:'gatling', label:row.label, sampleKind:'request',
      elapsedMs:row.elapsedMs, evidenceAvailability:'unavailable',
    };
    if (row.passed) await context.emit({...base,outcome:'passed'});
    else {
      failed++;
      const failure = generatedFailure(row.message);
      const code = failure?.responseCode;
      await context.emit({...base,outcome:failure?.outcome ?? 'failed_error_code',
        ...(code && {responseCode:code}),
        error:{code:code ?? '',message:failure?.outcome === 'failed_assertion'
          ? 'Gatling request assertion failed' : 'Gatling HTTP request failed'}});
    }
  }
  if (failed) throw Error(`Portable Gatling failed ${failed} of ${rows.length} observed requests`);
  // The deadline can fall between requests in an iteration. Only fixed schedules
  // have a known request budget, and only completed requests enter the log.
  if (perStep !== null && rows.length !== ids.size*perStep)
    throw Error(`Portable Gatling observed ${rows.length} of ${ids.size*perStep} expected requests`);
}
