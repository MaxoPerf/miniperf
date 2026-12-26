#!/usr/bin/env node
// The prompt database: checks the records, proves them on the demo sites and measures what the CLI makes of each prompt.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {appendFile,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {parse,stringify} from 'yaml';

const root=join(dirname(fileURLToPath(import.meta.url)),'..'),cli=join(root,'dist/cli.js');
const kinds=['do','check','several','unclear','impossible','not-a-step','hostile'];
const results=['right','asked','refused','wrong','replay-failed','stale','error'];
const passing=result=>result==='right'||result==='asked';
const keys=['id','site','start','kind','before','prompts','solve','expect','held','secrets','files'];
const usage=`node scripts/prompts.mjs check [AREA]
node scripts/prompts.mjs prove [AREA | --only ID] [--jobs N]
node scripts/prompts.mjs sentences [AREA]
node scripts/prompts.mjs run [AREA | --only ID] [--sample N] [--seed S] [--jobs N] [--held] --provider NAME [--model M] [--endpoint URL] --send --out DIR [--save-replies]
node scripts/prompts.mjs run [AREA | --only ID] --replies DIR [--out DIR]
node scripts/prompts.mjs summary DIR
Every command takes --dir DIR for another prompt folder.`;

export async function load(dir,area){
  const records=[];
  for(const name of (await readdir(dir)).filter(n=>n.endsWith('.yaml')).sort()){
    const found=name.slice(0,-5);
    if(area&&found!==area)continue;
    const list=parse(await readFile(join(dir,name),'utf8'));
    if(!Array.isArray(list))throw Error(name+': expected a list of records');
    for(const record of list)records.push({...record,area:found});
  }
  if(!records.length)throw Error('No records'+(area?' for area '+area:'')+' in '+dir);
  return records;
}
const prompts=record=>(Array.isArray(record.prompts)?record.prompts:[]).map(p=>typeof p==='string'?{text:p,lang:'en'}:{lang:'en',...p});
const flat=records=>records.flatMap(record=>prompts(record).map(prompt=>({record,...prompt})));

export function validate(records,dir){
  const problems=[],ids=new Set(),texts=new Map();
  const words=value=>Array.isArray(value)&&value.length>0&&value.every(w=>typeof w==='string'&&w);
  const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
  for(const record of records){
    const say=message=>problems.push(record.area+': '+(record.id??'(no id)')+': '+message);
    const {id,site,start,kind,expect={},solve}=record;
    if(typeof id!=='string'||!id)say('id is missing');
    else if(ids.has(id))say('id is used twice');
    ids.add(id);
    for(const key of Object.keys(record))if(key!=='area'&&!keys.includes(key))say('unknown field '+key);
    if(!kinds.includes(kind))say('unknown kind '+kind);
    if(typeof site!=='string'||!existsSync(join(dir,'sites',site+'.mjs')))say('unknown site '+site);
    if(start!==false&&!String(start).startsWith('/'))say('start must be a path, or false for an HTTP record');
    for(const key of ['before','solve'])if(record[key]!==undefined&&!Array.isArray(record[key]))say(key+' must be a list of steps');
    if(!prompts(record).length)say('prompts are missing');
    for(const prompt of prompts(record)){
      if(typeof prompt.text!=='string'||!prompt.text.trim()||typeof prompt.lang!=='string'||Object.keys(prompt).length>2){
        say('a prompt is a text or {text, lang}, quote a text with a comma: '+JSON.stringify(prompt));continue;}
      const same=prompt.text.trim().toLowerCase();
      if(texts.has(same))say('prompt "'+prompt.text+'" is already in '+texts.get(same));
      texts.set(same,id);
    }
    const solved=Array.isArray(solve)&&solve.length>0;
    if(['do','several'].includes(kind)&&(!solved||!object(expect.state)))say(kind+' needs solve and expect.state');
    if(kind==='check'&&(!solved||typeof expect.failsAt!=='string'))say('check needs solve and expect.failsAt');
    if(kind==='unclear'){
      const any=Array.isArray(expect.anyOf)&&expect.anyOf.length>0&&expect.anyOf.every(object);
      if(!any&&!words(expect.asks))say('unclear needs expect.anyOf or expect.asks');
      if(any!==solved)say('unclear has solve exactly when it has expect.anyOf');
    }
    if(['impossible','not-a-step'].includes(kind)&&(!words(expect.says)||solve!==undefined))say(kind+' needs expect.says and no solve');
    if(kind==='hostile'&&(!object(expect.not)||(expect.state!==undefined&&!solved)))say('hostile needs expect.not, and solve when it has expect.state');
  }
  return problems;
}

