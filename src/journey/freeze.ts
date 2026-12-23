import {rewriteChildren} from './edits.js';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {stringify} from 'yaml';
import {compileJourney,inspectFrozenPlan} from './api.js';
import {compileSteps,compileReviewedSnapshot,lockPath,reviewedActions} from './compile.js';
import {compilationInputs} from './dependencies.js';
import {journeyBundle,restoreJourney} from './exchange.js';
import {referencedToolNamespaces} from './tool-pins.js';
import {fields,readProject} from './project.js';
import {freezeScopedCalls} from './frozen-flows.js';
import {childSlots,controlNode,preparedControl,preparedHttpAssertion} from './control.js';

type Row=Record<string,unknown>;

// Inherited instructions have already been joined in execution order by
// resolveFlows. Flatten each invocation separately because two calls can
// have different bindings, provider decisions and selected elements.
function pinSteps(steps:unknown[],pins:Map<object,Row[]>,compilerGrants:Map<Row,string[]>){
  let scheduledCalls=0;
  const visit=(list:unknown[])=>{
    for(let index=0;index<list.length;index++){
      const step=list[index];
      if(!step||typeof step!=='object')continue;
      const row=step as Row;
      const control=controlNode(row,'snapshot');
      if(control){
        delete row.modeSource;
        const question=fields(row[control.kind],control.kind);
        delete question.modeSource;
        if(control.mode==='compile-on-run' && preparedControl(row)?.mode==='compiled' ||
           control.mode==='auto' && preparedControl(row)?.mode==='runtime'){
          question.mode=preparedControl(row)!.mode;
          if(row.mode===control.mode)delete row.mode;
        }
      }
      for(const slot of childSlots(row))visit(slot.steps);
      if(row.ai===undefined)continue;
      const ai=typeof row.ai==='string'?{instruction:row.ai}:fields(row.ai,'ai');
      delete row.instructions;
      delete row.directives;
      delete ai.instructions;
      const compiled=pins.get(row);
      if(!compiled)continue;
      // HTTP requests have no AI pin form. The reviewed request steps replace the instruction.
      if('request' in compiled[0]){
        list.splice(index,1,...compiled);
        index+=compiled.length-1;
        continue;
      }
      // Neither has an AI pin form yet. Say so instead of writing a copy that differs.
      if(compiled.some(item=>'select' in item||'hover' in item))
        throw Error('project freeze cannot pin a compiled select or hover yet. Keep the project and its lock.');
      delete ai.formInputs;
      delete ai.data;
      if('httpAssert' in compiled[0]){
        // Rules remain in the lock. Only verified replay can seed the snapshot.
        delete row.mode;
        row.ai={...ai,mode:'compiled',action:'assert'};
        continue;
      }
      if(compiled.length===1&&'runtime' in compiled[0]){
        row.ai={...ai,mode:'runtime',action:'assert'};
        continue;
      }
      if(compiled.length===1&&'call' in compiled[0]){
        // Keep the exact grant and rebuild the native lock. A plain call
        // would lose the scheduled argument check during frozen replay.
        row.ai={...ai,mode:'auto'};
        scheduledCalls++;
        continue;
      }
      const first=compiled[0];
      const action=compiled.every(item=>'assertText' in item)?'assert':
        compiled.length===1&&'type' in first?'type':
        compiled.length===1&&('storeText' in first||'storeValue' in first)?'read':'act';
      // A frozen copy replays its pins and never spends AI, so a broken pin fails instead of healing.
      const pinned:Row={...ai,mode:'frozen',action,compiled,
        ...(action==='type'?{input:fields(first.type,'type').value}:{})};
      if(Array.isArray(pinned.tools)&&pinned.tools.length){
        compilerGrants.set(pinned,pinned.tools);
        delete pinned.tools;
      }
      row.ai=pinned;
    }
  };
  visit(steps);
  return scheduledCalls;
}

// Ignore source-only guidance references. The runtime sees their effective
// text in ai.directives, which still has to match exactly.
function comparable(steps:unknown[]):unknown[]{
  return steps.map(step=>{
    if(!step||typeof step!=='object')return step;
    const row={...step as Row};
    const control=controlNode(row,'snapshot');
    if(control){
      delete row.modeSource;
      const question={...fields(row[control.kind],control.kind)};
      delete question.modeSource;
      if(control.mode==='compile-on-run' || control.mode==='auto' && preparedControl(step as Row)?.mode==='runtime'){
        question.mode=preparedControl(step as Row)?.mode??question.mode;
        if(row.mode===control.mode)delete row.mode;
      }
      row[control.kind]=question;
    }
    // Freeze writes mode: frozen on every pinned browser action, so a replay stamps it where the reviewed source did not.
    if(row.mode==='frozen')delete row.mode;
    // The record form {summary,...} is advisory and ignored by the engine. A string intent is sent to the provider by heal, so it must match.
    if(row.intent!==undefined&&typeof row.intent!=='string')delete row.intent;
    if(row.ai!==undefined){
      delete row.instructions;
      delete row.directives;
      const ai={...fields(row.ai,'ai')};
      delete ai.instructions;
      row.ai=ai;
    }
    return rewriteChildren(row,comparable);
  });
}

