import {chmodSync,existsSync,mkdirSync,readFileSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {configHome} from './provider-defaults.js';
import {lockPath} from './compile.js';
import {bundleJourney} from './bundle.js';
import {miniperf} from '../command.js';

const validName=/^[a-zA-Z_]\w*$/;
// A project file is untrusted: it never reads the environment on its own. A variable that is not
// credential-looking may be offered at the prompt; the user still has to say yes.
const denied=/^(?:AWS_|GITHUB_|GH_|NPM_|NODE_AUTH|SSH_|GOOGLE_|GCP_|GCLOUD_|AZURE_|ANTHROPIC_|OPENAI_|MAXOPERF_|MINIPERF_|DOCKER_|KUBE|(?:GITLAB|SLACK|STRIPE|HF|HUGGINGFACE|DIGITALOCEAN|CLOUDFLARE|DATADOG|SENTRY|VERCEL|NETLIFY|HEROKU|TWILIO|SENDGRID|PYPI|DISCORD|TELEGRAM)_)|(?:^|_)(?:PRIVATE_KEY|SECRET_ACCESS_KEY)$/;

export const deniedEnvName=(name:string)=>denied.test(name);

const storeFile=()=>join(configHome(),'miniperf','secrets.json');
// Which projects may use each stored name: NAME -> real project paths, or '*' for any project.
const consentFile=()=>join(configHome(),'miniperf','secret-projects.json');
const anyProject='*';

function readJson(file:string):Record<string,unknown>{
  if(!existsSync(file))return {};
  let data:unknown;
  try{data=JSON.parse(readFileSync(file,'utf8'));}
  catch{throw Error('Secret store '+file+' is not valid JSON. Fix or delete it.');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Secret store '+file+' is not valid JSON. Fix or delete it.');
  return data as Record<string,unknown>;
}

const readStore=()=>Object.fromEntries(Object.entries(readJson(storeFile())).filter(([k,x])=>validName.test(k)&&typeof x==='string')) as Record<string,string>;
function readConsent():Record<string,string[]>{
  const out:Record<string,string[]>={};
  for(const [k,x] of Object.entries(readJson(consentFile())))if(validName.test(k)&&Array.isArray(x))out[k]=x.filter((p):p is string=>typeof p==='string');
  return out;
}

function writeAtomic(file:string,data:unknown){
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+process.pid+'.tmp';
  writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600});
  chmodSync(temp,0o600);
  renameSync(temp,file);
}
const writeStore=(data:Record<string,string>)=>writeAtomic(storeFile(),data);
const writeConsent=(data:Record<string,string[]>)=>writeAtomic(consentFile(),data);

/** The project's identity for consent: its resolved real path. */
const projectId=(file:string)=>{try{return realpathSync(file);}catch{return resolve(file);}};
// A store entry with no consent record predates project lists and stays usable by any project.
const allowed=(consent:Record<string,string[]>,name:string,id:string)=>!Object.hasOwn(consent,name)||consent[name].includes(anyProject)||consent[name].includes(id);
function allow(name:string,ids:string[]){
  const consent=readConsent();
  const have=consent[name]??[];
  consent[name]=have.includes(anyProject)||ids.includes(anyProject)?[anyProject]:[...new Set([...have,...ids])];
  writeConsent(consent);
}