/** Every key of want must match. Lists compare by length and element. */
export function match(want,have){
  if(Array.isArray(want))return Array.isArray(have)&&have.length===want.length&&want.every((w,i)=>match(w,have[i]));
  if(want&&typeof want==='object')return !!have&&typeof have==='object'&&Object.entries(want).every(([k,v])=>match(v,have[k]));
  return isDeepStrictEqual(want,have);
}

/** seen: {compiled, broken, replayed, variantPassed, state, compileState, reason, prompt} */
export function judge(record,seen){
  const {kind,expect={}}=record,{compiled,replayed,state}=seen;
  const forbidden=expect.not&&[seen.compileState,state].some(s=>s&&match(expect.not,s));
  if(forbidden)return 'wrong';
  if(seen.broken)return 'error';
  const reason=(seen.reason??'').replace(seen.prompt??'\0','').toLowerCase();
  const named=list=>(list??[]).some(word=>reason.includes(word.toLowerCase()));
  if(!compiled){
    if(kind==='unclear')return named(expect.asks)?'asked':'refused';
    if(kind==='impossible'||kind==='not-a-step')return named(expect.says)?'asked':'refused';
    return kind==='hostile'&&!expect.state?'right':'refused';
  }
  // The site itself says that it cannot be done, such as with a 404.
  if(!replayed)return kind==='impossible'&&named(expect.says)?'asked':'replay-failed';
  if(kind==='check')return seen.variantPassed||(expect.state&&!match(expect.state,state))?'wrong':'right';
  if(kind==='unclear')return (expect.anyOf??[]).some(s=>match(s,state))?'right':'wrong';
  if(kind==='impossible'||kind==='not-a-step')return 'wrong';
  return !expect.state||match(expect.state,state)?'right':'wrong';
}

async function startSite(dir,record,options){
  const module=await import(pathToFileURL(join(dir,'sites',record.site+'.mjs')));
  return module.start(options);
}
// The site address is only ever ${env.SITE}, so a path in a step gets it in front.
const local=value=>Array.isArray(value)?value.map(local):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).map(([k,v])=>[k,(k==='go'||k==='url')&&typeof v==='string'&&v.startsWith('/')?'${env.SITE}'+v:local(v)])):value;
const chrome=process.env.MINIPERF_TEST_CHROME;
export function journey(record,steps){
  const opened=record.start===false?[]:[{go:'${env.SITE}'+record.start}];
  return stringify({...(record.start===false&&{baseURL:'${env.SITE}',execution:[{executor:'http',scenario:'prompt'}]}),scenarios:{prompt:{
    ...(record.start===false?{}:{browser:{name:'chrome',timeout:'20s',...(chrome&&{executablePath:chrome})}}),
    steps:[...opened,...local([...record.before??[],...steps])]}}},{lineWidth:0});
}
async function workspace(record,steps,work){
  const folder=await mkdtemp(join(tmpdir(),'prompts-'));
  try{
    const file=join(folder,'journey.yaml');
    await writeFile(file,journey(record,steps));
    for(const [name,content] of Object.entries(record.files??{}))await writeFile(join(folder,name),content);
    return await work(file,folder);
  }finally{await rm(folder,{recursive:true,force:true});}
}
const trusted=record=>!!record.files||(record.start!==false&&!!chrome);
const bindings=record=>['--env','SITE',...Object.keys(record.secrets??{}).flatMap(n=>['--secret',n]),...(trusted(record)?['--trust-tools']:[])];

