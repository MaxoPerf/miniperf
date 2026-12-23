// A stand-in AI compile provider for tests. It answers with what the old sentence reader gives and refuses the rest.
// `reader` is for the SDK: compileJourney(file,{signal,provider:reader}). `readerEnv(t)` is for command line tests.
import {createServer} from 'node:http';
import {once} from 'node:events';
import {accessSync,constants,mkdirSync,mkdtempSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {MessageChannel,Worker,isMainThread,receiveMessageOnPort,workerData} from 'node:worker_threads';
import {deterministic} from '../dist/journey/compile.js';
import {localHttpAssertion} from '../dist/journey/predicate.js';
import {apiIntentRequest} from '../dist/journey/api-request-intent.js';

function refuse(what){
  const error=Error('The test reader does not know '+JSON.stringify(what)+'. Script the reply in the test.');
  console.error(error.message);
  throw error;
}
/** The steps for one compile prompt. Its last line is the authored sentence; earlier lines are context and guidance. */
function steps(prompt){
  const lines=prompt.split('\n');
  const required=lines.find(line=>line.startsWith('Return exactly this action sequence in order: '))?.split(': ')[1];
  const line=lines.at(-1);
  if(required==='request')return [{request:apiIntentRequest(line)}];
  if(required?.includes(','))refuse(prompt);
  if(required==='storeText'||required==='storeValue'){
    const css=/^(?:read|extract) (?:the )?(?:(?:input )?(?:text|value) (?:from|of|in) )?(?:css )?([#.][\w-]+)$/i.exec(line)?.[1];
    return css?[{[required]:{css}}]:refuse(line);
  }
  // ai.value stays local: the compiler puts it where the marker is.
  const typed=required==='type'&&/^(?:type into|fill) (?:css )?([#.][\w-]+)$/i.exec(line)?.[1];
  if(typed)return [{type:{css:typed,value:'__MINIPERF_LOCAL_INPUT__'}}];
  return deterministic(line)??refuse(line);
}
/** HTTP requests under reviewed destinations. */
function requests(prompt){
  try{return [{request:{...apiIntentRequest(prompt.split('\n').at(-1)),followRedirects:false}}];}
  catch{return refuse(prompt);}
}
// A page pass asks for one round at a time and needs the end marker.
const paged=(list,page)=>page?.done===undefined?list:[...list,{done:true}];
function predicate({domain,question,guidance,labels}){
  const signal=new AbortController().signal;
  return localHttpAssertion({domain,question,guidance,labels,mode:'compiled',signal})??refuse({question,guidance});
}

export const reader={
  calls:[],
  async compile(instruction,access,page,sequence,api,requiredLookups){
    this.calls.push({instruction,sequence,api,page});
    if(access||requiredLookups)refuse('a prompt with AI tools: '+instruction);
    return api?requests(instruction):paged(steps(instruction),page);
  },
  async compilePredicate(request){
    this.calls.push({question:request.question,guidance:request.guidance});
    return {kind:'compiled',predicate:predicate(request)};
  },
};
// Methods are passed around unbound.
reader.compile=reader.compile.bind(reader);
reader.compilePredicate=reader.compilePredicate.bind(reader);

/** The same answers in the reply form of a real provider. An open page asks for the end of the line; so does a system prompt that names "left". */
function reply(data,system){
  if(data.view)return {steps:[...steps(data.instruction),{done:true,left:[]}]};
  if(system.includes('"left"'))return {...reply(data,''),left:[]};
  if(typeof data.question==='string')return {predicate:predicate(data)};
  if(typeof data.instruction!=='string')refuse(data);
  return {steps:data.allow?requests(data.instruction):paged(steps(data.instruction),data.page)};
}

// The model server runs in a worker, so a test may block on execFileSync or spawnSync.
if(!isMainThread&&workerData?.reader){
  const {port}=workerData;
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    try{
      const [system,user]=JSON.parse(body).messages;
      const content=user.content;
      const data=JSON.parse(typeof content==='string'?content:content[0].text);
      // Posted before the reply, so the call is readable as soon as the command ends.
      port.postMessage(data);
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply(data,system.content))},finish_reason:'stop'}]}));
    }catch(error){res.writeHead(400).end(error.message);}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  port.postMessage('http://127.0.0.1:'+server.address().port+'/v1');
}

const agents=new Set(['codex','claude','cursor','cursor-agent','agy']);
/** PATH without agent commands. A folder that has one is replaced by links to everything else in it. */
function privatePath(root){
  return (process.env.PATH??'').split(delimiter).filter(Boolean).map((folder,index)=>{
    let names;
    try{names=readdirSync(folder);}catch{return folder;}
    if(!names.some(name=>agents.has(name)))return folder;
    const shadow=join(root,'bin'+index);
    mkdirSync(shadow);
    for(const name of names){
      if(agents.has(name))continue;
      try{accessSync(join(folder,name),constants.X_OK);symlinkSync(join(folder,name),join(shadow,name));}catch{}
    }
    return shadow;
  }).join(delimiter);
}

/**
 * For command line tests: {env, endpoint, calls()}. Pass env to every CLI process. It holds a saved compile default
 * that points at the reader, an empty HOME and XDG_CONFIG_HOME, no API keys and no agent commands.
 */
export async function readerEnv(t){
  const root=mkdtempSync(join(tmpdir(),'reader-'));
  const {port1,port2}=new MessageChannel();
  const worker=new Worker(new URL(import.meta.url),{workerData:{reader:true,port:port2},transferList:[port2]});
  t.after(async()=>{await worker.terminate();rmSync(root,{recursive:true,force:true});});
  const [endpoint]=await once(port1,'message');
  port1.removeAllListeners('message');
  port1.unref();
  const home=join(root,'home'),config=join(home,'config');
  mkdirSync(join(config,'miniperf'),{recursive:true});
  writeFileSync(join(config,'miniperf','config.json'),JSON.stringify({compile:{provider:'local',model:'reader',endpoint}}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/_API_KEY$|^(CODEX|CLAUDE|CURSOR|ANTHROPIC|OPENAI)/.test(name)));
  Object.assign(env,{PATH:privatePath(root),HOME:home,XDG_CONFIG_HOME:config});
  const calls=[];
  return {env,endpoint,calls(){
    for(let next;(next=receiveMessageOnPort(port1));)calls.push(next.message);
    return calls;
  }};
}
