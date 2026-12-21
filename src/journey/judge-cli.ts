import {readFile} from 'node:fs/promises';
import {CliArgumentError} from '../arguments.js';
import {runCalibration,type CalibrationCase} from './judge-baseline.js';

export const judgeUsage='Usage: miniperf judge calibrate CORPUS.json [--provider NAME] [--model NAME] [--endpoint URL] [--api-key-env NAME]';

/** `miniperf judge calibrate`: run a golden corpus through the real judge and print the disagreement and drift report. */
export async function judgeCommand(argv:string[]):Promise<number> {
  if(argv.length===1&&['--help','-help','-h'].includes(argv[0])){process.stdout.write(judgeUsage+'\n');return 0;}
  const [action,file,...rest]=argv;
  if(action!=='calibrate'||!file||file.startsWith('-'))throw new CliArgumentError(judgeUsage);
  const flags:Record<string,string>={};
  for(let i=0;i<rest.length;i+=2){
    const name=rest[i]?.replace(/^--?/,'');
    if(!['provider','model','endpoint','api-key-env'].includes(name)||rest[i+1]===undefined)throw new CliArgumentError(judgeUsage);
    flags[name]=rest[i+1];
  }
  const cases=JSON.parse(await readFile(file,'utf8')) as CalibrationCase[];
  if(!Array.isArray(cases)||!cases.length)throw new CliArgumentError('Expected a non-empty JSON array of calibration cases');
  const keyName=flags['api-key-env'],apiKey=keyName?process.env[keyName]:undefined;
  if(keyName&&!apiKey)throw new CliArgumentError('Environment variable '+keyName+' is not set');
  const report=await runCalibration(cases,{signal:AbortSignal.timeout(10*60_000),credentials:{...(apiKey&&{apiKey})},
    ...(flags.endpoint&&{endpoint:flags.endpoint}),
    ...(flags.provider&&{defaultJudge:{provider:flags.provider,...(flags.model&&{model:flags.model})}})});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
  return 0;
}