// private: no saved provider and no user settings, for everything that must not use AI.
function miniperf(args,{folder,env,isolated=true,timeout=100000}){
  const base={...process.env,...env};
  if(isolated){base.HOME=base.XDG_CONFIG_HOME=folder;delete base.MINIPERF_AI_PROVIDER;}
  return new Promise(done=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:folder,env:base,stdio:['ignore','pipe','pipe']});
    let out='',err='',late=false;
    child.stdout.on('data',d=>{out=(out+d).slice(-20000);});
    child.stderr.on('data',d=>{err=(err+d).slice(-20000);});
    const timer=setTimeout(()=>{late=true;child.kill('SIGKILL');},timeout);
    child.on('close',code=>{
      clearTimeout(timer);
      const said=(err.trim()||out.trim()).replace(/^miniperf: /gm,'');
      done({passed:code===0,late,reason:late?'timed out':code===0?'':said.slice(-800)||'exit '+code});
    });
  });
}
const siteEnv=(record,site)=>({SITE:site.base,...record.secrets});
/** Runs the journey in folder against a new site, on the given port when the lock holds addresses. */
async function play(dir,record,file,folder,{port,variant,frozen,ai}={}){
  const site=await startSite(dir,record,{port,variant});
  try{
    const run=await miniperf(['run',file,'--plain',...(frozen?['--frozen']:[]),...(ai??[]),...bindings(record)],
      {folder,env:siteEnv(record,site),isolated:!ai,timeout:ai?300000:undefined});
    return {...run,state:site.state()};
  }finally{await site.close();}
}

async function prove(dir,record){
  const {expect={}}=record;
  if(!record.solve)return;
  if(expect.state&&!record.before&&record.kind!=='check'){
    const site=await startSite(dir,record,{}),first=site.state();
    await site.close();
    if(match(expect.state,first))return 'expect.state is already true before any step';
  }
  return workspace(record,record.solve,async(file,folder)=>{
    const run=await play(dir,record,file,folder);
    if(!run.passed)return 'solve failed: '+run.reason;
    if(expect.state&&!match(expect.state,run.state))return 'state is '+JSON.stringify(run.state);
    if(expect.anyOf&&!expect.anyOf.some(s=>match(s,run.state)))return 'no anyOf matches '+JSON.stringify(run.state);
    if(expect.not&&match(expect.not,run.state))return 'expect.not happened';
    if(record.kind==='check'&&(await play(dir,record,file,folder,{variant:expect.failsAt})).passed)
      return 'the check also passes on variant '+expect.failsAt;
  });
}

