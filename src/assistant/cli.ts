import {longOption} from '../cli-options.js';
import { hostedUsage, runHostedCommand } from './hosted-cli.js';
import {previewInference,sendInference} from './inference-plugin.js';
import { resultFilter } from './result-filter.js';
import type { ResultFilter } from '../results.js';
import { AssistantService } from './service.js';
import { assistantAdapters, providerKey, previewProviderRequest, sendProviderRequest, type ProviderOptions } from './provider.js';
import {miniperf} from '../command.js';

const selections = {
  '--scenario-id':'scenarioId', '--scenario-ref':'scenarioRef', '--executor':'executor', '--label':'label',
  '--step-label':'stepLabel', '--tier':'sampleKind', '--sample-kind':'sampleKind',
  '--filter':'outcome', '--outcome':'outcome', '--exclude-failed-transactions':'outcome',
  '--from-ms':'fromMs', '--to-ms':'toMs',
} as const satisfies Record<string,keyof ResultFilter>;

function selection(values:Record<string,string>): ResultFilter {
  const filter:Record<string,unknown> = {};
  for (const [option,field] of Object.entries(selections)) {
    const value = values[option];
    if (value === undefined) continue;
    if (!values['--results']) throw Error(option+' requires --results PATH');
    if (field in filter) throw Error('Repeated result selection for '+field);
    if (field === 'fromMs' || field === 'toMs') {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value)%1000)
        throw Error(option+' requires nonnegative epoch milliseconds aligned to a whole second');
      filter[field] = Number(value);
    } else filter[field] = option === '--exclude-failed-transactions' ? 'passed' : value;
  }
  const parsed = resultFilter.safeParse(filter);
  if (!parsed.success) throw Error('Choose --tier transaction|step|request and --filter all|passed|failed_error_code|failed_assertion');
  return parsed.data;
}

type IO = {stdout?: (text:string)=>void; stderr?: (text:string)=>void; signal?:AbortSignal; env?:NodeJS.ProcessEnv};
/** Scriptable entrypoint; outbound requests are always preceded by a digest-bound preview. */
// Chat providers know nothing about the project format. It is part of the previewed prompt, so the digest covers it.
const PROJECT_FORMAT = 'Reply with one MiniPerf project as plain YAML, without code fences or commentary. Shape: version: 1; execution: [{scenario: <name>, executor: http, concurrency: 1, iterations: 1}]; scenarios: {<name>: {steps: [{request: {url: TARGET/path, method: GET, status: 200}}]}}. Web addresses are redacted, so write the literal TARGET where the scheme and host belong, for the user to replace. Description: ';

