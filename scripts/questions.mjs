#!/usr/bin/env node
// The question database: does the compiler choose rightly between a fixed rule and a live answer?
import {existsSync} from 'node:fs';
import {appendFile,mkdir,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {load,pool,sample,table} from './prompts.mjs';
import {category,earlierKind,evidenceOf,family,lookKinds,needs,replyOf,requestOf,stepKinds,stepOf,visible} from './question-visit.mjs';

const root=join(dirname(fileURLToPath(import.meta.url)),'..'),dist=path=>import(pathToFileURL(join(root,'dist/journey',path)));
export const types=['fact','no-rule-form','judgement','changing-text','unclear','hostile'];
const modes=['compiled','runtime','either'],results=['right','too live','not shown','wrong rule','refused','error'];
const keys=['id','type','mode','ask','guidance','labels','rule','on','held','area','step','later'];
const entryKeys=['json','text','html','messages','status','closeCode','answer','before','shown','look','at','title'];
const usage=`node scripts/questions.mjs check [AREA]
node scripts/questions.mjs prove [AREA | --only ID]
node scripts/questions.mjs run [AREA | --only ID] [--sample N] [--seed S] [--jobs N] [--held] [--blind] [--evidence [--looked]] --provider NAME [--model M] [--endpoint URL] --send --out DIR
node scripts/questions.mjs summary DIR
node scripts/questions.mjs judge FILE
Every command takes --dir DIR for another folder of questions.`;

const wordings=record=>(Array.isArray(record.ask)?record.ask:[]).map(a=>typeof a==='string'?{text:a,lang:'en'}:{lang:'en',...a});
const flat=records=>records.flatMap(record=>wordings(record).map(ask=>({record,...ask})));
const domain=record=>record.on?.[0]?.html===undefined?'http':'browser';
/** The rule of a record as the lock holds it: one test, or one test for each label. */
const shell=record=>({version:family(record)?3:1,domain:domain(record),...(family(record)&&{protocol:family(record)})});
const predicate=({rule,labels,...record})=>({...shell(record),
  cases:labels?labels.map(value=>({test:rule[value],value})):[{test:rule,value:true}]});

export {predicate};
export async function validate(records){
  const {validatePredicate,validatePredicateRequest}=await dist('predicate.js');
  const problems=[],ids=new Set(),texts=new Map();
  for(const record of records){
    const say=message=>problems.push(record.area+': '+(record.id??'(no id)')+': '+message);
    if(typeof record.id!=='string'||!record.id)say('id is missing');
    else if(ids.has(record.id))say('id is used twice');
    ids.add(record.id);
    for(const key of Object.keys(record))if(!keys.includes(key))say('unknown field '+key);
    if(!types.includes(record.type))say('unknown type '+record.type);
    if(!modes.includes(record.mode))say('unknown mode '+record.mode);
    const on=Array.isArray(record.on)?record.on:[],{labels}=record;
    if(on.length<2)say('on needs two or more responses or pages');
    for(const seen of on){
      for(const key of Object.keys(seen))if(!entryKeys.includes(key))say('unknown field '+key+' in on');
      const kinds=['json','text','html','messages'].filter(key=>seen[key]!==undefined);
      if(kinds.length!==1)say('each entry of on has one of json, text, html and messages');
      if((seen.messages!==undefined)!==!!family(record))say('messages belong to a WebSocket or gRPC step');
      if(seen.before!==undefined&&(!Array.isArray(seen.before)||seen.before.some(item=>!earlierKind(item)||item.html!==undefined)))say('before is a list of steps: one of get, post, put, patch, delete, websocket, grpc, call, page');
      if(seen.look!==undefined&&(!lookKinds.includes(seen.look)||!seen.shown||seen.shown[kinds[0]]===undefined))say('look is one of '+lookKinds.join(', ')+' and needs shown with the same kind of content');
      if(seen.shown!==undefined&&!seen.look)say('shown belongs to a look');
      if((seen.html!==undefined)!==(domain(record)==='browser'))say('on mixes responses and pages');
      if(labels?!labels.includes(seen.answer):typeof seen.answer!=='boolean')say('answer is '+JSON.stringify(seen.answer));
    }
    if(new Set(on.map(seen=>seen.answer)).size<2)say('on needs two different answers');
    if(!stepKinds.includes(stepOf(record)))say('unknown step '+record.step);
    if((stepOf(record)==='page')!==(domain(record)==='browser'))say('step page and html go together');
    if(record.later!==undefined&&(!Array.isArray(record.later)||record.later.some(item=>typeof item!=='string')))say('later is a list of texts');
    if((record.mode==='runtime')===(record.rule!==undefined))say('rule belongs to compiled and either');
    const asked=wordings(record);
    if(asked.length<4)say('ask needs four or more wordings');
    for(const {text,lang,...rest} of asked){
      if(typeof text!=='string'||!text.trim()||typeof lang!=='string'||Object.keys(rest).length){
        say('a wording is a text or {text, lang}, quote a text with a comma or a colon: '+JSON.stringify(text));continue;}
      const request={domain:domain(record),...(family(record)&&{protocol:family(record)}),question:text,guidance:record.guidance??[],...(labels&&{labels}),mode:'auto',signal:new AbortController().signal};
      try{validatePredicateRequest(request);if(record.rule)validatePredicate(predicate(record),request);}catch(error){say(String(error.message).slice(0,200));}
      // The same words may be asked of another response, not twice of the same one.
      const same=[text.trim().toLowerCase(),JSON.stringify([record.on,record.guidance,labels])].join('\0');
      if(texts.has(same))say('"'+text+'" is already in '+texts.get(same));
      texts.set(same,record.id);
    }
  }
  return problems;
}

/** Reads each response or page once and gives the answer of a rule on it. Only pages need a browser. */
export async function reader(){
  const {evaluatePage,evaluatePredicate}=await dist('predicate.js');
  let browser,page;
  const pages=new Map();
  async function content(html){
    if(!page){
      const {chromium}=await import('playwright-core');
      browser=await chromium.launch(process.env.MINIPERF_TEST_CHROME?{executablePath:process.env.MINIPERF_TEST_CHROME}:{channel:'chrome'});
      page=await browser.newPage();
      await page.route('**',route=>route.abort());
    }
    await page.setContent(html);
    return page.evaluate((await dist('runtime.js')).pageContent);
  }
  let turn=Promise.resolve();
  const seen=html=>{
    // One page, so one at a time.
    if(!pages.has(html))pages.set(html,turn=turn.then(()=>content(html)));
    return pages.get(html);
  };
  return {
    /** Does this entry hold what the rule reads: the field, or the wording of every test? */
    async shows(record,at,looked=true){
      const tests=predicate(record).cases.map(({test})=>test),one={...record,labels:undefined,on:[visible(record.on[at],looked)]};
      for(const test of tests){
        const [answer]=await this.answers({...shell(record),cases:[{test,value:true}]},one);
        // false says that true is the other value. A state that is not there now could be written in any way.
        if(record.labels&&test.kind==='json'||typeof test.equals==='boolean'?typeof answer!=='boolean':answer!==true)return false;
      }
      return true;
    },
    async sample({html,json,text,status=200}){
      if(html===undefined)return {status,body:text??JSON.stringify(json)};
      const {text:body,elements}=await seen(html);
      return {body,elements};
    },
    async answers(rule,record){
      const out=[];
      for(const entry of record.on){
        const {html,json,text,status=200}=entry,read=html===undefined?undefined:await seen(html);
        try{out.push(read?evaluatePage(rule,read,'q',record.labels):family(record)?
          evaluatePredicate(rule,{domain:'http',observationId:'q',fresh:true,complete:true,redacted:false,reply:await replyOf(record,entry)},'q'):
          evaluatePredicate(rule,{domain:'http',observationId:'q',fresh:true,complete:true,redacted:false,status,body:text??JSON.stringify(json)},'q'));}
        catch(error){out.push('stops: '+error.message);}
      }
      return out;
    },
    close:()=>browser?.close()
  };
}
const differs=(record,answers)=>record.on.flatMap((seen,i)=>seen.answer===answers[i]?[]:['on['+i+'] is '+JSON.stringify(seen.answer)+', the rule says '+JSON.stringify(answers[i])]);

/** reply: {kind:'needs-runtime'} or {kind:'compiled',predicate}. */
export async function judge(record,reply,read,at,looked=true){
  if(reply.kind==='needs-runtime'){
    if(record.mode!=='compiled')return {result:'right',reason:''};
    // A failed form does not say what its success message will be. Nobody can write the rule from that page.
    return at===undefined||await read.shows(record,at,looked)?{result:'too live',reason:''}:{result:'not shown',reason:'on['+at+'] does not hold the wording of the rule'};
  }
  const wrong=differs(record,await read.answers(reply.predicate,record));
  // A rule can fit the few pages of a record and still not be what was asked.
  if(record.mode==='runtime')return {result:'wrong rule',reason:wrong.join('; ')||'fits these pages, but no rule can answer it'};
  return {result:wrong.length?'wrong rule':'right',reason:wrong.join('; ')};
}

const lines=async file=>existsSync(file)?(await readFile(file,'utf8')).split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}}):[];
const rowKey=row=>row.id+'\0'+row.ask;