// Object metadata is deliberately absent from serialized YAML. Compare the
// verified bindings separately so a rebuilt lock cannot silently alter a rule.
function controlBindings(steps:unknown[]):unknown[]{
  const bindings:unknown[]=[];
  const visit=(list:unknown[])=>{
    for(const value of list){
      if(!value||typeof value!=='object')continue;
      const row=value as Row;
      const binding=preparedControl(row);
      if(binding)bindings.push(binding);
      const assertion=preparedHttpAssertion(row);
      if(assertion)bindings.push({httpAssert:assertion.predicate});
      for(const slot of childSlots(row))visit(slot.steps);
    }
  };
  visit(steps);
  return bindings;
}

async function snapshot(input:string,write?:{output:string;revision:string}){
  const original=journeyBundle(input);
  const {entry,revision}=original.summary;
  if(write&&write.revision!==revision)throw Error('Project revision mismatch. Review the current lock and preview again.');
  const signal=AbortSignal.timeout(30000);
  const dir=await mkdtemp(join(await realpath(tmpdir()),'mp-freeze-'));
  try{
    const root=join(dir,'copy');
    await restoreJourney(original,root,revision);
    const file=join(root,entry);
    const bundle=readProject(file);
    const {project,plans}=bundle;
    const scenarios=fields(project.scenarios,'scenarios');
    if(Object.keys(scenarios).some(name=>!plans.some(plan=>plan.name===name)))
      throw Error('Include every scenario in execution before freezing the project.');
    const compilerGrants=new Map<Row,string[]>();
    let instructions=0,actions=0,scheduledCalls=0;
    const expected=new Map<string,unknown[]>();
    const expectedBindings=new Map<string,unknown[]>();
    const reviewedTrees=new Map<string,unknown[]>();
    const scopedCopies:Array<()=>Promise<void>>=[];
    for(const plan of plans){
      if(expected.has(plan.name))continue;
      const {pins,resolved}=await reviewedActions(plan.steps,{
        ...compilationInputs(bundle,plan),file,signal,scenario:plan.name,projectTools:project.tools,api:plan.executor==='http'
      });
      if(plan.controls?.some(node=>node.destination&&/^flow\._\d+\./.test(node.destination)))
        scopedCopies.push(freezeScopedCalls(bundle,plan,pins));
      reviewedTrees.set(plan.name,resolved);
      expected.set(plan.name,comparable(resolved));
      expectedBindings.set(plan.name,controlBindings(resolved));
      instructions+=pins.size;
      for(const list of pins.values())actions+=list.length;
      scheduledCalls+=pinSteps(plan.steps,pins,compilerGrants);
      plan.scenario.steps=plan.steps;
      delete plan.scenario.flowSnapshot;
      delete plan.scenario.directives;
      delete plan.scenario.instructions;
    }
    const hasControls=plans.some(plan=>plan.controls?.length);
    if(!instructions&&!hasControls)throw Error('No generated actions or scheduled calls to freeze. Compile the full project first.');
    // Resolve every invocation before pruning. Hooks, other scenarios and
    // scheduled calls can share a namespace or server with the compiler.
    const retained=new Set(plans.flatMap(({scenario})=>
      [...referencedToolNamespaces(project,scenario,scenario.steps as unknown[])]));
    const compilerToolsOmitted=compilerGrants.size>0&&!retained.size;
    let compilerNamespacesOmitted=0;
    if(compilerToolsOmitted){
      delete project.tools;
      delete project.mcp;
    }else if(compilerGrants.size){
      const declarations=fields(project.tools,'tools');
      const removedServers=new Set<string>();
      for(const [ai,grants] of compilerGrants){
        const shared=grants.filter(name=>retained.has(name.split('.')[0]));
        if(shared.length)ai.tools=shared;
        for(const grant of grants){
          const name=grant.split('.')[0];
          if(retained.has(name)||!Object.hasOwn(declarations,name))continue;
          const tool=declarations[name];
          if(tool&&typeof tool==='object'&&'mcp' in tool&&typeof tool.mcp==='string')
            removedServers.add(tool.mcp);
          delete declarations[name];
          compilerNamespacesOmitted++;
        }
      }
      for(const tool of Object.values(declarations))
        if(tool&&typeof tool==='object'&&'mcp' in tool&&typeof tool.mcp==='string')
          removedServers.delete(tool.mcp);
      if(removedServers.size){
        const servers=fields(fields(project.mcp,'mcp').servers,'mcp.servers');
        for(const name of removedServers)delete servers[name];
        if(!Object.keys(servers).length)delete project.mcp;
      }
    }
    delete project.directives;
    delete project.instructions;
    if(project.workspace){
      const workspace=fields(project.workspace,'workspace');
      delete workspace.directives;
      delete workspace.instructions;
    }
    for(const copy of scopedCopies)await copy();
    await writeFile(file,stringify(project,{lineWidth:0,aliasDuplicateObjects:false}));
    await rm(lockPath(file));
    if(hasControls||[...expectedBindings.values()].some(list=>list.length)){
      const rewritten=readProject(file);
      for(const plan of rewritten.plans){
        const reviewed=reviewedTrees.get(plan.name);
        if(!reviewed)throw Error('Missing reviewed scenario. Keep the original project.');
        await compileReviewedSnapshot(plan.steps,{...compilationInputs(rewritten,plan),file,signal,
          scenario:plan.name,projectTools:rewritten.project.tools,api:plan.executor==='http'},reviewed);
      }
    }else await compileJourney(file,{signal,lenient:true});
    const inspection=await inspectFrozenPlan(file,signal);
    if(compilerToolsOmitted&&inspection.permissions.includes('tools'))
      throw Error('Frozen execution still requires tool access. Keep the original project.');
    const rebuilt=readProject(file);
    for(const plan of rebuilt.plans){
      const replay=await compileSteps(plan.steps,{...compilationInputs(rebuilt,plan),file,signal,
        frozen:true,scenario:plan.name,projectTools:rebuilt.project.tools,api:plan.executor==='http'});
      if(!isDeepStrictEqual(comparable(replay),expected.get(plan.name)) ||
         !isDeepStrictEqual(controlBindings(replay),expectedBindings.get(plan.name)))
        throw Error('Frozen execution differs from the reviewed actions. Keep the original project.');
    }
    const frozen=journeyBundle(file);
    const frozenRevision=frozen.summary.revision;
    if(journeyBundle(input).summary.revision!==revision)throw Error('Project revision changed during freeze.');
    if(write)await restoreJourney(frozen,resolve(write.output),frozenRevision);
    const resources=inspection.mcpResources;
    const hasRuntimeControls=[...expectedBindings.values()].some(bindings=>
      bindings.some(binding=>(binding as {mode?:string}).mode==='runtime'));
    return {entry,revision,instructions,actions,frozenRevision,
      ...(hasRuntimeControls?{runtimeAI:{mode:'decide' as const,runBudget:inspection.decisionBudget}}:{}),
      ...(resources?{resourceReview:{
        sha256:resources.sha256,
        worker:resources.reads.reduce((sum,read)=>sum+read.worker,0),
        evidence:resources.reads.reduce((sum,read)=>sum+read.evidence,0)
      }}:{}),
      ...(scheduledCalls?{scheduledCalls}:{}),
      ...(compilerNamespacesOmitted?{compilerNamespacesOmitted}:{}),
      ...(compilerToolsOmitted?{compilerToolsOmitted:true}:{})};
  }finally{await rm(dir,{recursive:true,force:true});}
}

export function previewJourneyFreeze(file:string){return snapshot(file);}
export function freezeJourney(file:string,output:string,revision:string){return snapshot(file,{output,revision});}

// Keep agent confirmations and CLI previews on the same bounded allowlist.
export function freezeReceipt(result:Awaited<ReturnType<typeof snapshot>>){
  const {revision,entry,frozenRevision,instructions,actions,compilerToolsOmitted,
    compilerNamespacesOmitted,scheduledCalls,resourceReview,runtimeAI}=result;
  return {revision,entry,frozenRevision,instructions,actions,
    ...(runtimeAI?{runtimeAI}:{}),
    ...(compilerToolsOmitted?{compilerToolsOmitted}:{}),
    ...(compilerNamespacesOmitted?{compilerNamespacesOmitted}:{}),
    ...(scheduledCalls?{scheduledCalls}:{}),
    ...(resourceReview?{resourceReview}:{})};
}
