import {randomUUID} from 'node:crypto';
import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {z} from 'zod';
import {cloudSchemas} from '../schemas/mcp-cloud.js';
import {changes,cloudTarget,manifest,type CloudScope} from '../journey/cloud.js';
import {journeyBundle,restoreJourney} from '../journey/exchange.js';
import {localReportSource} from '../journey/local-report.js';
import {reportOperation} from '../services/maxoperf-reports.js';
import type {AssistantService} from './service.js';

const schemaVersion='1.0.0' as const;
type Request=z.infer<typeof cloudSchemas.cloud_preview.input>;
class ReviewError extends Error {}
class LaunchUnconfirmed extends ReviewError {
  constructor(){super('Launch already requested. Check cloud_status with the original review and key. Do not submit a new key.');}
}
function response(value:object){
  const structuredContent={schemaVersion,startsTest:false,...value};
  return {structuredContent,content:[{type:'text' as const,text:JSON.stringify(structuredContent)}]};
}

// Only the process owner chooses the destination and credential source. Never
// retain bundle contents or authentication material in an approval record.
async function prepare(service:AssistantService,scope:CloudScope,input:Request,signal:AbortSignal){
  const {action,path,at}=input;
  const reports=input.schemaVersion==='1.1.0';
  if(action==='push'&&at)throw new ReviewError('Push requires the current head.');
  if(input.expiry&&action!=='share')throw new ReviewError('Expiry applies to share only.');
  if(action==='share'||action==='unshare'||action==='claim'||action==='evidence'){
    if(!reports)throw new ReviewError('Use schemaVersion 1.1.0 for stored reports.');
    const {destination}=cloudTarget(scope,signal);
    const token=process.env[scope['token-env']]!;
    // share, unshare and claim name a report by digest; evidence names a results directory.
    const value=action==='evidence'?await service.transferPath(path,'upload-results'):path;
    const run=(apply:boolean)=>reportOperation(destination,token,{action,value,revision:at,expiry:input.expiry,apply},signal);
    const preview=await run(false);
    const revision=String(preview.revision??at??'0'.repeat(64));
    const summary={schemaVersion:input.schemaVersion,action,path,at,expiry:input.expiry,destination,base:revision,revision,
      ...(typeof preview.digest==='string'&&{digest:preview.digest}),...(typeof preview.entries==='number'&&{entries:preview.entries})};
    const review=action==='share'?'Create a public link anyone can open.':action==='unshare'?'Revoke the public link.':
      action==='claim'?'Move the anonymous upload into the project.':'Send redacted failure samples, including response snippets.';
    return {summary,review,async apply(){
      const {url,expiresAt,consoleUrl,digest}=await run(true);
      return Object.fromEntries(Object.entries({url,expiresAt,consoleUrl,digest}).filter(([,v])=>typeof v==='string'));
    }};
  }
  const cloud=cloudTarget({...scope,at},signal);
  const remote=await cloud.read();
  signal.throwIfAborted();
  const base=remote?.summary.revision??'new';
  const baseSequence=remote?.sequence;
  const target={...(reports&&{schemaVersion:input.schemaVersion}),action,path,base,baseSequence,at,destination:cloud.destination};
  if(!remote&&(action==='pull'||action==='upload-results'))throw new ReviewError('Project revision not found.');
  const file=await service.transferPath(path,action);
  if(action==='upload-results'){
    const {report,revision}=await localReportSource(file);
    if(revision&&revision!==base)throw new ReviewError('Results belong to another project revision. Preview upload-results with at set to '+revision+'.');
    return {
      summary:{...target,revision:base,digest:report.contentSha256,transactions:report.transaction.count,
        steps:report.step.count,requests:report.request.count,provenance:'external',trusted:false},
      review:'Send aggregated external results, including histograms. No raw samples or evidence files.',
      apply:async()=>{const {consoleUrl,...receipt}=await cloud.upload(report,base);return {...receipt,...(reports&&consoleUrl&&{consoleUrl})};}
    };
  }
  if(action==='push'&&remote&&baseSequence===undefined)
    throw new ReviewError('The destination did not supply a head sequence.');
  const bundle=action==='pull'?remote!:journeyBundle(file);
  const {assets,revision,bindings,localReferences}=manifest(bundle);
  const diff=changes(action==='pull'?null:remote,bundle);
  const summary={...target,revision,fileCount:assets.length,bytes:assets.reduce((n,f)=>n+f.size,0),
    environmentCount:bindings.env.length,secretCount:bindings.secret.length,
    localReferenceCount:localReferences.length,added:diff.added.length,removed:diff.removed.length,
    changed:diff.changed.length,unchanged:base===revision&&action!=='pull'};
  const review=action==='diff'?'':(action==='pull'?'Save untrusted files in a new directory. Inspect before use.':
    'Publish complete source including tools, datasets, locks and comments. Check files for secrets first.')+
    ' Files '+JSON.stringify(assets.map(a=>a.path))+' Removed '+JSON.stringify(diff.removed)+
    ' Local connections '+JSON.stringify(localReferences);
  async function apply(){
    if(action==='pull'){
      await restoreJourney(bundle,file,revision);
      return {revision};
    }
    if(action!=='push')throw new ReviewError('Diff is read-only.');
    if(summary.unchanged)return {revision,sequence:baseSequence};
    return cloud.push(bundle,base,baseSequence);
  }
  return {summary,review,apply};
}

