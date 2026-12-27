// The sentences of a file, as an editor of lines shows them: the reverse of `importAIEditorLines`.
import {parse} from 'yaml';
import {childSlots} from './control.js';
import {expandShortForms,normalizeFlowKeys} from './yaml-keys.js';

type Row=Record<string,unknown>;
type Mode='auto'|'compiled'|'compile-on-run'|'runtime';
export interface StepLine{id:string;text:string;depth:number;mode?:Mode;directives?:string[];path:string}

const record=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);
const reference=(value:string)=>/^\$\{secret\.([^\s,"{}]+)\}$/.exec(value)?.[1];
/** A value as a `Use` line writes it. A quoted value is literal text, so it needs quotes only where the plain form would read as something else. */
function argument(value:unknown){
  const text=String(value),secret=reference(text),variable=/^\$\{([^\s,"{}]+)\}$/.exec(text)?.[1];
  if(secret)return 'secret:'+secret;
  if(variable)return 'var:'+variable;
  return text&&text===text.trim()&&!/[",]|^(?:secret|var):/.test(text)?text:'"'+text+'"';
}

/**
 * The sentences of a scenario with their id, depth, mode and guidance. Steps that are no sentence are left out, and the sentences under them stay.
 * Without `scenario` it reads the first one. `entry` names the file to read among `files`.
 */
export function stepLines({files,entry,scenario}:{files:Record<string,string>;entry:string;scenario?:string}):StepLine[]{
  if(!Object.hasOwn(files,entry))throw Error('The entry is not among the files: '+entry);
  const document:unknown=normalizeFlowKeys(parse(files[entry],{maxAliasCount:0}));
  const scenarios=record(document)&&record(document.scenarios)?document.scenarios:undefined;
  const chosen=scenarios?.[scenario??Object.keys(scenarios)[0]];
  if(!record(chosen))throw Error(scenario===undefined?'The file has no scenario':'The file has no scenario '+scenario);
  expandShortForms(chosen);
  const lines:StepLine[]=[];
  function visit(steps:unknown,depth:number,parent:string){
    if(!Array.isArray(steps))return;
    for(const [index,item] of steps.entries()){
      const path=parent+'['+index+']';
      const step:unknown=typeof item==='string'?{ai:item}:item;
      if(!record(step))continue;
      const id=typeof step.id==='string'?step.id:path;
      const ai=typeof step.ai==='string'?{instruction:step.ai}:record(step.ai)?step.ai:undefined;
      const directives=Array.isArray(step.directives)?step.directives.filter((text):text is string=>typeof text==='string'):[];
      const line=(text:string,mode?:unknown,more?:Partial<StepLine>)=>lines.push({id,text,depth,path,
        ...(typeof mode==='string'&&{mode:mode as Mode}),...(directives.length&&{directives}),...more});
      if(typeof ai?.instruction==='string'){
        const [first,...body]=ai.instruction.split('\n');
        if(first!=='JavaScript block:')line(ai.instruction,ai.mode??step.mode);
        else{
          // The lines of a page script: its header, then its body two spaces deeper for each level.
          for(const [at,text] of body.entries()){
            const deeper=at?Math.floor(/^ */.exec(text)![0].length/2):0;
            lines.push({id:at?id+'-'+at:id,text:text.trim(),depth:depth+deeper,path,...(!at&&directives.length&&{directives})});
          }
        }
        continue;
      }
      if(typeof step.use==='string'){
        const given=record(step.with)?Object.entries(step.with):[];
        line('Use '+step.use+(given.length?' with '+given.map(([name,value])=>name+'='+argument(value)).join(', '):''),step.mode);
        continue;
      }
      if(step.if!==undefined&&Array.isArray(step.then)){
        const question=record(step.if)?step.if:undefined;
        line('If '+String(question?question.ai:step.if)+':',question?.mode);
        visit(step.then,depth+1,path+'.then');
        if(Array.isArray(step.else)){
          lines.push({id:id+'-else',text:'Otherwise:',depth,path});
          visit(step.else,depth+1,path+'.else');
        }
        continue;
      }
      if(typeof step.repeat==='number'&&Array.isArray(step.steps)){
        line('Repeat '+step.repeat+' times:');
        visit(step.steps,depth+1,path+'.steps');
        continue;
      }
      // A transaction and any other block add no level of their own to the sentences.
      for(const slot of childSlots(step))visit(slot.steps,depth,path+'.'+slot.key);
    }
  }
  visit(chosen.steps,0,'steps');
  return lines;
}