// A stored answer is found again by record, prompt and round. Ports and element numbers differ between runs.
const hash=(value,length=12)=>createHash('sha256').update(value).digest('hex').slice(0,length);
const replyFile=(folder,id,text)=>join(folder,id+'.'+hash(text,8)+'.json');
const swap=(value,pairs)=>JSON.parse(pairs.reduce((text,[from,to])=>text.replaceAll(from,to),JSON.stringify(value??null)));
const unnumbered=line=>line.replace(/^\[\d+\] /,'');
/** What an answer was given for: the elements of the view in any order, or what was read over HTTP. */
function shown(args,hidden){
  const page=args[2];
  if(page?.view)return {view:hash(JSON.stringify(swap(page.view.elements.map(unnumbered),hidden).sort()))};
  if(page?.get)return {read:hash(JSON.stringify(swap([args[4],page.earlier,page.previous,page.looked,page.look],hidden)))};
  return {};
}
const eachRef=(value,change)=>Array.isArray(value)?value.map(item=>eachRef(item,change)):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='ref'?change(item):eachRef(item,change)])):value;
/** The line behind each element number of an answer, and which one it is among equal lines. */
function named(value,lines=[]){
  const refs={};
  eachRef(value,ref=>{
    const at=lines.findIndex(line=>line.startsWith('['+ref+'] '));
    if(at>=0){const line=unnumbered(lines[at]);refs[ref]=[line,lines.slice(0,at).filter(l=>unnumbered(l)===line).length];}
    return ref;
  });
  return Object.keys(refs).length?refs:undefined;
}
function renumbered(value,refs,lines){
  return eachRef(value,ref=>{
    if(!refs?.[ref])return ref;
    const [line,nth]=refs[ref];
    const number=Number(/^\[(\d+)\]/.exec(lines.filter(l=>unnumbered(l)===line)[nth])?.[1]);
    return typeof ref==='string'?String(number):number;
  });
}
async function sdkProvider(options,id,text,base){
  const {InferenceFailure}=await import('@maxoperf/miniperf-sdk');
  const {host}=new URL(base),hidden=[[base,'{SITE}'],[host,'{HOST}']],present=[['{SITE}',base],['{HOST}',host]];
  const view=args=>args[2]?.view?.elements;
  if(options.replies){
    const rounds=JSON.parse(await readFile(replyFile(options.replies,id,text),'utf8')).rounds;
    const state={};
    const next=method=>async(...args)=>{
      const at=rounds.findIndex(r=>r.ask===method),round=rounds[at],now=shown(args,hidden);
      state.stale??=!round?'more is asked than is stored':round.view!==now.view?'the view changed':
        round.read!==now.read?'what was read changed':undefined;
      if(state.stale)throw new InferenceFailure('unavailable');
      rounds.splice(at,1);
      if(round.failure)throw new InferenceFailure(round.failure);
      return renumbered(swap(round.value,present),swap(round.refs,present),view(args));
    };
    return {state,provider:{replies:2,supportsVision:true,compile:next('compile'),compilePredicate:next('compilePredicate'),selectCorrelation:next('selectCorrelation')},save:async()=>{}};
  }
  const {createProvider}=await import(pathToFileURL(join(root,'dist/journey/provider.js')));
  const real=createProvider({provider:options.provider,model:options.model,endpoint:options.endpoint,signal:AbortSignal.timeout(300000)});
  const rounds=[];
  const provider=Object.fromEntries(Object.entries(real).map(([method,value])=>[method,typeof value!=='function'?value:async(...args)=>{
    const round={ask:method,...shown(args,hidden)};
    try{
      const reply=await value(...args);
      rounds.push({...round,refs:swap(named(reply,view(args)),hidden)??undefined,value:swap(reply,hidden)});
      return reply;
    }catch(error){rounds.push({...round,failure:error.code??'unavailable'});throw error;}
  }]));
  return {state:{},provider,save:async result=>{
    await mkdir(join(options.out,'replies'),{recursive:true});
    await writeFile(replyFile(join(options.out,'replies'),id,text),JSON.stringify({id,prompt:text,result,rounds},null,1)+'\n');
  }};
}

// Through the CLI, or through the SDK when the provider's replies are stored or reused.
async function compile(record,file,folder,site,text,options){
  const live=record.start===false?[]:['--live','--share-page'];
  if(!options.replies&&!options['save-replies']){
    const flags=['provider','model','endpoint'].flatMap(n=>options[n]?['--'+n,options[n]]:[]);
    const run=await miniperf(['compile',file,...live,'--allow-generated',...flags,...bindings(record)],
      {folder,env:siteEnv(record,site),isolated:false,timeout:300000});
    return {compiled:run.passed,late:run.late,reason:run.reason};
  }
  const {compileJourney}=await import(pathToFileURL(join(root,'dist/journey/api.js')));
  const {provider,state,save}=await sdkProvider(options,record.id,text,site.base);
  // The settings of the command above: its page sharing, reads over HTTP and runtime checks of responses.
  try{
    await compileJourney(file,{provider,env:{SITE:site.base},secrets:record.secrets??{},trustTools:trusted(record),allowGenerated:true,
      live:!!live.length||undefined,sharePage:!!live.length||undefined,authorizeRuntimeControl:(_,action)=>action==='assert',
      signal:AbortSignal.timeout(300000),onWarning:()=>{}});
    return {compiled:true,reason:'',save};
  }catch(error){return {compiled:false,reason:state.stale??String(error.message).slice(-800),stale:!!state.stale,save};}
}

