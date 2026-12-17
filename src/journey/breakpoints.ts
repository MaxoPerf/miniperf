// Command line breakpoints. Variable names and types only, never their values.
// Network entries keep the method, status and a masked address, never headers or bodies.
import {createInterface} from 'node:readline';
import {checkStepAction,fields,list,type Fields,type Journey} from './project.js';
import {Canvas,clock,detectLook,fit,hbar,keyBar,pad,width} from '../terminal/chart.js';

// Names the runner itself puts in every scope: noise in a list of the project's variables.
const builtin=new Set(['step','config','data','env','flow','iteration','run','scenario','secret','shared','tunnel','user']);
const actionOf=(step:Fields)=>Object.keys(step).find(key=>!['id','label','save','sensitive','mode','hooks'].includes(key))??'step';

export interface Step {position:string;id:string;label:string;action:string;ms?:number}

/** The steps that can pause, in file order. Request URLs stay as written, without their query. */
export function pausable(values:unknown[],prefix='',into:Step[]=[]):Step[]{
  values.forEach((value,index)=>{
    const step=fields(value,'step'),position=prefix+(index+1),kind=checkStepAction(step);
    if(kind==='transaction')pausable(list(step.steps,'steps'),position+'.',into);
    else if(kind==='loop')pausable(list(step.steps??step.do,'steps'),position+'.',into);
    else if(kind==='branch')for(const branch of ['then','else'])pausable(list(step[branch]??[],branch),position+'.'+branch+'.',into);
    else{
      const action=actionOf(step),detail=step[action];
      const request=typeof detail==='string'?{url:detail}:detail&&typeof detail==='object'?detail as Fields:{};
      const url=typeof request.url==='string'?request.url.split('?')[0]!.replace(/^\w+:\/\/[^/]+/,''):'';
      into.push({position,id:typeof step.id==='string'?step.id:'',label:String(step.label??step.id??'Step '+position),
        action:kind==='request'?(String(request.method??'GET').toUpperCase()+' '+url):action});
    }
  });
  return into;
}

/** The pause as panels, for a person at a terminal. Pipes and --json keep the plain lines. */
function pauseView(name:string,steps:Step[],at:string,raw:Fields,variables:{name:string;type:string}[],trace:string[],output:NodeJS.WriteStream){
  const columns=Math.max(60,Math.min(output.columns||80,120)),look=detectLook(output),wide=columns>=100;
  const current=Math.max(0,steps.findIndex(step=>step.position===at));
  const shown=Math.min(steps.length,10),first=Math.max(0,Math.min(current-3,steps.length-shown));
  const measured=steps.filter(step=>step.ms!==undefined),top=Math.max(1,...measured.map(step=>step.ms!));
  const bars=measured.slice(-4),log=trace.slice(-5),names=variables.slice(0,8);
  const left=wide?columns-48:columns;
  const stepsHeight=shown+3+(bars.length?bars.length+1:0),variableHeight=Math.max(names.length,1)+(variables.length>names.length?4:3);
  const upper=wide?Math.max(stepsHeight,variableHeight):stepsHeight+variableHeight;
  const canvas=new Canvas(columns,1+upper+log.length+2+1,look);
  const step=steps[current]!;
  canvas.segments(0,0,['miniperf','b'],'  ',[name,''],'  ',['‖ PAUSED','b ye'],'  ',['before step '+step.position+' · '+actionOf(raw),'']);
  canvas.box(0,1,left,wide?upper:stepsHeight,'Steps · '+name,steps.length+' steps');
  const labelWidth=Math.max(10,left-44);
  canvas.put(2,2,'  #      '+pad('label',labelWidth)+' '+pad('action',20)+'  elapsed','dim');
  steps.slice(first,first+shown).forEach((item,i)=>{
    const next=item===step,done=item.ms!==undefined&&!next;
    canvas.put(2,3+i,next?'▶':done?'✓':'·',next?'b ye':done?'gr':'dim');
    canvas.put(4,3+i,pad(item.position,6)+' '+pad(item.label,labelWidth)+' '+pad(item.action,20)+'  '+
      (next?'next':done?item.ms+' ms':''),next?'sel':done?'':'dim');
  });
  if(bars.length){
    canvas.put(2,3+shown,'Time spent in this iteration','dim');
    bars.forEach((item,i)=>{
      canvas.put(2,4+shown+i,fit(item.label,14));
      canvas.put(17,4+shown+i,hbar(item.ms!,top,Math.max(4,left-30),look),'cy');
      canvas.right(left-2,4+shown+i,item.ms+' ms');
    });
  }
  const x=wide?left:0,y=wide?1:1+stepsHeight,w=wide?columns-left:columns;
  canvas.box(x,y,w,wide?upper:variableHeight,'Variables','names and types only');
  if(!names.length)canvas.put(x+2,y+1,'No variables','dim');
  names.forEach((item,i)=>{canvas.put(x+2,y+1+i,fit(item.name,w-14));canvas.put(x+w-10,y+1+i,item.type,'dim');});
  if(variables.length>names.length)canvas.put(x+2,y+1+names.length,'+ '+(variables.length-names.length)+' more: v lists all','dim');
  canvas.box(0,1+upper,columns,log.length+2,'Trace','this session');
  log.forEach((line,i)=>canvas.put(2,2+upper+i,width(line)>columns-4?fit(line,columns-4):line));
  keyBar(canvas,3+upper+log.length,[[['c','continue'],['s','step'],['v','variables'],['n','network'],['q','quit run'],['Enter','after each']]]);
  return canvas.painted().join('\n')+'\n';
}

