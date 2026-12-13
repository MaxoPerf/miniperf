import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {stringify} from 'yaml';
import {compileJourney,inspectFrozenPlan} from './api.js';
import {compileSteps,lockPath,reviewedActions} from './compile.js';
import {compilationInputs} from './dependencies.js';
import {journeyBundle,restoreJourney} from './exchange.js';
import {referencedToolNamespaces} from './tool-pins.js';
import {fields,readProject} from './project.js';

type Row=Record<string,unknown>;

// Inherited instructions have already been joined in execution order by
// resolveFlows. Flatten each invocation separately because two calls can
// have different bindings, provider decisions and selected elements.
function pinSteps(steps:unknown[],pins:Map<object,Row[]>,compilerGrants:Map<Row,unknown>){
  const visit=(list:unknown[])=>{
    for(const step of list){
      if(!step||typeof step!=='object')continue;
      const row=step as Row;
      for(const key of ['steps','then','else','otherwise','do'])
        if(Array.isArray(row[key]))visit(row[key]);
      if(row.ai===undefined)continue;
      const ai=typeof row.ai==='string'?{instruction:row.ai}:fields(row.ai,'ai');
      delete row.instructions;
      delete row.directives;
      delete ai.instructions;
      const compiled=pins.get(row);
      if(!compiled)continue;
      delete ai.formInputs;
      delete ai.data;
      if(compiled.some(action=>'call' in action))
        throw Error('A scheduled tool call cannot become a reviewed browser action.');
      const first=compiled[0];
      const action=compiled.every(item=>'assertText' in item)?'assert':
        compiled.length===1&&'type' in first?'type':'act';
      const pinned:Row={...ai,mode:'compiled',action,compiled,
        ...(action==='type'?{input:fields(first.type,'type').value}:{})};
      if(Array.isArray(pinned.tools)&&pinned.tools.length){
        compilerGrants.set(pinned,pinned.tools);
        delete pinned.tools;
      }
      row.ai=pinned;
    }
  };
  visit(steps);
}

// Ignore source-only guidance references. The runtime sees their effective
// text in ai.directives, which still has to match exactly.
function comparable(steps:unknown[]):unknown[]{
  return steps.map(step=>{
    if(!step||typeof step!=='object')return step;
    const row={...step as Row};
    if(row.ai!==undefined){
      delete row.instructions;
      delete row.directives;
      const ai={...fields(row.ai,'ai')};
      delete ai.instructions;
      row.ai=ai;
    }
    for(const key of ['steps','then','else','otherwise','do'])
      if(Array.isArray(row[key]))row[key]=comparable(row[key]);
    return row;
  });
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
    const compilerGrants=new Map<Row,unknown>();
    let instructions=0,actions=0;
    const expected=new Map<string,unknown[]>();
    for(const plan of plans){
      if(expected.has(plan.name))continue;
      const {pins,resolved}=await reviewedActions(plan.steps,{
        ...compilationInputs(bundle,plan),file,signal,scenario:plan.name,projectTools:project.tools
      });
      expected.set(plan.name,comparable(resolved));
      instructions+=pins.size;
      for(const list of pins.values())actions+=list.length;
      pinSteps(plan.steps,pins,compilerGrants);
      plan.scenario.steps=plan.steps;
      delete plan.scenario.flowSnapshot;
      delete plan.scenario.directives;
      delete plan.scenario.instructions;
    }
    if(!instructions)throw Error('No generated browser actions to pin. Compile the full project first.');
    // Evaluate the pinned copy across every scenario, including nested branches
    // and hooks. Keep the complete registry if any execution still needs it.
    const compilerToolsOmitted=compilerGrants.size>0&&!plans.some(({scenario})=>
      referencedToolNamespaces(project,scenario,scenario.steps as unknown[]).size>0);
    if(compilerToolsOmitted){
      delete project.tools;
      delete project.mcp;
    }else{
      for(const [ai,grants] of compilerGrants)ai.tools=grants;
    }
    delete project.directives;
    delete project.instructions;
    if(project.workspace){
      const workspace=fields(project.workspace,'workspace');
      delete workspace.directives;
      delete workspace.instructions;
    }
    await writeFile(file,stringify(project,{lineWidth:0,aliasDuplicateObjects:false}));
    await rm(lockPath(file));
    await compileJourney(file,{signal});
    const inspection=await inspectFrozenPlan(file,signal);
    if(compilerToolsOmitted&&inspection.permissions.includes('tools'))
      throw Error('Frozen execution still requires tool access. Keep the original project.');
    const rebuilt=readProject(file);
    for(const plan of rebuilt.plans){
      const replay=await compileSteps(plan.steps,{...compilationInputs(rebuilt,plan),file,signal,
        frozen:true,scenario:plan.name,projectTools:rebuilt.project.tools});
      if(!isDeepStrictEqual(comparable(replay),expected.get(plan.name)))
        throw Error('Frozen execution differs from the reviewed actions. Keep the original project.');
    }
    const frozen=journeyBundle(file);
    const frozenRevision=frozen.summary.revision;
    if(journeyBundle(input).summary.revision!==revision)throw Error('Project revision changed during freeze.');
    if(write)await restoreJourney(frozen,resolve(write.output),frozenRevision);
    return {entry,revision,instructions,actions,frozenRevision,...(compilerToolsOmitted?{compilerToolsOmitted:true}:{})};
  }finally{await rm(dir,{recursive:true,force:true});}
}

export function previewJourneyFreeze(file:string){return snapshot(file);}
export function freezeJourney(file:string,output:string,revision:string){return snapshot(file,{output,revision});}