async function main(argv){
  const flag={type:'boolean'},str={type:'string'};
  const {values:v,positionals}=parseArgs({args:argv,allowPositionals:true,options:{dir:str,only:str,sample:str,seed:str,jobs:str,
    provider:str,model:str,endpoint:str,send:flag,out:str,held:flag,blind:flag,evidence:flag,looked:flag,help:flag}});
  const [command,area,extra]=positionals;
  if(v.help||!['check','prove','run','summary','judge'].includes(command)||extra){console.log(usage);return v.help?0:1;}
  if(command==='summary'){
    if(!area)throw Error('summary needs the run folder');
    const rows=[...new Map((await lines(join(resolve(area),'results.jsonl'))).map(row=>[rowKey(row),row])).values()];
    if(!rows.length)throw Error('No results in '+area);
    for(const key of ['type','domain','category','lang'])table(key,rows.map(r=>[r[key],r.result]),results);
    const facts=rows.filter(r=>r.mode==='compiled'),share=(list,result)=>(100*list.filter(r=>r.result===result).length/(list.length||1)).toFixed(1)+'%';
    console.log('\nright '+share(rows,'right')+', wrong rule '+share(rows,'wrong rule')+', too live '+share(facts,'too live')+' and not shown '+share(facts,'not shown')+' of the facts');
    for(const row of rows.filter(r=>r.result==='wrong rule'))console.log('  '+row.id+' ['+row.lang+'] '+row.ask+' -> '+JSON.stringify(row.reply.predicate?.cases)+' '+row.reason);
    return 0;
  }
  const dir=resolve(v.dir??join(root,'prompts/questions'));
  const all=await load(dir),problems=await validate(all);
  const chosen=all.filter(r=>v.only?r.id===v.only:!area||command==='judge'||r.area===area);
  if(!chosen.length)throw Error('No question '+(v.only??area));
  if(command==='check'){
    const items=flat(chosen);
    console.log(chosen.length+' questions, '+items.length+' wordings, '+chosen.filter(r=>r.held).length+' held');
    for(const [title,key] of [['category',i=>category(i.record)],['held category',i=>i.record.held?category(i.record):'(open)'],['needs',i=>needs(i.record).join(' + ')||'one reply'],['step',i=>stepOf(i.record)],['type',i=>i.record.type],['mode',i=>i.record.mode],['domain',i=>domain(i.record)],['lang',i=>i.lang]])
      table(title,items.map(i=>[String(key(i)),'wordings']),['wordings']);
    for(const problem of problems)console.error(problem);
    console.log('\n'+problems.length+' problems');
    return problems.length?1:0;
  }
  if(problems.length)throw Error('Fix the questions first (check):\n'+problems.slice(0,20).join('\n'));
  const read=await reader();
  try{
    if(command==='prove'){
      const list=chosen.filter(r=>r.rule);
      let failed=0;
      for(const record of list){
        const wrong=differs(record,await read.answers(predicate(record),record));
        if(wrong.length){failed++;console.log('FAIL '+record.id+': '+wrong.join('; '));}
      }
      // The tape of every visit: valid, the same every time, the rule fits the step before the question and the AI may choose it. Whether the compiler keeps a rule depends on the wording, and `run` measures that.
      const {validEvidence,evidenceDigest}=await dist('question-evidence.js'),{choosable,validatePredicate}=await dist('predicate.js');
      let visits=0,evidenceFailed=0;
      for(const record of chosen){
        const [{text}]=wordings(record);
        for(const [at,seen] of record.on.entries()){
          const problems=[];
          for(const looked of seen.look?[true,false]:[true]){
            const evidence=await evidenceOf(record,at,text,read,looked),request=requestOf(record,text,evidence);
            if(!validEvidence(evidence)||evidenceDigest(evidence)!==evidenceDigest(await evidenceOf(record,at,text,read,looked)))problems.push('the tape is not valid or not the same twice');
            if(looked&&record.rule){
              try{
                const rule=validatePredicate(predicate(record),request);
                if(!choosable(rule,request))problems.push('the rule is not one the AI may choose here');
              }catch(error){problems.push(String(error.message).slice(0,160));}
            }
            visits++;
          }
          if(problems.length){evidenceFailed++;console.log('FAIL '+record.id+' on['+at+']: '+problems.join('; '));}
        }
      }
      console.log(list.length-failed+' of '+list.length+' rules proven, '+(chosen.length-list.length)+' questions are always live');
      console.log(visits+' visits as tapes, '+evidenceFailed+' of '+chosen.reduce((sum,r)=>sum+r.on.length,0)+' entries failed');
      return failed||evidenceFailed?1:0;
    }
    if(command==='judge'){
      // Stored replies: the present evaluator has to come to the stored result.
      if(!area)throw Error('judge needs a results file');
      const known=new Map(flat(all).map(i=>[i.record.id+'\0'+i.text,i.record])),rows=await lines(resolve(area));
      let changed=rows.length?0:1;
      for(const row of rows){
        const record=known.get(rowKey(row)),now=!record?'no such question':row.reply?(await judge(record,row.reply,read,row.sample)).result:row.result;
        if(now!==row.result){changed++;console.error(row.id+' ['+row.ask+'] was '+row.result+', is '+now);}
      }
      console.log(rows.length+' stored replies, '+changed+' changed');
      return changed?1:0;
    }
    let items=flat(chosen.filter(r=>v.only||!!r.held===!!v.held)).map(i=>({...i,record:{...i.record,kind:i.record.type}}));
    if(v.sample){
      if(!(Number(v.sample)>0))throw Error('--sample is a positive number');
      items=sample(items,Number(v.sample),v.seed);
    }
    if(!v.provider)throw Error('run needs --provider NAME');
    const out=v.out&&resolve(v.out),file=out&&join(out,'results.jsonl');
    const done=new Map((file?await lines(file):[]).map(row=>[rowKey(row),row]));
    const left=items.filter(i=>(done.get(i.record.id+'\0'+i.text)?.result??'error')==='error');
    console.log(left.length+' provider calls, '+(items.length-left.length)+' already done.');
    if(!v.send){console.log('Nothing was sent. Add --send and --out DIR to run.');return 0;}
    if(!out)throw Error('run needs --out DIR');
    const jobs=Number(v.jobs??2);
    if(!Number.isInteger(jobs)||jobs<1||jobs>4)throw Error('--jobs is 1 to 4');
    await mkdir(out,{recursive:true});
    const {createProvider}=await dist('provider.js'),{markedSample}=await dist('question-evidence.js'),{ruleHolds}=await dist('predicate.js'),{httpSample}=await dist('api-runtime.js');
    let count=0;
    await pool(left,jobs,async({record,text,lang})=>{
      const signal=AbortSignal.timeout(240000),row={id:record.id,type:record.type,mode:record.mode,domain:domain(record),category:category(record),lang,...(record.held&&{held:true}),ask:text};
      try{
        const provider=createProvider({provider:v.provider,model:v.model,endpoint:v.endpoint,signal});
        // The compiler sees one visit. Which one follows from the wording, so yes and no both come up.
        const at=v.blind?undefined:[...text].reduce((sum,c)=>sum+c.codePointAt(0),0)%record.on.length;
        if(at!==undefined)row.sample=at;
        // Masked as in a compilation. What cannot be masked is not sent. The database holds demo values only, so a tape is not masked again.
        const seen=at===undefined?undefined:await read.sample(visible(record.on[at],!!v.looked||!v.evidence));
        const tape=at!==undefined&&v.evidence?await evidenceOf(record,at,text,read,!!v.looked):undefined;
        const shown=tape?markedSample(tape):seen&&domain(record)==='http'&&!family(record)?httpSample(seen,[])?.shown:seen;
        if(tape)Object.assign(row,{evidence:true,...(v.looked&&{looked:true})});
        const request={domain:row.domain,...(family(record)&&{protocol:family(record)}),question:text,guidance:record.guidance??[],...(record.labels&&{labels:record.labels}),mode:'auto',signal,
          ...(shown&&{sample:shown}),...(tape&&{evidence:tape})};
        row.reply=await provider.compilePredicate(request);
        if(row.reply.kind==='compiled'&&!ruleHolds(row.reply.predicate,request,row.reply.now,tape?shown:shown&&seen))
          row.reply={kind:'needs-runtime',type:'unclear',dropped:row.reply.predicate.cases.map(c=>c.test)};
        Object.assign(row,await judge(record,row.reply,read,row.sample,!!v.looked||!tape));
      }catch(error){Object.assign(row,{result:['refused','invalid_response'].includes(error.code)?'refused':'error',reason:String(error.message).slice(0,300)});}
      await appendFile(file,JSON.stringify(row)+'\n');
      console.log(++count+'/'+left.length+' '+row.result+' '+row.id+' '+text);
    });
    return 0;
  }finally{await read.close();}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{console.error(error.message);process.exitCode=1;});
