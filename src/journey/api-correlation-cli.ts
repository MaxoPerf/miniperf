import {expandNativeApi} from './api-native-flows.js';
import {constants} from 'node:fs';
import {open,writeFile,mkdir} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {discoverApiCorrelation,parseCorrelationJson} from './api-correlation.js';
import {approveApiCorrelation} from './api-correlation-lock.js';
import {detectCorrelationDrift} from './api-correlation-drift.js';
import type {createProvider} from './provider.js';

export async function readApiFile(path:string,maxBytes:number):Promise<string>{
  if(!Number.isSafeInteger(maxBytes)||maxBytes<0)throw Error('Invalid API input size limit');
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await fd.stat();
    if(!stat.isFile()||stat.size>maxBytes)throw Error('Expected a bounded regular API file');
    const buf=Buffer.alloc(stat.size+1);
    let offset=0;
    while(offset<buf.length){
      const {bytesRead}=await fd.read(buf,offset,buf.length-offset,null);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    const after=await fd.stat();
    if(offset!==stat.size||after.size!==stat.size||after.ctimeMs!==stat.ctimeMs)throw Error('API input changed while reading');
    return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,offset));
  }finally{await fd.close();}
}

const drifted0=(report:string)=>JSON.parse(report).drifted.length?1:0;

export async function correlationCommand(options:{
  file:string; recordings:string; reviewFile?:string; json?:boolean; signal:AbortSignal; repair?:boolean;
  provider?:Pick<ReturnType<typeof createProvider>,'selectCorrelation'>;
  approval?:{digest:string;ids:string[];output:string;acceptAmbiguous?:boolean};
}){
  const source=await readApiFile(options.file,512*1024);
  const {yaml}=expandNativeApi(source,dirname(options.file));
  const raw=await readApiFile(options.recordings,8*1024*1024);
  let recordings:unknown;
  try{recordings=parseCorrelationJson(raw);}catch{throw Error('Invalid correlation JSON. Supply an array of recordings without duplicate keys.');}
  const {approval,signal}=options;
  if(options.repair){
    // One fresh run of the approved project. Report only: a project is never rewritten here.
    const report=JSON.stringify(detectCorrelationDrift(yaml,recordings));
    if(options.reviewFile)await writeFile(options.reviewFile,report+'\n',{mode:0o600,flag:'wx',signal});
    if(options.json)console.log(report);
    else{
      const {drifted}=JSON.parse(report);
      console.log(drifted.length+' drifted binding'+(drifted.length===1?'':'s')+' · nothing was changed');
      for(const d of drifted)console.log(d.step+' '+d.variable+' '+d.selector+' · '+d.reason+(d.repair?'\n'+d.repair.diff:''));
    }
    return drifted0(report);
  }
  signal.throwIfAborted();
  if(approval){
    let {digest,ids}=approval;
    if(digest.endsWith('.json')){
      const plan=discoverApiCorrelation(yaml,recordings);
      let saved:unknown;
      try{saved=parseCorrelationJson(await readApiFile(digest,512*1024));}
      catch{throw Error('Cannot read correlation review JSON. Supply a saved review without duplicate keys.');}
      if(!saved||typeof saved!=='object'||!('version' in saved)||saved.version!==1||
          !('digest' in saved)||saved.digest!==plan.digest||
          !('candidates' in saved)||!isDeepStrictEqual(saved.candidates,plan.candidates))
        throw Error('Stale or changed correlation review. Compare the recordings again.');
      // Resolve positions only against the exact ordered candidate list shown to the user.
      ids=ids.map(value=>{
        if(!/^[1-9]\d*$/.test(value))return value;
        const row=plan.candidates[Number(value)-1];
        if(!row)throw Error('Unknown correlation number');
        return row.id;
      });
      digest=plan.digest;
    }
    // The approved copy replaces the source, so expansion would silently drop comments, flows, directives and dataset files.
    if(yaml!==source)throw Error('Approval writes a reviewed copy of the source. Inline flows, directives and dataset files first.');
    const lock=approveApiCorrelation(yaml,recordings,digest,ids,{acceptAmbiguous:approval.acceptAmbiguous});
    const {yaml:project,...review}=lock;
    const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
    const manifest={...review,sourceSha256:sha(source),recordingsSha256:sha(raw),projectSha256:sha(project)};
    await mkdir(approval.output,{mode:0o700});
    const write=(name:string,text:string)=>writeFile(join(approval.output,name),text,{mode:0o600,flag:'wx',signal});
    await write('api.yaml',project);
    await write('correlation.lock.json',JSON.stringify(manifest,null,2)+'\n');
    console.log(options.json?JSON.stringify(manifest):'Wrote api.yaml and correlation.lock.json · '+review.ids.length+' approved correlations');
    return 0;
  }
  const plan=discoverApiCorrelation(yaml,recordings);
  const recommended=options.provider?
    await options.provider.selectCorrelation(plan.candidates,signal):
    plan.candidates.filter(c=>!c.ambiguous).map(c=>c.id);
  const method=options.provider?'ai':'rules';
  const report=JSON.stringify({...plan,method,recommended});
  if(options.reviewFile)await writeFile(options.reviewFile,report+'\n',{mode:0o600,flag:'wx',signal});
  if(options.json)console.log(report);
  else {
    console.log(plan.candidates.length+' candidate'+(plan.candidates.length===1?'':'s')+' · '+recommended.length+' recommended by '+method+
      (options.reviewFile?' · saved review':' · digest '+plan.digest));
    for(const [i,c] of plan.candidates.entries())console.log((options.reviewFile?(i+1)+'.':c.id)+' '+c.producer+' '+c.path+' → '+c.consumer+' query.'+c.parameter+
      (c.ambiguous?' · ambiguous, also matches '+c.alternatives.join('; '):'')+(recommended.includes(c.id)?' · recommended':''));
  }
  return 0;
}
