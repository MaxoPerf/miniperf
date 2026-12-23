// `miniperf run URL`: writes a normal journey that the built-in engine runs, and reads --users and --duration.
import {existsSync} from 'node:fs';
import {mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {shellQuote} from './failures.js';
import {parsePacing} from './pacing.js';
import {publish,startURL} from './starter.js';

export interface QuickLoad {users?:number;durationMs?:number;
  /** The duration as typed, with a unit. */
  duration?:string}

/** --users and --duration, checked before anything is read or sent. */
export function loadFlags(users:string|undefined,duration:string|undefined):QuickLoad|undefined {
  if(users===undefined&&duration===undefined)return;
  if(users!==undefined&&!(/^\d+$/.test(users)&&Number.isSafeInteger(Number(users))&&Number(users)>0))
    throw Error('--users must be a whole number from 1.');
  const load:QuickLoad={...(users!==undefined&&{users:Number(users)})};
  if(duration===undefined)return load;
  const text=/^\d+(\.\d+)?$/.test(duration)?duration+'s':duration;
  try{load.durationMs=parsePacing({duration:text}).durationMs!;}
  catch{throw Error('--duration must be longer than 0, for example 30s.');}
  return {...load,duration:text};
}

/** A URL, also one without a scheme such as localhost:3000. A file of that name stays a file. */
export function isAddress(value:string) {
  return /^[a-z][\w+.-]*:\/\//i.test(value)||
    !existsSync(value)&&/^(?:[^/?#]*@)?(?:localhost|\[[\da-f:]+\]|[\w-]+(?:\.[\w-]+)*(?=:\d))(?::\d+)?(?:[/?#]|$)/i.test(value);
}

/** The next step when no file was named and miniperf.yaml is absent, or a host was typed without a scheme. */
export function missingProject(given:string|undefined) {
  if(existsSync(given??'miniperf.yaml'))return;
  if(given===undefined)return Error('No miniperf.yaml here. Run: miniperf init, or miniperf run URL');
  if(/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(given)&&!/\.(ya?ml|json)$/i.test(given))
    return Error('No file '+given.split(/[?#]/)[0]+'. For an address add https://: miniperf run '+shellQuote('https://'+given.split(/[?#]/)[0]));
}

function addresses(values:readonly string[]) {
  return values.map(value=>{
    // The messages never repeat a user name, a password or a query.
    const shown=value.replace(/^[a-z][\w+.-]*:\/\//i,'').replace(/^[^/?#]*@/,'').split(/[?#]/)[0];
    const url=/^https?:\/\//i.test(value)?URL.parse(value):null;
    if(!url)throw Error('Add http:// or https:// to '+shown+'.');
    if(url.username||url.password)
      throw Error('Remove the user name and password from the URL. Put them in a secret and an auth block.');
    url.hash='';
    try{startURL(url.href);}
    catch(error){throw Error((error as Error).message+': '+shown+'. Save the value with miniperf secret set NAME and write ${secret.NAME} in a project file.');}
    return url;
  });
}

const scalar=(value:string)=>stringify(value.replaceAll('${',()=>'$${'),{lineWidth:0}).trimEnd();

export function quickProject(urls:readonly string[],load:QuickLoad) {
  const parsed=addresses(urls),{origin}=parsed[0];
  // A path that starts with // would read as another host.
  const paths=parsed.map(url=>url.origin===origin&&!url.pathname.startsWith('//')?url.pathname+url.search:url.href);
  const timed=load.users!==undefined||load.duration!==undefined;
  return `# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json
version: 1
baseURL: ${scalar(origin)}
scenarios:
  quick:
    steps:
${paths.map(path=>'      - request: '+scalar(path)).join('\n')}
execution:
  - {scenario: quick, executor: http, concurrency: ${load.users??1}, ${timed?'duration: '+(load.duration??'30s'):'iterations: 1'}}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
`;
}

/** Saves the journey under .miniperf/quick and returns its path from `cwd`. Other content gets a numbered name. */
export async function saveQuickFile(urls:readonly string[],load:QuickLoad,cwd:string) {
  const text=quickProject(urls,load);
  const host=addresses(urls)[0].host.replace(/[^\w.-]+/g,'-').replace(/^-+|-+$/g,'');
  const folder=join('.miniperf','quick');
  await mkdir(join(cwd,folder),{recursive:true});
  for(let index=1;;index++){
    const file=join(folder,host+(index>1?'-'+index:'')+'.yaml');
    const existing=await readFile(join(cwd,file),'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return undefined;});
    if(existing===text)return file;
    if(existing!==undefined)continue;
    await publish(join(cwd,file),text);
    return file;
  }
}

/** What will happen and where the file is. No query or fragment is printed. */
export function quickNotice(urls:readonly string[],load:QuickLoad,file:string) {
  const parsed=addresses(urls),to=parsed.map(url=>url.origin+url.pathname).join(', ');
  const users=load.users??1;
  const first=load.users===undefined&&load.duration===undefined
    ?(parsed.length>1?parsed.length+' requests':'One request')+' → '+to+' (add --users 10 --duration 30s for a load test)'
    :'Load test: '+users+' user'+(users===1?'':'s')+' for '+(load.duration??'30s')+' → '+to;
  return first+'\nSaved as '+file+'. Edit it and run: miniperf run '+shellQuote(file);
}