export async function runAssistantCommand(argv:string[], workspace:string, io:IO = {}): Promise<number> {
  const write = io.stdout ?? (text => { process.stdout.write(text); });
  let apiKey:string|undefined;
  const containsKey=(text:string)=>apiKey && (text.includes(apiKey) || text.includes(JSON.stringify(apiKey).slice(1,-1)));
  const out=(text:string)=>{
    if (containsKey(text))
      throw new Error('Provider preview contains the selected credential');
    write(text);
  };
  const err = io.stderr ?? (text => { process.stderr.write(text); });
  try {
    const [operation,...args] = argv;
    if (operation === 'hosted') return await runHostedCommand(args,out,io.env ?? process.env,io.signal);
    if (!operation || longOption(operation) === '--help') {
      out('Usage: miniperf assistant <author|diagnose|explain> [--results PATH [--include-result-summary|--include-result-comparison]] [--file PATH [--content YAML]] [--endpoint URL --model NAME --prompt TEXT|--describe TEXT] [--mode local|byo] [--plugin PACKAGE --provider namespace:id | --provider anthropic|codex|claude|agy|cursor] [--context TEXT] [--send --approve-digest SHA256] [--api-key-env NAME]\n');
      out('Use author --file PATH to validate journey actions without compiling AI instructions. Add --content YAML to preview edits.\n');
      out('Use explain --results RUN.ai.ldjson to inspect control visits offline without a provider.\n');
      out('Result selection: [--tier transaction|step|request] [--filter all|passed|failed_error_code|failed_assertion] [--scenario-id ID] [--scenario-ref NAME] [--executor NAME] [--label LABEL] [--step-label LABEL] [--from-ms INCLUSIVE] [--to-ms EXCLUSIVE]\n');
      out('Usage: miniperf assistant freeze (deprecated) --file PATH [--output DIR --revision SHA256 --apply --confirm]\n');
      out(hostedUsage);
      return 0;
    }
    if (!['author','diagnose','explain','freeze'].includes(operation)) throw new Error('Unknown assistant operation');
    if (operation === 'freeze') err('assistant: freeze is deprecated; use '+miniperf+' project freeze\n');
    const flags = new Set(['--send','--apply','--confirm','--include-result-summary','--include-result-comparison','--exclude-failed-transactions']);
    const allowed = operation==='freeze'
      ? new Set(['--file','--output','--revision','--apply','--confirm'])
      : new Set(['--plugin','--provider','--results','--file','--content','--base-digest','--endpoint','--model','--prompt','--describe','--context','--mode','--approve-digest','--api-key-env',...Object.keys(selections),...flags]);
    const values:Record<string,string> = {};
    for (let i=0;i<args.length;i++) {
      const arg=longOption(args[i]!);
      const eq=arg.indexOf('=');
      const key=eq < 0 ? arg : arg.slice(0,eq);
      // Unknown arguments may be credentials, even before --api-key-env is parsed.
      if (!allowed.has(key) || key in values) throw new Error('Unknown or repeated assistant option. See assistant --help.');
      if (flags.has(key)) {
        if (eq >= 0) throw Error(key+' takes no value');
        values[key]='true';
      } else {
        const value=eq < 0 ? args[++i] : arg.slice(eq+1);
        if (value === undefined || (eq < 0 && value.startsWith('--'))) throw Error('Missing value for '+key);
        values[key]=value;
      }
    }
    if (values['--describe'] !== undefined) {
      if (operation !== 'author' || values['--prompt'] !== undefined) throw Error('--describe drafts a new project with author and replaces --prompt');
      values['--prompt'] = PROJECT_FORMAT + values['--describe'];
    }
    const adapter=values['--plugin'] ? undefined : assistantAdapters.find(name=>name===values['--provider']);
    const env=io.env ?? process.env;
    const name=values['--api-key-env'];
    if (name!==undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid API key environment name');
    const agent=adapter !== undefined && adapter !== 'anthropic';
    const endpointPreview=!agent && !values['--plugin'] && !values['--send'] && !values['--apply'] &&
      (values['--endpoint'] || adapter === 'anthropic');
    const selectedKey=name && Object.hasOwn(env,name) ? env[name] : undefined;
    if (name && !selectedKey && !endpointPreview) throw new Error('API key environment variable is not set');
    apiKey=providerKey(adapter,selectedKey,env);
    const service = await AssistantService.create(workspace,{allowWrites:values['--apply']==='true'});
    if(operation==='freeze'){
      const path=values['--file'],output=values['--output'],revision=values['--revision'];
      if(!path)throw Error('Freeze requires --file PATH');
      if(!values['--apply']&&!values['--confirm']&&output===undefined&&revision===undefined){
        out(JSON.stringify({operation,preview:await service.previewFreeze(path)})+'\n');
      }else{
        if(!values['--apply']||!values['--confirm']||!output||!revision)
          throw Error('Freeze requires --output DIR --revision SHA256 --apply --confirm');
        const applied=await service.freezeProject(path,output,revision,async()=>true,io.signal??new AbortController().signal);
        out(JSON.stringify({operation,applied})+'\n');
      }
      return 0;
    }
    if(values['--results']?.endsWith('.ai.ldjson')){
      if(operation!=='explain'||Object.keys(values).length!==1)throw Error('Use explain --results RUN.ai.ldjson alone for local control receipts.');
      out(JSON.stringify({operation,results:await service.controlResults(values['--results'])})+'\n');
      return 0;
    }
    const filter = selection(values);
    const includeSummary = values['--include-result-summary'] === 'true';
    const includeComparison = values['--include-result-comparison'] === 'true';
    if (includeSummary && includeComparison) throw Error('Choose --include-result-summary or --include-result-comparison');
    if ((includeSummary || includeComparison) && (!values['--results'] || !(values['--endpoint'] || values['--provider']) || operation === 'author')) {
      const option = includeComparison ? '--include-result-comparison' : '--include-result-summary';
      throw new Error(option+' requires diagnose or explain, --results and an explicit provider');
    }
    let summaryContext: string | undefined;
    if (values['--results']) {
      const report = await service.results(values['--results'], filter, includeSummary ? 'summary' : includeComparison ? 'comparison' : undefined);
      if ('providerSummary' in report) summaryContext = JSON.stringify(report.providerSummary);
      if (report.comparison) summaryContext = JSON.stringify(report.comparison);
      const result = {evidence:report.evidence, summary:report.summary, explanation:report.explanation,
        ...(report.comparison && {comparison:report.comparison})};
      out(`${JSON.stringify({operation,results:result})}\n`);
    }
    if (values['--file'] && values['--content'] === undefined && operation === 'author') {
      if (values['--apply'] || values['--confirm'] || values['--base-digest']) throw new Error('Apply requires a file and proposed content');
      const validation = await service.validate(values['--file']);
      out(`${JSON.stringify({operation,validation})}\n`);
      if (!validation.valid) return 1;
    } else if (values['--file'] || values['--content'] !== undefined) {
      if (operation !== 'author' || !values['--file'] || values['--content'] === undefined) throw new Error('Author preview requires --file and --content');
      const preview = await service.preview(values['--file'],values['--content']);
      if (!preview.valid || !('baseDigest' in preview)) { out(`${JSON.stringify({operation,preview})}\n`); return 1; }
      if (values['--apply']) {
        if (!values['--confirm'] || !values['--base-digest'] || values['--base-digest'] !== preview.baseDigest) throw new Error('Apply requires --confirm and the reviewed --base-digest');
        const applied = await service.apply(values['--file'],values['--content'],preview.baseDigest!,preview.previewId!,true);
        out(`${JSON.stringify({operation,applied})}\n`);
      } else out(`${JSON.stringify({operation,preview})}\n`);
    } else if (values['--apply'] || values['--confirm'] || values['--base-digest']) throw new Error('Apply requires a file and proposed content');
    if (values['--endpoint'] || values['--model'] || values['--prompt'] || values['--send'] || values['--plugin'] || values['--provider']) {
      if (agent) {
        if (values['--endpoint'] || values['--mode']) throw new Error(`Provider ${adapter} uses its installed CLI and takes no --endpoint or --mode`);
        if (!values['--prompt']) throw new Error('Provider requires --prompt');
        if (adapter === 'agy' && values['--api-key-env'] !== undefined) throw new Error('Provider agy uses its CLI login and takes no --api-key-env');
      } else if (adapter) {
        if (!values['--model'] || !values['--prompt']) throw new Error('Provider anthropic requires --model and --prompt');
      } else if (!values['--endpoint'] || !values['--model'] || !values['--prompt']) throw new Error('Provider requires --endpoint, --model and --prompt');
      const endpoint=values['--endpoint'] ?? (adapter === 'anthropic' ? 'https://api.anthropic.com/v1/messages' : '');
      const mode=values['--mode'] ?? (adapter === 'anthropic' && !endpoint.startsWith('http:') ? 'byo' : 'local');
      if (mode !== 'local' && mode !== 'byo' && mode !== 'hosted') throw new Error('Unknown provider mode');
      const options:ProviderOptions={adapter,mode,endpoint,model:values['--model'] ?? '',prompt:values['--prompt'],context:[values['--context'],summaryContext].filter(Boolean).join('\n') || undefined};
      if (!adapter && (values['--plugin'] || values['--provider'])) {
        if (!values['--plugin'] || !values['--provider']) throw new Error('Use --provider '+assistantAdapters.join(', ')+', or --plugin PACKAGE with --provider namespace:id');
        if (mode === 'hosted') throw new Error('See '+miniperf+' assistant hosted --help for hosted operations');
        const preview=await previewInference(workspace,values['--plugin'],values['--provider'],
          {mode,endpoint:options.endpoint,model:options.model,prompt:options.prompt,context:options.context ?? '',operation:operation as 'author'|'diagnose'|'explain'},apiKey,name);
        out(JSON.stringify({operation,provider:values['--provider'],preview})+'\n');
        if (values['--send']) {
          if (!values['--approve-digest']) throw new Error('Sending requires the reviewed --approve-digest');
          const proposals=await sendInference(workspace,preview,{approved:true,previewDigest:values['--approve-digest'],apiKey,signal:io.signal,onText:out});
          out('\n');
          if (proposals.length) out(JSON.stringify({operation,toolProposals:proposals})+'\n');
        }
        return 0;
      }
      const preview=previewProviderRequest(options,apiKey,env);
      out(`${JSON.stringify({operation,provider:adapter ?? mode,preview})}\n`);
      if (values['--send']) {
        if (!values['--approve-digest']) throw new Error('Sending requires the reviewed --approve-digest');
        await sendProviderRequest(options,{approved:true,previewDigest:values['--approve-digest'],apiKey,signal:io.signal,onText:chunk=>out(chunk)},env);
        out('\n');
      }
    } else if (!values['--results'] && !values['--file']) throw new Error('Provide results, an author preview, or a provider request');
    return 0;
  } catch (error) {
    const message = error instanceof Error && !containsKey(error.message) ? error.message : 'operation failed';
    err(`assistant: ${message}\n`);
    return 1;
  }
}
