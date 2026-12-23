import {randomUUID} from 'node:crypto';
import {link,open,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import {stringify} from 'yaml';
import {shellQuote} from './failures.js';

export function startURL(value:string) {
  let url:URL;
  try {url=new URL(value);} catch {throw Error('Expected an HTTP or HTTPS URL');}
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password ||
      /password|passwd|secret|token|key|auth|session|code|credential/i.test([...url.searchParams.keys(),url.hash].join(' ')))
    throw Error('Use an HTTP or HTTPS starting URL without credentials or sensitive parameters');
  return url.href;
}

export function outputExists() {return Error('Output already exists. Choose a new file.');}

/** The target and the fix, not the name of the temporary file beside it. */
function cannotWrite(output:string,error:NodeJS.ErrnoException) {
  const why={ENOENT:'the folder does not exist. Create it first, or choose another path.',ENOTDIR:'a part of the path is a file. Choose another path.',
    EACCES:'no permission. Choose a folder you can write to.',EPERM:'no permission. Choose a folder you can write to.',
    EROFS:'the folder is read-only. Choose a folder you can write to.'}[error.code??''];
  return why?Error('Cannot write '+output+': '+why):error;
}

export async function publish(output:string,content:string) {
  const temp=join(dirname(output),'.'+basename(output)+'.'+randomUUID()+'.tmp');
  const file=await open(temp,'wx',0o600).catch(error=>{throw cannotWrite(output,error);});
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


const help='miniperf init [--type api|browser|login|load] [--url URL] [--output FILE] [--json]';
const localURL='http://localhost:3000/';
const signIn='Sign-in steps are in English. MiniPerf finds your AI provider on the first run. Change it: miniperf ai use';

/** Each template is a journey against the URL: its origin is baseURL, the rest is the first address. */
function template(type:string,value:string) {
  const url=new URL(value);
  const at=(url.pathname.startsWith('//')?url.href:url.pathname+url.search).replaceAll('${',()=>'$${');
  const project=(scenarios:object,more:object={})=>stringify({version:1,baseURL:url.origin,scenarios,...more},{lineWidth:0});
  if(type==='browser') return '# Change the link and the text to what your page shows.\n'+
    project({smoke:{steps:[{go:at},{click:{css:'a'}},{assertText:{css:'h1',expected:'Welcome'}}]}});
  if(type==='login') return '# '+signIn+'\n'+project({login:{steps:[{go:at},
    'type "${secret.USER}" into #username','type "${secret.PASS}" into #password','click css button[type=submit]']}});
  if(type==='load') return project({load:{steps:[{request:at}]}},{
    execution:[{scenario:'load',executor:'http',concurrency:10,duration:'30s'}],
    reporting:[{module:'passfail',criteria:['fail > 0%','p95 > 500ms']}]});
  return '# The JSON check passes for any JSON reply. Point it at a field, for example {jsonpath: $.id}.\n'+
    project({smoke:{steps:[{request:{url:at,method:'GET',status:200,assertJsonpath:[{jsonpath:'$'}]}}]}});
}

/** An empty answer takes the default. Ctrl+C and end of input cancel. */
async function askURL() {
  const {createInterface}=await import('node:readline/promises');
  const io=createInterface({input:process.stdin,output:process.stderr,terminal:true});
  const closed=new Promise<undefined>(done=>{io.once('close',()=>done(undefined));io.once('SIGINT',()=>done(undefined));});
  try{
    const answer=await Promise.race([io.question('URL of the app to test ['+localURL+']: '),closed]).catch(()=>undefined);
    if(answer===undefined)throw Error('Cancelled. Nothing was written.');
    return answer.trim()||localURL;
  }
  finally{io.close();}
}

export async function initCommand(args:string[]) {
  const {values}=parseArgs({args,options:{
    type:{type:'string',default:'api'},url:{type:'string'},output:{type:'string',short:'o',default:'miniperf.yaml'},
    help:{type:'boolean',short:'h'},json:{type:'boolean'}
  }});
  if(values.help){console.log(help);return 0;}
  const {type,output}=values;
  if(!['api','browser','login','load'].includes(type)||!/[.]ya?ml$/i.test(output)||/[.]lock[.]ya?ml$/i.test(output)) throw Error(help);
  let given=values.url;
  if(given===undefined) {
    const {onTerminal}=await import('./provider-defaults.js');
    if(onTerminal({json:values.json})) given=await askURL();
    else console.error('No --url given, so the file points to '+localURL+'.');
  }
  const source='# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json\n'+template(type,startURL(given??localURL));
  const file=resolve(output);
  await publish(file,source);
  if(values.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('init-result',{file,type})));
  else if(type!=='login') console.log('Created '+output+'. Next: miniperf run '+shellQuote(output));
  else {
    const name=shellQuote(output),forFile=file===resolve('miniperf.yaml')?'':' --for '+name;
    console.log(['Created '+output+'. Next:','miniperf secret set USER'+forFile,'miniperf secret set PASS'+forFile,'miniperf run '+name,
      'Without a terminal, compile first: miniperf compile '+name+' --allow-generated',
      'Then run it with: miniperf run '+name+' --frozen',signIn].join('\n'));
  }
  return 0;
}