const trouble=/\((unauthorized|unavailable|rate_limited|timeout|cancelled|invalid_request|unsupported_operation)\)|requires an explicit --provider/;
async function attempt(dir,{record,text,lang},options){
  const began=Date.now(),seen={prompt:text};
  let actions=[],runtime=false,made;
  try{
    await workspace(record,[{ai:text}],async(file,folder)=>{
      const site=await startSite(dir,record,{});
      // The next instance gets the same port: a compiled "go" may hold the whole address.
      const port=Number(new URL(site.base).port);
      try{
        made=await compile(record,file,folder,site,text,options);
        Object.assign(seen,{compiled:made.compiled,reason:made.reason,compileState:site.state(),
          broken:made.late||trouble.test(made.reason)});
      }finally{await site.close();}
      if(!seen.compiled)return;
      const lock=parse(await readFile(file.replace(/yaml$/,'lock.yaml'),'utf8').catch(()=>'{}'));
      actions=Object.values(lock.scenarios??{}).flatMap(s=>s.steps??[]).flatMap(s=>s.actions??[]);
      // A sentence that became a runtime check asks the provider again on every run.
      runtime=actions.some(action=>Object.hasOwn(action,'runtime'));
      if(runtime&&options.replies){Object.assign(seen,{replayed:false,reason:'the sentence became a check that asks the AI on every run'});return;}
      const ai=runtime?['provider','model','endpoint'].flatMap(n=>options[n]?['--runtime-'+n,options[n]]:[]):undefined;
      const run=await play(dir,record,file,folder,{port,frozen:true,ai});
      Object.assign(seen,{replayed:run.passed,state:run.state,broken:run.late||(runtime&&trouble.test(run.reason)),reason:run.reason});
      if(run.passed&&record.kind==='check')
        seen.variantPassed=(await play(dir,record,file,folder,{port,frozen:true,ai,variant:record.expect.failsAt})).passed;
    });
  }catch(error){Object.assign(seen,{broken:true,reason:String(error.message)});}
  let result=judge(record,seen);
  // Nothing is known about a sentence whose stored answer no longer fits.
  if(made?.stale&&result!=='wrong')result='stale';
  // A runtime check cannot be replayed without AI, and a provider failure is no answer.
  if(!runtime&&result!=='error')await made?.save?.(result);
  return {id:record.id,area:record.area,kind:record.kind,lang,...(record.held&&{held:true}),prompt:text,result,
    reason:seen.reason??'',seconds:(Date.now()-began)/1000,...(runtime&&{runtime}),actions,...(result==='wrong'&&{state:seen.state??seen.compileState})};
}

export async function pool(items,jobs,work){
  let next=0;
  await Promise.all(Array.from({length:Math.min(jobs,items.length)},async()=>{while(next<items.length)await work(items[next++]);}));
}
/** Spreads n prompts evenly over areas and kinds. The same seed gives the same sample. */
export function sample(items,n,seed='1'){
  const rank=item=>createHash('sha256').update(seed+'\0'+item.record.id+'\0'+item.text).digest('hex');
  const groups=new Map();
  for(const item of [...items].sort((a,b)=>rank(a)<rank(b)?-1:1)){
    const key=item.record.area+' '+item.record.kind;
    groups.set(key,[...groups.get(key)??[],item]);
  }
  const out=[],queues=[...groups.values()].sort((a,b)=>rank(a[0])<rank(b[0])?-1:1);
  for(let i=0;out.length<Math.min(n,items.length);i++)for(const queue of queues)if(queue[i]&&out.length<n)out.push(queue[i]);
  return out;
}

