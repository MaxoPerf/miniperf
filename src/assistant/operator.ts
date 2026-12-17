import {randomUUID} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {operatorSchemas, type OperatorActor, type OperatorBinding} from '../schemas/mcp-operator.js';
import {readControlTargets,sendControlCommand} from '../controls/ipc-client.js';
import type {ControlCommand} from '../control.js';
import {LocalRunSessions,reviewedSchedule,type LocalRunHandle,type LocalRunPlan} from './local-run.js';

const schemaVersion='1.0.0' as const;
const maxChanges=16;
async function respond(operation:()=>Promise<Record<string,unknown>>) {
  try {
    const result=await operation();
    return {content:[{type:'text' as const,text:JSON.stringify(result)}],structuredContent:result};
  } catch(error) {
    return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:error instanceof Error?error.message:'Operation failed'})}]};
  }
}
async function actorFor(run:LocalRunHandle,signal:AbortSignal):Promise<OperatorActor|null> {
  if(run.state==='exited')return null;
  let targets;
  if(run.journey){
    const {registry,completed,failed}=run.journey;
    await registry.refreshRevisions();
    await registry.refreshSnapshots();
    targets=registry.targets().map(({observed,...target})=>({...target,observed:{
      target:Number(observed?.target),busy:Number(observed?.active),assigned:Number(observed?.admitted),
      completed,failed,draining:Number(observed?.draining)}}));
  } else try {targets=await readControlTargets(run,signal);}
  catch(error) {
    if(['ENOENT','ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code??''))return null;
    throw new Error('Run control observations are unavailable');
  }
  if(!targets.length)return null;
  const [actor]=targets;
  if(targets.length!==1||!actor||actor.runId!==run.runId||actor.runnerId!==run.runnerId||actor.sessionId!==run.sessionId)throw new Error('Unexpected control actor scope');
  if(actor.revision===undefined)return null;
  return {actorId:actor.actorId,registrationId:actor.registrationId,scenarioId:actor.scenarioId,revision:actor.revision,...actor.observed,
    actions:actor.capabilities.flatMap(({kind})=>kind==='concurrency'||kind==='stop'?[kind]:[])};
}

export async function registerLocalOperator(server:McpServer,workspace:string,origin:string) {
  const root=await realpath(workspace);
  const sessions=await LocalRunSessions.create(root,origin);
  const reviews=new Map<string,{plan:LocalRunPlan;expires:number}>();
  const started=new Map<string,LocalRunHandle>();
  const changes=new WeakMap<LocalRunHandle,number>();
  let closed=false;
  async function approve(plan:LocalRunPlan,action:Record<string,unknown>,signal:AbortSignal) {
    signal.throwIfAborted();
    if(closed)throw new Error('Operator session is closed');
    const scope={workspace:root,project:plan.path,planDigest:plan.planDigest,origin:plan.origin,targets:plan.targets,limits:plan.limits,...reviewedSchedule.get(plan),maxChanges,action};
    const answer=await server.server.elicitInput({mode:'form',
      message:'Approve this single local test action? '+JSON.stringify(scope),
      requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Approve this exact action'}},required:['confirm']}},
      {signal,timeout:60000});
    signal.throwIfAborted();
    if(closed||answer.action!=='accept'||answer.content?.confirm!==true)throw new Error('Action was not approved');
  }
  function owned(runId:string,planDigest:string) {
    const run=sessions.get(runId);
    if(closed||run.plan.planDigest!==planDigest)throw new Error('Run is outside the approved session or plan');
    return run;
  }
  function snapshot(run:LocalRunHandle,actor:OperatorActor|null,observationError?:string) {
    return {schemaVersion,runId:run.runId,planDigest:run.plan.planDigest,state:run.state,
      exitCode:run.exitCode,signal:run.signal,actor,...(observationError&&{observationError}),remainingChanges:maxChanges-(changes.get(run)??0)};
  }
  async function control(input:OperatorBinding,target:number|undefined,signal:AbortSignal) {
    const run=owned(input.runId,input.planDigest),plan=run.plan;
    const kind:'stop'|'concurrency'=target===undefined?'stop':'concurrency';
    if(target!==undefined&&target>plan.limits.maxVus)throw new Error('Target exceeds the approved worker limit');
    async function check() {
      const current=await actorFor(run,signal);
      if(!current||current.actorId!==input.actorId||current.registrationId!==input.registrationId||
        current.revision!==input.expectedRevision||!current.actions.includes(kind))throw new Error('Control actor, capability or revision is no longer current');
      if(target!==undefined&&target>current.target&&current.draining>0)throw new Error('Wait for draining workers before increasing concurrency');
      if(target!==undefined&&(changes.get(run)??0)>=maxChanges)throw new Error('Concurrency change limit reached');
      return current;
    }
    const before=await check();
    const scope={runId:run.runId,actorId:before.actorId,registrationId:before.registrationId,scenarioId:before.scenarioId,
      previousRevision:before.revision,revision:before.revision+1,kind,...(target===undefined?{mode:'graceful'}:{current:before.target,target})};
    await approve(plan,scope,signal);
    const current=await check();
    if(current.target!==before.target)throw new Error('Observed worker target changed during approval');
    if(target!==undefined)changes.set(run,(changes.get(run)??0)+1);
    const command:ControlCommand={kind,runId:run.runId,sessionId:run.sessionId,
      selector:{runnerId:run.runnerId,scenarioId:current.scenarioId},correlationId:randomUUID(),previousRevision:current.revision,revision:current.revision+1,
      deadlineMs:9000,...(target===undefined?{mode:'graceful' as const}:{target,unit:'virtual-users' as const})};
    const receipt=run.journey?await run.journey.registry.command(current.actorId,command,signal)
      :await sendControlCommand(run,current.actorId,current.registrationId,command,signal);
    return {schemaVersion,runId:run.runId,planDigest:plan.planDigest,receipt:{actorId:current.actorId,registrationId:current.registrationId,
      correlationId:receipt.correlationId,revision:receipt.revision,kind,status:receipt.status,
      // A journey's virtual-user pool is MiniPerf's own cohort scheduler. The published receipt names it so.
      mechanism:'cohort' as const}};
  }

  const s=operatorSchemas;
  server.registerTool('run_review',{description:'Review a bounded loopback plan without starting traffic: a k6 GET request list, or a journey of reviewed GET and Chrome steps.',inputSchema:s.run_review.input,outputSchema:s.run_review.output},({path})=>respond(async()=>{
    const plan=await sessions.review(path);
    for(const [id,item] of reviews)if(item.expires<=Date.now())reviews.delete(id);
    if(reviews.size>=32)reviews.delete(reviews.keys().next().value!);
    const reviewId=randomUUID();reviews.set(reviewId,{plan,expires:Date.now()+300000});
    return {schemaVersion,reviewId,plan,maxChanges};
  }));
  server.registerTool('run_start',{description:'Start one reviewed local plan after interactive approval.',inputSchema:s.run_start.input,outputSchema:s.run_start.output},({reviewId,planDigest},extra)=>respond(async()=>{
    const prior=started.get(reviewId);
    if(prior?.plan.planDigest===planDigest)return snapshot(prior,null);
    const review=reviews.get(reviewId);reviews.delete(reviewId);
    if(!review||planDigest!==review.plan.planDigest||Date.now()>=review.expires)throw new Error('Review is expired or does not match this session');
    await approve(review.plan,{kind:'start',reviewId},extra.signal);
    if(Date.now()>=review.expires)throw new Error('Review expired during approval');
    const run=await sessions.start(review.plan.path,planDigest);
    if(started.size>=32)started.delete(started.keys().next().value!);
    started.set(reviewId,run);
    return snapshot(run,null);
  }));
  server.registerTool('run_status',{description:'Poll the owned local run and its native worker progress.',inputSchema:s.run_status.input,outputSchema:s.run_status.output},({runId,planDigest},extra)=>respond(async()=>{
    const run=owned(runId,planDigest);
    try {return snapshot(run,await actorFor(run,extra.signal));}
    catch {
      extra.signal.throwIfAborted();
      return snapshot(run,null,'Current native actor observation unavailable');
    }
  }));
  server.registerTool('run_control',{description:'Request one revision changing the local worker limit after approval.',inputSchema:s.run_control.input,outputSchema:s.run_control.output},(input,extra)=>respond(()=>control(input,input.target,extra.signal)));
  server.registerTool('run_cancel',{description:'Request graceful stop and drain for a native cohort after approval.',inputSchema:s.run_cancel.input,outputSchema:s.run_cancel.output},(input,extra)=>respond(()=>control(input,undefined,extra.signal)));
  return async()=>{closed=true;reviews.clear();started.clear();await sessions.close();};
}
