// `miniperf project write "words"`: show what the words add to a project file, and write it with --into.
import {chmodSync,existsSync,readFileSync,realpathSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {stringify} from 'yaml';
import {parseArgs} from '../cli-options.js';
import {safe} from '../terminal/chart.js';
import {fromWords,writeWords,type WordsKind} from './from-words.js';
import {createProvider} from './provider.js';
import {applyAiDefaults,expandProfile} from './provider-defaults.js';
import {blocking,describeProblem,validateProject} from './validate.js';
import {miniperf} from '../command.js';

export const writeUsage='miniperf project write "WORDS" [--into FILE] [--kind requests|load|criteria] [--provider NAME] [--model NAME]';

/** The lines that differ, with the two lines around them. */
export function lineDiff(before:string,after:string){
  const a=before?before.replace(/\n$/,'').split('\n'):[],b=after.replace(/\n$/,'').split('\n');
  const common=Array.from({length:a.length+1},()=>new Uint32Array(b.length+1));
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
    common[i]![j]=a[i]===b[j]?common[i+1]![j+1]!+1:Math.max(common[i+1]![j]!,common[i]![j+1]!);
  const lines:string[]=[];
  for(let i=0,j=0;i<a.length||j<b.length;){
    if(i<a.length&&j<b.length&&a[i]===b[j]){lines.push('  '+a[i]);i++;j++;}
    else if(i<a.length&&(j>=b.length||common[i+1]![j]!>=common[i]![j+1]!))lines.push('- '+a[i++]);
    else lines.push('+ '+b[j++]);
  }
  const near=(at:number)=>lines.slice(Math.max(0,at-2),at+3).some(line=>line[0]!==' ');
  return lines.filter((_,at)=>near(at)).join('\n');
}

/** Replaces the file in one step, so that a stop in between leaves the old one. It keeps the line ends, the rights and a link. */
function replaceFile(file:string,before:string|undefined,text:string){
  const now=existsSync(file)?readFileSync(file,'utf8'):undefined;
  if(now!==before)throw Error(file+' changed while the AI answered. Nothing was written. Run the command again.');
  const target=now===undefined?file:realpathSync(file),temporary=target+'.'+process.pid+'.tmp';
  try{
    writeFileSync(temporary,before?.includes('\r\n')?text.replace(/\r?\n/g,'\r\n'):text,{flag:'wx',mode:now===undefined?0o666:0o600});
    if(now!==undefined)chmodSync(temporary,statSync(target).mode);
    renameSync(temporary,target);
  }finally{rmSync(temporary,{force:true});}
}

export async function writeCommand(args:string[]){
  const {positionals:[words,...extra],values}=parseArgs({args,allowPositionals:true,options:{
    into:{type:'string'},kind:{type:'string'},help:{type:'boolean',short:'h'},provider:{type:'string'},model:{type:'string'},
    endpoint:{type:'string'},'api-key-env':{type:'string'},'api-key-header':{type:'string'},stream:{type:'boolean'},
  }});
  if(values.help){console.log(writeUsage);return 0;}
  const kind=(values.kind??'requests') as WordsKind,into=values.into;
  if(words===undefined||extra.length||into===''||!['requests','load','criteria'].includes(kind))throw Error(writeUsage);
  const current=into!==undefined&&existsSync(into)?readFileSync(into,'utf8'):undefined;
  if(into!==undefined&&current===undefined&&kind!=='requests')throw Error(into+' does not exist. Write its requests first.');
  const flags:Record<string,any>={};
  for(const name of ['provider','model','endpoint','api-key-env','api-key-header','stream'] as const)flags['compile-'+name]=values[name];
  applyAiDefaults(flags,{role:'compile',needed:true,managed:false,detect:true});
  if(!flags['compile-provider'])throw Error('This needs an AI provider. Run "'+miniperf+' ai use" or pass --provider.');
  const settings=expandProfile({provider:flags['compile-provider'],model:flags['compile-model'],endpoint:flags['compile-endpoint'],
    apiKeyEnv:flags['compile-api-key-env'],apiKeyHeader:flags['compile-api-key-header'],stream:flags['compile-stream']});
  const {apiKeyEnv,...options}=settings;
  if(apiKeyEnv&&!process.env[apiKeyEnv])throw Error('Set the environment variable '+apiKeyEnv);
  const controller=new AbortController(),stop=()=>controller.abort();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    const provider=createProvider({...options,apiKey:apiKeyEnv?process.env[apiKeyEnv]:undefined,signal:controller.signal,inheritAgentKey:false});
    const file=into===undefined?undefined:resolve(into);
    const result=await fromWords({kind,words,current,file:current===undefined?undefined:file,ask:provider.ask});
    const changes=!!(result.steps||result.execution||result.criteria);
    let text:string|undefined;
    if(changes&&file){
      text=writeWords(current??'version: 1\nscenarios:\n  main:\n    steps: []\n',result);
      if(current===undefined){
        const problems=validateProject(text,file).filter(blocking);
        if(problems.length)throw Error(problems.map(problem=>describeProblem(problem,into!)).join('\n')+
          '\nA new file has no baseURL. Name full addresses in the words.');
      }
    }
    if(text!==undefined)replaceFile(file!,current,text);
    const show=(value:string)=>console.log(value.split('\n').map(line=>safe(line)).join('\n'));
    if(result.question)show(result.question);
    else if(changes)show(text===undefined?stringify({...result,left:undefined}).trimEnd():lineDiff((current??'').replaceAll('\r\n','\n'),text));
    else if(result.noRampUp||result.onlyAtEnd)show('Nothing to write: the words only say '+(result.noRampUp?'that there is no ramp up.':'when to judge.'));
    if(result.left)show('Not written: '+result.left.join('; '));
    if(text!==undefined)show('Wrote '+into);
    return changes?0:1;
  }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