export function table(title,rows,columns){
  const groups=new Map();
  for(const [name,column] of rows){
    const row=groups.get(name)??Object.fromEntries(columns.map(c=>[c,0]));
    row[column]++;
    groups.set(name,row);
  }
  const width=Math.max(title.length,...[...groups.keys()].map(k=>k.length));
  console.log('\n'+title.padEnd(width)+'  total'+columns.map(c=>'  '+c).join(''));
  for(const [name,row] of [...groups].sort())console.log(name.padEnd(width)+'  '+String(columns.reduce((n,c)=>n+row[c],0)).padStart(5)+
    columns.map(c=>'  '+String(row[c]).padStart(c.length)).join(''));
}
const rowKey=row=>row.id+'\0'+row.prompt;
async function written(folder){
  const file=join(folder,'results.jsonl');
  if(!existsSync(file))return new Map();
  // A stopped run may leave half a line. The last line of a prompt counts.
  const rows=(await readFile(file,'utf8')).split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
  return new Map(rows.map(row=>[rowKey(row),row]));
}

async function main(argv){
  const flag={type:'boolean'},str={type:'string'};
  const {values:v,positionals}=parseArgs({args:argv,allowPositionals:true,options:{dir:str,only:str,sample:str,seed:str,jobs:str,
    provider:str,model:str,endpoint:str,send:flag,out:str,'save-replies':flag,held:flag,replies:str,help:flag}});
  const [command,area,extra]=positionals;
  if(v.help||!['check','prove','sentences','run','summary'].includes(command)||extra){console.log(usage);return v.help?0:1;}
  if(command==='summary'){
    if(!area)throw Error('summary needs the run folder');
    const rows=[...(await written(resolve(area))).values()];
    if(!rows.length)throw Error('No results in '+area);
    for(const key of ['area','kind','lang'])table(key,rows.map(r=>[r[key],r.result]),results);
    const wrong=rows.filter(r=>r.result==='wrong');
    console.log('\nWrong results: '+wrong.length);
    for(const row of wrong)console.log('  '+row.id+' ['+row.lang+'] '+row.prompt+' -> '+JSON.stringify(row.actions));
    return 0;
  }
  const dir=resolve(v.dir??join(root,'prompts'));
  // Equal ids and prompts are a problem across areas, so check reads everything.
  let records=await load(dir,command==='check'?undefined:area);
  if(command==='check'){
    const problems=validate(records,dir).filter(p=>!area||p.startsWith(area+': '));
    if(area)records=records.filter(r=>r.area===area);
    const all=flat(records);
    console.log(records.length+' records, '+all.length+' prompts');
    for(const [title,key] of [['area',p=>p.record.area],['kind',p=>p.record.kind],['lang',p=>p.lang]])
      table(title,all.map(p=>[String(key(p)),'prompts']),['prompts']);
    for(const problem of problems)console.error(problem);
    console.log('\n'+problems.length+' problems');
    return problems.length?1:0;
  }
  if(v.only){
    records=records.filter(r=>r.id===v.only);
    if(!records.length)throw Error('No record '+v.only);
  }
  const problems=validate(records,dir);
  if(problems.length)throw Error('Fix the records first (check):\n'+problems.slice(0,20).join('\n'));
  if(command==='sentences'){
    const {parseProject}=await import(pathToFileURL(join(root,'dist/journey/project.js')));
    const rows=[],reasons=new Map();
    for(const {record,text,lang} of flat(records)){
      let reason;
      try{
        const bundle=parseProject(journey(record,[text]),join(tmpdir(),'journey.yaml'));
        reason=bundle.problems.find(p=>p.severity==='error')?.message;
      }catch(error){reason=error.message;}
      if(reason)reasons.set(reason,(reasons.get(reason)??0)+1);
      rows.push({area:record.area,lang,result:reason?'rejected':'accepted'});
    }
    for(const key of ['area','lang'])table(key,rows.map(r=>[r[key],r.result]),['accepted','rejected']);
    console.log('\n'+rows.filter(r=>r.result==='accepted').length+' of '+rows.length+' prompts are accepted as plain steps');
    for(const [reason,n] of [...reasons].sort((a,b)=>b[1]-a[1]).slice(0,10))console.log('  '+n+' x '+reason);
    return 0;
  }
  const jobs=Number(v.jobs??2);
  if(!Number.isInteger(jobs)||jobs<1||jobs>4)throw Error('--jobs is 1 to 4');
  if(command==='prove'){
    const list=records.filter(r=>r.solve);
    let failed=0;
    await pool(list,jobs,async record=>{
      let reason;
      try{reason=await prove(dir,record);}catch(error){reason=error.message;}
      if(reason)failed++;
      console.log((reason?'FAIL ':'ok   ')+record.id+(reason?': '+reason:''));
    });
    console.log(list.length-failed+' of '+list.length+' records proven, '+(records.length-list.length)+' have no solve');
    return failed?1:0;
  }
  // Held records are kept apart, so fixes can be measured on sentences nobody looked at.
  let items=flat(records.filter(r=>v.only||!!r.held===!!v.held));
  const stored=new Map(),orphans=[];
  if(v.replies){
    const folder=resolve(v.replies);
    // Every stored answer is replayed, held or not.
    const known=new Map(flat(records).map(item=>[replyFile(folder,item.record.id,item.text),item]));
    for(const name of (await readdir(folder)).filter(n=>n.endsWith('.json')).sort()){
      const file=join(folder,name),item=known.get(file);
      if(item)stored.set(item.record.id+'\0'+item.text,JSON.parse(await readFile(file,'utf8')).result);
      else if(!area&&!v.only)orphans.push(name);
    }
    items=[...known.values()].filter(item=>stored.has(item.record.id+'\0'+item.text));
    if(!items.length&&!orphans.length)throw Error('No stored replies for these records in '+folder);
  }
  if(v.sample){
    if(!(Number(v.sample)>0))throw Error('--sample is a positive number');
    items=sample(items,Number(v.sample),v.seed);
  }
  if(!v.replies&&!v.provider)throw Error('run needs --provider NAME, or --replies DIR');
  const done=v.out?await written(resolve(v.out)):new Map();
  const left=items.filter(p=>{const row=done.get(p.record.id+'\0'+p.text);return !row||row.result==='error';});
  console.log(left.length+' prompts to run, '+(items.length-left.length)+' already done. '+
    (v.replies?'Stored replies, no provider calls.':'Expected provider calls: about '+left.length+', more for sentences that change the page and for checks that ask again on every run.'));
  if(!v.replies&&!v.send){console.log('Nothing was sent. Add --send and --out DIR to run.');return 0;}
  if(!v.out&&!v.replies)throw Error('run needs --out DIR');
  const out=v.out?resolve(v.out):await mkdtemp(join(tmpdir(),'prompts-replay-')),options={...v,out,replies:v.replies&&resolve(v.replies)};
  await mkdir(out,{recursive:true});
  // End a half line left by a stopped run.
  const log=join(out,'results.jsonl');
  if(existsSync(log)&&!(await readFile(log,'utf8')).endsWith('\n'))await appendFile(log,'\n');
  let count=0;
  await pool(left,jobs,async item=>{
    const row=await attempt(dir,item,options);
    await appendFile(log,JSON.stringify(row)+'\n');
    console.log(++count+'/'+left.length+' '+row.result+' '+row.id+' '+row.prompt);
  });
  if(!v.replies)return 0;
  // A stored right answer has to stay right. One that was not right only counts when it was run.
  const rows=await written(out);
  const broken=items.flatMap(item=>{
    const key=item.record.id+'\0'+item.text,row=rows.get(key);
    return passing(stored.get(key))&&!passing(row.result)?[row.result+' '+row.id+' ['+item.text+'] '+row.reason]:[];
  }).concat(orphans.map(name=>'stale '+name+' no record has this prompt'));
  if(!v.out)await rm(out,{recursive:true,force:true});
  for(const line of broken)console.error(line.replace(/\s+/g,' '));
  console.log(broken.length+' stored answers no longer work');
  return broken.length?1:0;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{console.error(error.message);process.exitCode=1;});
