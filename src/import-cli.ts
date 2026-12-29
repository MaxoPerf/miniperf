import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import {dirname,join,relative,resolve} from 'node:path';
import {CliArgumentError} from './arguments.js';
import {nativeReportFormats,selectFormatVersion,detectedReaders} from './executors/import-snapshot.js';

export const importUsage='Usage: miniperf import <file-or-directory> --format <name> [--format-version <n>] [--output <dir>] [--report <file>] [--plain|--json]';
const names=()=>[...Object.keys(detectedReaders),...nativeReportFormats,'functional-ldjson','manifest-v1'];

/** Import saved results into a new results directory, then open or print them as inspect does. */
export async function runImport(args:string[]):Promise<number> {
  const options:{format?:string;version?:string;output?:string;report?:string;view:string[]} = {view:[]};
  let path:string|undefined;
  for(let i=0;i<args.length;i++){
    const arg=args[i]!.replace(/^--?/,'');
    const value=()=>{const next=args[++i];if(next===undefined||next.startsWith('-'))throw new CliArgumentError(importUsage);return next;};
    if(arg==='format'&&!options.format)options.format=value();
    else if(arg==='format-version'&&!options.version)options.version=value();
    else if(arg==='output'&&!options.output)options.output=value();
    else if(arg==='report'&&!options.report)options.report=value();
    else if((arg==='plain'||arg==='json')&&!options.view.length)options.view=arg==='plain'?['--plain']:[];
    else if(args[i]!.startsWith('-')||path)throw new CliArgumentError(importUsage);
    else path=args[i];
  }
  if(!path||!options.format)throw new CliArgumentError(importUsage);
  if(!names().includes(options.format))throw new CliArgumentError('Unknown format. Choose one of: '+names().join(', '));
  selectFormatVersion(options.format,options.version);
  const run=join(resolve('.miniperf','imports'),randomUUID());
  const output=resolve(options.output??run);
  await mkdir(dirname(run),{recursive:true});
  const config=run+'.json';
  const source=resolve(path);
  try {
    await writeFile(config,JSON.stringify({
      settings:{'artifacts-dir':output,captureErrorBodies:false},scenarios:{import:{}},
      execution:[{executor:'external-results-loader','data-file':relative(dirname(config),source),'data-format':options.format,
        ...(options.version!==undefined&&{'data-format-version':Number(options.version)}),scenario:'import'}],
    }),{flag:'wx',mode:0o600});
    const code:number=await new Promise((done,fail)=>{
      const child=spawn(process.execPath,[process.argv[1]!,'-n',config,'--quiet'],{stdio:['ignore','ignore','inherit'],env:{...process.env,MINIPERF_TELEMETRY:'0'}});
      child.on('error',fail);child.on('close',status=>done(status??1));
    });
    if(code!==0){process.stderr.write('Import failed with exit code '+code+'. Read '+join(output,'miniperf.log')+'\n');return code;}
  } finally { await rm(config,{force:true}); }
  if(options.report){
    const {externalReport}=await import('./journey/local-report.js');
    await writeFile(resolve(options.report),JSON.stringify(await externalReport(output))+'\n',{flag:'wx',mode:0o600});
  }
  const {runInspect}=await import('./inspect.js');
  return runInspect([output,...options.view]);
}