export function registerCloud(server:McpServer,service:AssistantService,scope:CloudScope,writes:boolean,allowCancel=false,launchDigest?:string){
  scope=Object.freeze({...scope});
  const {destination}=cloudTarget(scope);
  const session=new AbortController();
  const previous=server.server.onclose;
  let pending:{id:string;input:Request;key:string;expires:number}|undefined;
  let busy=false;
  server.server.onclose=()=>{session.abort();pending=undefined;previous?.();};
  // A client that has discovered the tools validates any structuredContent against
  // the success schema, even on an error. Preserve the safe error text separately.
  function failure(error:string){
    return {isError:true,content:response({error}).content};
  }
  async function exclusive(operation:()=>Promise<object>){
    if(busy)return failure('A cloud operation is already pending.');
    busy=true;
    try{return response(await operation());}
    catch(error){
      // An interrupted launch may already have reserved workers. Do not claim startsTest:false.
      if(error instanceof LaunchUnconfirmed)
        return {isError:true,content:[{type:'text' as const,text:JSON.stringify({schemaVersion,error:error.message})}]};
      return failure(error instanceof ReviewError?error.message:
        'Transfer unconfirmed. Verify the destination, permissions and workspace files before previewing again.');
    }finally{busy=false;}
  }
  server.registerTool('cloud_preview',{
    description:'Compare with the configured project without writing. Use push or diff with a workspace YAML file, pull with a new root directory name, or upload-results with a results directory. With schemaVersion 1.1.0 it also manages stored reports: share (public link, optional expiry) and unshare take a report digest, claim takes the digest of an anonymous upload from this machine, evidence takes a results directory and sends redacted response snippets. Optional at selects a prior revision except on push. Preview replaces any previous approval.',
    inputSchema:cloudSchemas.cloud_preview.input,outputSchema:cloudSchemas.cloud_preview.output
  },async (input,extra)=>exclusive(async()=>{
    pending=undefined;
    const signal=AbortSignal.any([session.signal,extra.signal]);
    const {summary}=await prepare(service,scope,input,signal);
    signal.throwIfAborted();
    if(writes&&input.action!=='diff')
      pending={id:randomUUID(),input,key:JSON.stringify(summary),expires:Date.now()+300000};
    return {...summary,previewId:pending?.id};
  }));
  server.registerTool('cloud_status',{
    description:'Look up an existing managed run with its workspace review JSON and original launch key. Use schemaVersion 1.1.0 to include the saved capture decision when available. A missing receipt may still be pending. Never starts a test.',
    annotations:{readOnlyHint:true},
    inputSchema:cloudSchemas.cloud_status.input,outputSchema:cloudSchemas.cloud_status.output
  },async ({path,key,schemaVersion},extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal]);
    try {
      const {loadManagedReview,managedJourneys}=await import('../journey/cloud-run.js');
      const review=await loadManagedReview(await service.transferPath(path,'status'));
      signal.throwIfAborted();
      const sessionClient=managedJourneys({...destination,tokenEnv:scope['token-env']},signal);
      const {startsTest,miniPerfCaptureStatus,...receipt}=await sessionClient.status(review,key);
      return {schemaVersion,receipt,...(schemaVersion==='1.1.0' && miniPerfCaptureStatus && {miniPerfCaptureStatus})};
    } catch {
      throw new ReviewError('Receipt lookup failed. Check the original review, key and access. No launch was requested.');
    }
  }));
  server.registerTool('cloud_compile_status',{
    description:'Look up a managed compilation with the original source revision, test ID, output name, metered call limit and request key. Never generates, retries or starts a test.',
    annotations:{readOnlyHint:true},
    inputSchema:cloudSchemas.cloud_compile_status.input,outputSchema:cloudSchemas.cloud_compile_status.output
  },async ({schemaVersion,...selection},extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal]);
    try {
      const {cloudCompile}=await import('../journey/cloud-compile.js');
      const {key,...receipt}=await cloudCompile(scope,selection,'status',signal);
      return receipt;
    } catch {
      throw new ReviewError('Compilation lookup failed. Check the original selection, key and access. No generation was requested.');
    }
  }));
  server.registerTool('cloud_sources',{
    description:'List uploaded and restored source revisions for the configured name only, newest first. Returns metadata from the latest 1000 project entries. Never downloads source, generates actions or starts a test.',
    annotations:{readOnlyHint:true},
    inputSchema:cloudSchemas.cloud_sources.input,outputSchema:cloudSchemas.cloud_sources.output
  },async (_,extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal]);
    try {
      const {cloudSources}=await import('../journey/cloud-sources.js');
      const {name,...project}=scope;
      const {sources}=await cloudSources(project,signal);
      signal.throwIfAborted();
      // Project-wide discovery must not widen the MCP session's named destination.
      return {sources:sources.filter(source=>source.name===name)};
    } catch {
      throw new ReviewError('Source lookup failed. Check the configured project and access.');
    }
  }));
  server.registerTool('cloud_review',{
    description:'Inspect a saved managed test for the configured name. Returns launch metadata and binding names. Use schemaVersion 1.3.0 for regional weights or fixed MCP resource reads and 1.4.0 for decision grants and control counts without questions or refresh URLs. Omits environment values, secret and tunnel IDs, tunnel and AI origins, provider data and launch proof. Cannot authorize a launch, write files or start a test.',
    annotations:{readOnlyHint:true},
    inputSchema:cloudSchemas.cloud_review.input,outputSchema:cloudSchemas.cloud_review.output
  },async ({testId,schemaVersion},extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal]);
    try {
      const {managedJourneys}=await import('../journey/cloud-run.js');
      const client=managedJourneys({...destination,tokenEnv:scope['token-env']},signal);
      const {test}=await client.review(testId);
      signal.throwIfAborted();
      if(test.resourceSha256&&schemaVersion==='1.0.0')throw new ReviewError('Use schemaVersion 1.1.0 for resource review.');
      // Project only the summary. A full launch review contains private bindings and a proof.
      const {name,revision,users,estimatedVuHours,browsers,placement,runtime,decisionGrant,controls,syncStartRequired}=test;
      const {region,regions,count,runnerSize,maxDurationMs,syncStartSeconds}=placement;
      if(controls&&schemaVersion!=='1.4.0')throw new ReviewError('Use schemaVersion 1.4.0 for decision review.');
      if(regions&&schemaVersion!=='1.3.0'&&schemaVersion!=='1.4.0')throw new ReviewError('Use schemaVersion 1.3.0 for regional review.');
      return {
        schemaVersion,testId,name,revision,users,estimatedVuHours,browsers,
        ...(test.resourceSha256&&{resourceSha256:test.resourceSha256}),
        ...((schemaVersion==='1.2.0'||schemaVersion==='1.3.0'||schemaVersion==='1.4.0')&&test.resourceReads&&{resourceReads:test.resourceReads}),
        placement:{region,...(regions&&{regions}),count,runnerSize,maxDurationMs,...(syncStartSeconds&&{syncStartSeconds})},
        bindingNames:{
          publicEnv:Object.keys(test.publicEnv??{}),secretRefs:Object.keys(test.secretRefs??{}),
          tunnelRefs:Object.keys(test.tunnelRefs??{})
        },
        ...(decisionGrant&&controls&&{
          syncStartRequired,
          controls:{controlVersion:controls.controlVersion,target:controls.target,driver:controls.driver,
            demand:controls.demand,count:controls.nodes.length},
          decisionGrant:{originCount:decisionGrant.origins.length,modes:decisionGrant.modes,
            maxDecisions:decisionGrant.maxDecisions,shareEvidence:decisionGrant.shareEvidence}
        }),
        ...(runtime&&{runtime:{
          originCount:runtime.origins.length,modes:runtime.modes,maxDecisions:runtime.maxDecisions,shareEvidence:runtime.shareEvidence
        }})
      };
    } catch {
      throw new ReviewError('Use schemaVersion 1.3.0 for regions or fixed resources and 1.4.0 for decisions. Review lookup failed. Check the saved test, configured destination and access.');
    }
  }));
  if(launchDigest){
    // A grant belongs to one CLI preview (destination, review and original request key).
    // Spend it before transport so even a lost receipt cannot cause an automatic retry.
    let submitted=false;
    server.registerTool('cloud_run',{
      description:'Request human confirmation for one billable managed launch. Requires the startup digest from a separately reviewed cloud run preview, the original private review JSON, its request key and apply:true. After any submission check cloud_status with the same path and key.',
      annotations:{destructiveHint:true,readOnlyHint:false},
      inputSchema:cloudSchemas.cloud_run.input,outputSchema:cloudSchemas.cloud_run.output
    },async ({path,key},extra)=>exclusive(async()=>{
      if(submitted)throw new LaunchUnconfirmed();
      const signal=AbortSignal.any([session.signal,extra.signal,AbortSignal.timeout(300000)]);
      try {
        const {controlDetails,loadManagedReview,managedJourneys}=await import('../journey/cloud-run.js');
        const client=managedJourneys({...destination,tokenEnv:scope['token-env']},signal);
        const current=async()=>{
          const review=await loadManagedReview(await service.transferPath(path,'status'));
          if(client.preview(review,key).confirm!==launchDigest)
            throw new ReviewError('Launch not requested. The review or key does not match the approved CLI preview.');
          signal.throwIfAborted();
          return review;
        };
        const {test}=await current();
        const {placement,runtime=test.decisionGrant}=test;
        const reply=await server.server.elicitInput({mode:'form',
          message:[
            'Authorize billable load on the targets in the reviewed test?',
            destination.origin+' · '+destination.account+' / '+destination.project+' / '+destination.name,
            'Test '+test.testId+' · revision '+test.revision,
            test.users+' users · '+placement.count+' '+placement.runnerSize+' workers · up to '+placement.maxDurationMs/1000+'s',
            placement.regions?.map(r=>r.region+' ('+r.count+', weight '+r.weight+')').join(', ')??placement.region,
            (test.browsers.join(', ')||'HTTP')+' · '+test.estimatedVuHours+' estimated VU-hours',
            ...(runtime?['Runtime AI · '+runtime.modes.join(', ')+' · up to '+runtime.maxDecisions+' decisions · share redacted evidence']:[]),
            ...controlDetails(test),
            'Verify targets, bindings and permissions in your private CLI preview before approving.'
          ].join('\n'),
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Authorize this billable run'}},required:['confirm']}
        },{signal});
        if(reply.action!=='accept'||reply.content?.confirm!==true)throw new ReviewError('Launch declined.');
        const review=await current();
        signal.throwIfAborted();
        submitted=true;
        const receipt=await client.launch(review,{key,confirm:launchDigest,authorizeLoad:true});
        return {...receipt,reportUrl:destination.origin+'/runs/'+receipt.runId};
      }catch(error){
        if(submitted)throw new LaunchUnconfirmed();
        if(error instanceof ReviewError)throw error;
        throw new ReviewError('Launch not requested. Check the original review, key, workspace and client approval support.');
      }
    }));
  }
  if(allowCancel)server.registerTool('cloud_cancel',{
    description:'Ask for human approval to cancel a managed run. Use the original review JSON and launch key. Kill may lose in-flight results.',
    annotations:{destructiveHint:true,readOnlyHint:false},
    inputSchema:cloudSchemas.cloud_cancel.input,outputSchema:cloudSchemas.cloud_cancel.output
  },async ({path,key,mode},extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal,AbortSignal.timeout(300000)]);
    try {
      const {loadManagedReview,managedJourneys}=await import('../journey/cloud-run.js');
      const read=async()=>loadManagedReview(await service.transferPath(path,'status'));
      const client=managedJourneys({...destination,tokenEnv:scope['token-env']},signal);
      const review=await read();
      const plan=await client.previewCancel(review,key,mode);
      signal.throwIfAborted();
      const reply=await server.server.elicitInput({mode:'form',
        message:[
          'Cancel '+plan.runId+' ('+plan.status+') with mode '+mode+'?',
          destination.origin+' · '+destination.account+' / '+destination.project+' / '+destination.name,
          'Test '+review.test.testId+' · revision '+review.test.revision,
          mode==='kill'?'Force stop may lose in-flight results.':'Request a graceful shutdown.'
        ].join('\n'),
        requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Cancel this run'}},required:['confirm']}
      },{signal});
      if(reply.action!=='accept'||reply.content?.confirm!==true)throw new ReviewError('Cancellation declined.');
      signal.throwIfAborted();
      return await client.cancel(await read(),{key,mode,confirm:plan.confirm});
    } catch(error) {
      if(error instanceof ReviewError)throw error;
      throw new ReviewError('Cancellation unconfirmed. Check cloud_status with the original review and key before retrying.');
    }
  }));
  if(!writes)return;
  server.registerTool('cloud_compile',{
    description:'Preview managed AI generation offline. With apply true, request human approval for metered generation into a separate cloud snapshot. No test starts. Use cloud_compile_status with the same inputs and key after interruption.',
    annotations:{readOnlyHint:false,destructiveHint:true},
    inputSchema:cloudSchemas.cloud_compile.input,outputSchema:cloudSchemas.cloud_compile.output
  },async ({schemaVersion,apply,...selection},extra)=>exclusive(async()=>{
    const signal=AbortSignal.any([session.signal,extra.signal,AbortSignal.timeout(300000)]);
    let submitted=false;
    try {
      const {cloudCompile}=await import('../journey/cloud-compile.js');
      const {key,...plan}=await cloudCompile(scope,selection,'preview',signal);
      signal.throwIfAborted();
      if(!apply)return plan;
      const reply=await server.server.elicitInput({mode:'form',
        message:[
          'Authorize managed AI generation and save the compiled project? No test will run.',
          destination.origin+' · '+destination.account+' / '+destination.project,
          'Input '+destination.name+' · revision '+plan.sourceRevision,
          'Test '+plan.testId+' · output '+plan.output,
          'Up to '+plan.maxCalls+' metered AI calls. Compilation instructions may be sent to the provider.'
        ].join('\n'),
        requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Authorize this generation'}},required:['confirm']}
      },{signal});
      if(reply.action!=='accept'||reply.content?.confirm!==true)throw new ReviewError('Generation declined.');
      signal.throwIfAborted();
      submitted=true;
      const {key:requestKey,...receipt}=await cloudCompile(scope,selection,'apply',signal);
      return receipt;
    } catch(error) {
      if(error instanceof ReviewError)throw error;
      throw new ReviewError(submitted?
        'Generation unconfirmed. Check cloud_compile_status with the same selection and key. Do not retry generation.':
        'Generation not requested. Check the selection, destination and client approval support.');
    }
  }));
  server.registerTool('cloud_apply',{
    description:'Request client approval for the latest cloud_preview. One use within five minutes. Never starts a test.',
    inputSchema:cloudSchemas.cloud_apply.input,outputSchema:cloudSchemas.cloud_apply.output
  },async ({previewId},extra)=>exclusive(async()=>{
    const approval=pending;
    pending=undefined;
    const signal=AbortSignal.any([session.signal,extra.signal]);
    if(!approval||approval.id!==previewId)throw new ReviewError('Preview this transfer again.');
    const current=async()=>{
      const plan=await prepare(service,scope,approval.input,signal);
      signal.throwIfAborted();
      if(Date.now()>=approval.expires||JSON.stringify(plan.summary)!==approval.key)
        throw new ReviewError('Preview expired or project changed. Preview this transfer again.');
      return plan;
    };
    const {review,summary}=await current();
    if(review.length>16000)throw new ReviewError('File list exceeds approval limit. Review with the CLI.');
    const reply=await server.server.elicitInput({mode:'form',
      message:[
        'Approve '+summary.action+' for '+JSON.stringify(summary.path)+'? No test will run.',
        'MaxoPerf project '+destination.origin+' · '+destination.account+' / '+destination.project+' / '+destination.name,
        'Revision '+summary.revision,
        ...(summary.action==='push'?['Previous cloud revision '+summary.base+' · sequence '+(('baseSequence' in summary&&summary.baseSequence)||0)]:[]),
        ...('transactions' in summary?['Report '+summary.digest+' · '+summary.transactions+' transactions, '+summary.requests+' requests']:
          !('fileCount' in summary)?('digest' in summary?['Report '+summary.digest]:[]):
          [summary.fileCount+' files, '+summary.bytes+' bytes · '+summary.added+' added, '+summary.changed+' changed, '+summary.removed+' removed']),
        review
      ].join('\n'),
      requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Approve this transfer'}},required:['confirm']}
    },{signal});
    if(reply.action!=='accept'||reply.content?.confirm!==true)throw new ReviewError('Transfer declined.');
    const plan=await current();
    const receipt=await plan.apply();
    return {...plan.summary,...receipt,applied:true};
  }));
}