/** Project-local KEY=value file. Comments and blank lines are ignored; surrounding quotes are removed. */
function readLocal(file:string):Record<string,string>{
  const path=join(dirname(file),'.miniperf','secrets.env');
  if(!existsSync(path))return {};
  const out:Record<string,string>={};
  for(const line of readFileSync(path,'utf8').split(/\r?\n/)){
    const match=/^\s*(?:export\s+)?([a-zA-Z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if(match)out[match[1]]=match[2].replace(/^(["'])(.*)\1$/,'$2');
  }
  return out;
}

/** Non-interactive lookup for checks that must never prompt or announce: the stores only, never the environment. */
export function lookupSecret(file:string,name:string):{value?:string;error?:string}{
  try{
    const local=readLocal(file);
    if(Object.hasOwn(local,name))return {value:local[name]};
    const user=readStore();
    if(Object.hasOwn(user,name)&&allowed(readConsent(),name,projectId(file)))return {value:user[name]};
    return {};
  }catch(error){return {error:error instanceof Error?error.message:String(error)};}
}

const reference=/\$\{secret\.([a-zA-Z_]\w*)\}/g;

/** Names written as ${secret.NAME} in the project, its includes and its frozen lock. */
export function secretNames(file:string):string[]{
  const names=new Set<string>();
  try{for(const name of bundleJourney(file).bindings.secret)names.add(name);}
  catch{try{for(const m of readFileSync(file,'utf8').matchAll(reference))names.add(m[1]);}catch{}}
  try{for(const m of readFileSync(lockPath(file),'utf8').matchAll(reference))names.add(m[1]);}catch{}
  return [...names].filter(name=>validName.test(name)).sort();
}

function ask(question:string,hidden:boolean):Promise<string>{
  return new Promise((done,fail)=>{
    const input=process.stdin;
    let text='';
    input.setRawMode?.(true);
    process.stderr.write(question);
    input.resume();
    const finish=()=>{input.setRawMode?.(false);input.pause();input.off('data',onData);process.stderr.write('\n');};
    const onData=(chunk:Buffer)=>{
      for(const char of chunk.toString('utf8')){
        if(char==='\r'||char==='\n'){finish();return done(text);}
        if(char==='\u0003'){finish();return fail(Error('Cancelled'));}
        if(char==='\u007f'||char==='\b')text=text.slice(0,-1);
        else if(char>=' '){text+=char;if(!hidden)process.stderr.write(char);}
      }
    };
    input.on('data',onData);
  });
}

async function readStdin(){
  let text='';
  for await(const chunk of process.stdin)text+=chunk;
  return text.replace(/\r?\n$/,'');
}

const checkName=(name?:string)=>{
  if(!name||!validName.test(name))throw Error('Expected a secret name such as SHOPPER_PASSWORD');
  return name;
};

export async function secretCommand(args:string[]):Promise<number>{
  const usage='Usage: miniperf secret set NAME [--for FILE]... [--any-project] | list | rm NAME\n'+
    'set reads the value from a hidden prompt or from standard input. It allows the project in the current directory\n'+
    '(miniperf.yaml) by default; --for FILE allows another project, --any-project allows every project.';
  if(args.length===1&&['--help','-h'].includes(args[0])){console.log(usage);return 0;}
  const forFiles:string[]=[];
  let any=false;
  const plain:string[]=[];
  for(let i=0;i<args.length;i++){
    if(args[i]==='--any-project')any=true;
    else if(args[i]==='--for'){if(!args[++i])throw Error(usage);forFiles.push(args[i]);}
    else plain.push(args[i]);
  }
  const [action,name,...rest]=plain;
  if(rest.length||!['set','list','rm'].includes(action??'')||(action!=='set'&&(any||forFiles.length)))throw Error(usage);
  if(action==='list'){
    if(name)throw Error(usage);
    const store=readStore(),consent=readConsent();
    const legacy=Object.keys(store).filter(key=>!Object.hasOwn(consent,key));
    if(legacy.length){
      for(const key of legacy)consent[key]=[anyProject];
      writeConsent(consent);
      console.error('Note: '+legacy.join(', ')+' had no project list and now allow any project. Narrow one with: '+miniperf+' secret set NAME --for FILE');
    }
    for(const key of Object.keys(store).sort())console.log(key+(consent[key].includes(anyProject)?'':'  ('+consent[key].join(', ')+')'));
    return 0;
  }
  checkName(name);
  const data=readStore();
  if(action==='rm'){
    if(!Object.hasOwn(data,name!)){console.error('No stored secret '+name);return 1;}
    delete data[name!];
    writeStore(data);
    const consent=readConsent();
    delete consent[name!];
    writeConsent(consent);
    return 0;
  }
  const defaultProject=resolve('miniperf.yaml');
  const ids=any?[anyProject]:forFiles.length?forFiles.map(f=>{
    if(!existsSync(f))throw Error('No project file '+f);
    return projectId(f);
  }):existsSync(defaultProject)?[projectId(defaultProject)]:[anyProject];
  const value=process.stdin.isTTY?await ask('Value for '+name+' (hidden): ',true):await readStdin();
  if(!value)throw Error('Empty secret value');
  writeStore({...data,[name!]:value});
  const consent=readConsent();
  consent[name!]=[];
  writeConsent(consent);
  allow(name!,ids);
  console.error('Stored '+name+(ids.includes(anyProject)?' for any project':' for '+ids.join(', ')));
  return 0;
}

/**
 * Names come from the project. Values come, per name, from --secret, the project-local
 * store, the user store (only for a project it allows), then a hidden prompt (which may offer a
 * non-credential environment variable). A project file is untrusted, so a stored value never
 * reaches a project the user has not allowed.
 */
export async function resolveSecrets(file:string,explicit:string[]=[]):Promise<Record<string,string>>{
  const out:Record<string,string>={};
  const names=[...new Set([...secretNames(file),...explicit])];
  if(!names.length)return out;
  const local=readLocal(file);
  const user=readStore();
  const id=projectId(file);
  const flagged=new Set(explicit);
  for(const name of names){
    const tty=process.stdin.isTTY&&process.stderr.isTTY;
    if(flagged.has(name)){
      if(!validName.test(name)||process.env[name]===undefined)throw Error('Missing environment binding: '+name);
      out[name]=process.env[name]!;
    }else if(Object.hasOwn(local,name))out[name]=local[name];
    else if(Object.hasOwn(user,name)&&allowed(readConsent(),name,id))out[name]=user[name];
    else if(Object.hasOwn(user,name)){
      if(tty&&/^y/i.test(await ask('Project '+id+' wants '+name+'. Allow? [y/N] ',false))){
        allow(name,[id]);
        out[name]=user[name];
      }else throw Error('Missing secret '+name+' for this project. Run: '+miniperf+' secret set '+name+' --for '+file);
    }else if(tty){
      if(!deniedEnvName(name)&&process.env[name]&&/^y/i.test(await ask('Use $'+name+' from the environment? [y/N] ',false))){
        out[name]=process.env[name]!;
        continue;
      }
      const value=await ask('Secret '+name+' (hidden): ',true);
      if(!value)throw Error('Missing secret '+name+'. Run: '+miniperf+' secret set '+name);
      out[name]=value;
      if(/^y/i.test(await ask('Save '+name+' for this project? [y/N] ',false))){
        writeStore({...readStore(),[name]:value});
        allow(name,[id]);
      }
    }else throw Error('Missing secret '+name+'. Run: '+miniperf+' secret set '+name+' --for '+file);
  }
  return out;
}
