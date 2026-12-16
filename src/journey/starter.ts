import {randomUUID} from 'node:crypto';
import {link,open,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import {stringify} from 'yaml';

export function startURL(value:string) {
  let url:URL;
  try {url=new URL(value);} catch {throw Error('Expected an HTTP or HTTPS URL');}
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password ||
      /password|passwd|secret|token|key|auth|session|code|credential/i.test([...url.searchParams.keys(),url.hash].join(' ')))
    throw Error('Use an HTTP or HTTPS starting URL without credentials or sensitive parameters');
  return url.href;
}

export function outputExists() {return Error('Output already exists. Choose a new file.');}

export async function publish(output:string,content:string) {
  const temp=join(dirname(output),'.'+basename(output)+'.'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600);
  try {
    try {await file.writeFile(content);} finally {await file.close();}
    // Publish only complete data and never replace a file or symlink created while recording.
    await link(temp,output);
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code==='EEXIST') throw outputExists();
    throw error;
  } finally {
    await unlink(temp).catch(error=>{if(error.code!=='ENOENT') throw error;});
  }
}


const help='miniperf init [--type api|browser] [--url URL] [--output FILE] [--json]';
export async function initCommand(args:string[]) {
  const {values}=parseArgs({args,options:{
    type:{type:'string',default:'api'},url:{type:'string'},output:{type:'string',short:'o',default:'miniperf.yaml'},
    help:{type:'boolean',short:'h'},json:{type:'boolean'}
  }});
  if(values.help){console.log(help);return 0;}
  if(!['api','browser'].includes(values.type)||!/[.]ya?ml$/i.test(values.output)||/[.]lock[.]ya?ml$/i.test(values.output)) throw Error(help);
  const url=startURL(values.url??'https://example.com/').replaceAll('${',()=> '$${');
  const step=values.type==='api'?{request:{url,method:'GET',status:200}}:{go:url};
  const source=stringify({version:1,scenarios:{smoke:{steps:[step]}}},{lineWidth:0});
  const file=resolve(values.output);
  await publish(file,source);
  console.log(values.json?JSON.stringify((await import('../schemas/index.js')).published('init-result',{file,type:values.type})):'Created '+file+'. Review the target before running miniperf run.');
  return 0;
}
