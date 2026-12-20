import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {CliArgumentError} from './arguments.js';
import {corpusRoot,packageRoot,parseSuites} from './bench/corpus.js';
import {renderMarkdown,runBench} from './bench/harness.js';
import {resolveAi} from './journey/provider-defaults.js';

export const benchUsage='Usage: miniperf bench run --suite browser,api,load,runtime-ai --out DIR [--repeats N] [--pricing FILE]';

/** bench ships in the repo checkout only: its corpus and throughput scripts are not part of the published package. */
function repoOnly():boolean{
  if(existsSync(join(packageRoot(),'scripts','api-engine-bench-lib.mjs'))&&existsSync(corpusRoot()))return true;
  process.stderr.write('miniperf bench requires a MiniPerf repo checkout (not available from an installed/packed package)\n');
  return false;
}

export async function benchCommand(argv:string[]):Promise<number>{
  if(!argv.length||['--help','-help','-h'].includes(argv[0]!)){process.stdout.write(benchUsage+'\n');return 0;}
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
