// Replays one hosted AI-steps eval case through the MiniPerf importer and compiler, without a model.
import {parse} from 'yaml';
import {importAIInstructions,importAIEditorLines} from '../../dist/index.js';
import {compileSteps,deterministic} from '../../dist/journey/compile.js';

// Hosted draft actions that the MiniPerf compiler can write, by their MiniPerf name. `if` and `repeat`
// are native blocks, and `scriptEval` counts only for a step that explicitly asks for a script.
const writable={go:'go',click:'click',type:'type',assertText:'assertText',waitFor:'wait',pauseFor:'pauseFor',keys:'press',scriptEval:'scriptEval',
  // The kinds that a line can also write since lock 1.6.0 (src/journey/line-steps.ts).
  ...Object.fromEntries(['doubleClick','contextClick','mouseDown','mouseUp','mouseOut','submit','editContent','storeText','storeValue','storeAttribute','storeTitle','storeString',
    'storeUrl','storeStorage','storeCookie','setCookie','clearCookies','resetVariables','echoString','screenshot','openWindow','switchWindow','closeWindow','resizeWindow','maximizeWindow',
    'assertTitle','assertPageContains','assertEval','storeEval'].map(kind=>[kind,kind]))};

function imported(item){
  if(!item.guidance)return parse(importAIInstructions(item.lines.join('\n')).yaml).scenarios.main.steps;
  const rows=item.lines.map((text,i)=>({lineId:'L'+(i+1),text:text.trim(),depth:(text.length-text.trimStart().length)/2,
    ...(item.guidance[i+1]?{guidance:item.guidance[i+1]}:{})}));
  return parse(importAIEditorLines(rows).yaml).scenarios.main.steps.flatMap(step=>step.steps);
}

/** `file` is a throwaway project path. `calls` collects what the compile provider was asked for. */
export async function outcome(item,file,calls){
  let steps;
  try {steps=imported(item);}
  catch(error){return {rejected:error.message.replace(/^AI instructions line \d+: /,'')};}
  let leaf=0;
  async function walk(list){
    const result=[];
    for(const step of list){
      if(step.transaction!==undefined)result.push(...await walk(step.steps));
      else if(step.repeat!==undefined)result.push({repeat:step.repeat,steps:await walk(step.steps)});
      else if(step.if!==undefined)result.push({if:step.if,then:await walk(step.then),...(step.else?{else:await walk(step.else)}:{})});
      else if(step.use!==undefined)result.push('flow');
      else if(step.ai.mode==='runtime')result.push('runtime');
      else {
        let asked;
        // A provider that gives only the answers a wording leaves no doubt about. The rest is recorded as asked.
        const provider=async(prompt,_,__,sequence)=>{
          const plain=!sequence&&deterministic(prompt.split('\n').at(-1));
          if(plain)return plain;
          asked={prompt,sequence};
          throw Error('no inference');
        };
        try {
          // Project loading moves step guidance into `ai` before compilation.
          const {directives,...own}=step;
          const expanded=directives?{...own,ai:{...own.ai,directives}}:own;
          const compiled=await compileSteps([expanded],{file,scenario:'case-'+item.id+'-'+leaf++,frozen:false,
            signal:new AbortController().signal,provider});
          result.push({native:compiled.flatMap(s=>s.steps??[s]).map(({transaction,id,...action})=>action)});
        }catch(error){
          if(!asked){result.push({refused:error.message.replace(/^[^:]*: /,'')});continue;}
          const kind=asked.sequence?.join()??'provider';
          calls.push({step,...asked});
          result.push(kind==='scriptEval'?'script':kind);
        }
      }
    }
    return result;
  }
  return {steps:await walk(steps)};
}

/** Hosted actions this case needs that no step of the MiniPerf result can produce. */
export function missing(item,result){
  if(result.rejected)return [];
  const script=JSON.stringify(result.steps).includes('"script"');
  return [...new Set(item.actions.filter(a=>a!=='if'&&(!writable[a]||a==='scriptEval'&&!script)))].sort();
}
