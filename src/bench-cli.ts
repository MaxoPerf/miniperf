import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {CliArgumentError} from './arguments.js';
import {corpusRoot,packageRoot,parseSuites} from './bench/corpus.js';
import {compareSummaries,type Summary} from './bench/compare.js';
import {renderMarkdown,runBench} from './bench/harness.js';
import {resolveAi} from './journey/provider-defaults.js';

export const benchUsage='Usage: miniperf bench run --suite browser,api,load,runtime-ai --out DIR [--repeats N] [--pricing FILE]\n       miniperf bench compare --base summary.json --head summary.json [--max-regression PERCENT]';

/** bench ships in the repo checkout only: its corpus and throughput scripts are not part of the published package. */
function repoOnly():boolean{
  if(existsSync(join(packageRoot(),'scripts','api-engine-bench-lib.mjs'))&&existsSync(corpusRoot()))return true;
  process.stderr.write('miniperf bench requires a MiniPerf repo checkout (not available from an installed/packed package)\n');
  return false;
}

export async function benchCommand(argv:string[]):Promise<number>{
  if(!argv.length||['--help','-help','-h'].includes(argv[0]!)){process.stdout.write(benchUsage+'\n');return 0;}
  if(argv[0]==='compare')return compareCommand(argv.slice(1));
  if(argv[0]!=='run')throw new CliArgumentError('Unknown bench command "'+argv[0]+'".\n'+benchUsage);
  if(!repoOnly())return 1;
  const flags=new Map<string,string>();
  for(let i=1;i<argv.length;i+=2){
    const name=argv[i]!;
    if(!['--suite','--out','--repeats','--pricing'].includes(name)||argv[i+1]===undefined)throw new CliArgumentError('Unexpected "'+name+'".\n'+benchUsage);
    flags.set(name,argv[i+1]!);
  }
  const out=flags.get('--out');
  if(!out)throw new CliArgumentError('--out is required.\n'+benchUsage);
  const repeats=Number(flags.get('--repeats')??5);
  if(!Number.isInteger(repeats)||repeats<1)throw new CliArgumentError('--repeats must be a positive integer');
  const suites=parseSuites(flags.get('--suite')??'browser,api,load,runtime-ai');
  // Same provider discovery as compile: environment, then the saved `miniperf ai use` settings.
  const found=resolveAi({role:'compile',flags:{},needed:true,managed:false});
  const provider=found?{provider:found.settings.provider,model:found.settings.model,endpoint:found.settings.endpoint,
    apiKey:found.settings.apiKeyEnv?process.env[found.settings.apiKeyEnv]:undefined}:undefined;
  const {rows,corpusHash}=await runBench({suites,repeats,pricingFile:flags.get('--pricing'),provider});
  const meta={corpusHash,generatedAt:new Date().toISOString(),args:{suites,repeats,pricing:flags.get('--pricing')??null}};
  mkdirSync(out,{recursive:true});
  writeFileSync(join(out,'summary.json'),JSON.stringify({meta,rows},null,2)+'\n');
  writeFileSync(join(out,'summary.md'),renderMarkdown(rows,meta));
  process.stdout.write('Wrote '+join(out,'summary.json')+' and summary.md ('+rows.length+' cases)\n');
  return 0;
}

function readSummary(file:string):Summary{
  let data:any;
  try{data=JSON.parse(readFileSync(file,'utf8'));}catch(e){throw new CliArgumentError('Cannot read summary "'+file+'": '+(e as Error).message);}
  if(!Array.isArray(data?.rows))throw new CliArgumentError('"'+file+'" is not a bench summary.json (no rows array)');
  return data;
}

/** Pure diff of two summary.json files; exit 1 when any case regressed. Needs no checkout assets. */
function compareCommand(argv:string[]):number{
  const flags=new Map<string,string>();
  for(let i=0;i<argv.length;i+=2){
    if(!['--base','--head','--max-regression'].includes(argv[i]!)||argv[i+1]===undefined)throw new CliArgumentError('Unexpected "'+argv[i]+'".\n'+benchUsage);
    flags.set(argv[i]!,argv[i+1]!);
  }
  for(const required of ['--base','--head'])if(!flags.has(required))throw new CliArgumentError(required+' is required.\n'+benchUsage);
  const max=Number(flags.get('--max-regression')??20);
  if(!Number.isFinite(max)||max<0)throw new CliArgumentError('--max-regression must be a non-negative number');
  const {regressions,newCases}=compareSummaries(readSummary(flags.get('--base')!),readSummary(flags.get('--head')!),max);
  for(const n of newCases)process.stdout.write('new      '+n.suite+'/'+n.caseId+'\n');
  if(!regressions.length){process.stdout.write('bench compare: no regressions ('+newCases.length+' new cases)\n');return 0;}
  process.stdout.write('| case | regression |\n| --- | --- |\n');
  for(const r of regressions)process.stdout.write('| '+r.suite+'/'+r.caseId+' | '+r.reason+' |\n');
  process.stdout.write('bench compare: '+regressions.length+' regression(s)\n');
  return 1;
}