/** Every breakpoint must name a step that pauses. A typo must never send traffic. */
function checkBreakpoints(plans:Journey[],at:string[]){
  if(plans.reduce((users,plan)=>users+plan.concurrency*plan.browsers.length,0)>1)
    throw Error('Use --break with one user: one execution row, concurrency: 1 and one browser.');
  const steps=new Set<string>(),containers=new Set<string>();
  function walk(values:unknown[],prefix:string){
    values.forEach((value,index)=>{
      const step=fields(value,'step'),position=prefix+(index+1),kind=checkStepAction(step);
      const target=kind==='transaction'||kind==='loop'||kind==='branch'?containers:steps;
      target.add(position);
      if(typeof step.id==='string')target.add(step.id);
      if(kind==='transaction')walk(list(step.steps,'steps'),position+'.');
      else if(kind==='loop')walk(list(step.steps??step.do,'steps'),position+'.');
      else if(kind==='branch')for(const branch of ['then','else'])
        walk(list(step[branch]??[],branch),position+'.'+branch+'.');
    });
  }
  for(const plan of plans)walk(plan.steps,'');
  for(const name of at){
    if(containers.has(name))throw Error('Breakpoint '+name+' is an if, loop or transaction step. Set it on a step inside it.');
    if(!steps.has(name))throw Error('Unknown breakpoint '+name+'. Use a step id or position.');
  }
}

/** Keep plain route words. Anything that could be an identifier or a token becomes *. */
function maskedAddress(value:string){
  const url=URL.parse(value);
  if(!url||!/^(?:https?|wss?):$/.test(url.protocol))return url?.protocol??'*';
  return url.origin+url.pathname.split('/').map(part=>/^(?:[a-zA-Z][a-zA-Z_.-]{0,31})?$/.test(part)?part:'*').join('/');
}

export function breakpoints(at:string[],options:{json:boolean;signal:AbortSignal;abort:()=>void;
  input?:NodeJS.ReadableStream;output?:NodeJS.WritableStream}){
  const output=options.output??process.stderr;
  const lines=createInterface({input:options.input??process.stdin,terminal:false});
  const queue=lines[Symbol.asyncIterator]();
  // A signal must end a pause even when nothing more arrives on the input.
  const interrupted=()=>lines.close();
  options.signal.addEventListener('abort',interrupted,{once:true});
  const pending=new Set(at);
  let stepping=false;
  const network:Fields[]=[];
  function seen(entry:Fields){if(network.push(entry)>50)network.shift();}
  const say=(event:Fields,text:string)=>output.write((options.json?JSON.stringify(event):text)+'\n');
  const screen=!options.json&&(output as NodeJS.WriteStream).isTTY?output as NodeJS.WriteStream:undefined;
  const trace:string[]=[],started=Date.now();
  const note=(text:string)=>trace.push(clock((Date.now()-started)/1000)+'  '+text);
  let steps:Step[]=[],name='',running:{step:Step;at:number}|undefined,last=-1;
  return {
    close:()=>{options.signal.removeEventListener('abort',interrupted);lines.close();},
    check:(plans:Journey[])=>{
      checkBreakpoints(plans,at);
      name=plans[0]!.name;
      steps=pausable(plans[0]!.steps);
    },
    afterStep:()=>{
      if(!running)return;
      running.step.ms=Math.round(performance.now()-running.at);
      note('✓ '+running.step.label+' · passed · '+running.step.ms+' ms');
      running=undefined;
    },
    opened(page:import('playwright-core').Page){
      page.context().on('response',response=>seen({method:response.request().method(),
        url:maskedAddress(response.url()),status:response.status()}));
      page.context().on('requestfailed',request=>seen({method:request.method(),url:maskedAddress(request.url()),status:'failed'}));
    },
    // HTTP request steps have no page. Their samples carry the authored label and status.
    sample(sample:{sampleKind?:string;stepLabel?:string;label:string;responseCode?:string;outcome:string}){
      if(sample.sampleKind==='request')seen({step:sample.stepLabel??sample.label,status:sample.responseCode??sample.outcome});
    },
    async beforeStep(_index:number,_page:unknown,position:string,step:Fields,scope:Fields){
      const id=typeof step.id==='string'?step.id:undefined;
      options.signal.throwIfAborted();
      const current=steps.findIndex(item=>item.position===position),item=steps[current];
      // Going back up the list starts a new iteration, with nothing run yet.
      if(current<=last)for(const other of steps)delete other.ms;
      last=current;
      const run=()=>{running=item&&{step:item,at:performance.now()};};
      if(!stepping&&!pending.has(position)&&!(id&&pending.has(id)))return run();
      const action=actionOf(step);
      const variables=()=>Object.keys(scope).filter(key=>key!=='step').sort().map(key=>(
        {name:key,type:scope[key]===null?'null':Array.isArray(scope[key])?'array':typeof scope[key]}));
      const own=()=>variables().filter(variable=>!builtin.has(variable.name));
      note('‖ Paused before step '+position+(id?' ('+id+')':'')+' · '+action);
      if(screen&&item)screen.write(pauseView(name,steps,position,step,own(),trace,screen)+'break > ');
      else say({breakpoint:{position,action,...id&&{id}}},
        'Paused before step '+position+(id?' ('+id+')':'')+' · '+action+'\n[c]ontinue  [s]tep  [v]ariables  [n]etwork  [q]uit');
      for(;;){
        const next=await queue.next();
        options.signal.throwIfAborted();
        const command=next.done?'q':String(next.value).trim();
        if(command==='c'){stepping=false;return run();}
        if(command==='s'){stepping=true;return run();}
        if(command==='q'){options.abort();throw Error('Stopped at step '+position);}
        // JSON keeps every scope name; the text list shows the project's own.
        if(command==='v')say({variables:variables()},own().map(variable=>variable.name+': '+variable.type).join('\n')||'No variables');
        else if(command==='n')say({network},network.map(item=>Object.values(item).join(' ')).join('\n')||'No requests');
        else say({error:'Use c, s, v, n or q'},'Use c, s, v, n or q');
        if(screen)screen.write('break > ');
      }
    },
  };
}
