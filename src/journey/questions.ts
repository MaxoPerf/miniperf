import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {z} from 'zod';

export interface CompileQuestion {
  id:string;
  path:string;
  prompt:string;
  options:{id:string;label:string}[];
}
export const selectionAnswer=z.strictObject({
  questionId:z.string().uuid(),
  optionId:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  label:z.string().min(1).max(80)
});
export type SelectionAnswer=z.infer<typeof selectionAnswer>;
export type QuestionHandler=(question:CompileQuestion,signal:AbortSignal)=>Promise<{questionId:string;optionId:string}>;

export async function chooseTarget(path:string,targets:{id:string;role:string}[],ask:QuestionHandler,signal:AbortSignal){
  signal.throwIfAborted();
  const question:CompileQuestion={id:randomUUID(),path,prompt:'Multiple controls match. Which element should be clicked?',
    options:targets.map(({role,id})=>({id,label:role+' #'+id}))};
  let stop!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{
    stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try {
    const reply=await Promise.race([ask(structuredClone(question),signal),cancelled]);
    signal.throwIfAborted();
    const option=question.options.find(item=>item.id===reply?.optionId);
    if(!option||reply.questionId!==question.id) throw Error('Invalid or stale compilation answer');
    return {questionId:question.id,optionId:option.id,label:option.label};
  } finally {signal.removeEventListener('abort',stop);}
}

export function terminalQuestions(json:boolean):QuestionHandler {
  return async(question,signal)=>{
    if(process.stdin.readableEnded||process.stdin.destroyed) throw Error('Compilation input closed');
    const io=createInterface({input:process.stdin,output:process.stderr,terminal:!json&&!!process.stdin.isTTY});
    try{
      const message=json?JSON.stringify({question})+'\n':
        question.path+' · '+question.prompt+'\n'+question.options.map((o,i)=>(i+1)+') '+o.label).join('\n')+'\nChoose a number or press Enter to cancel: ';
      const closed=new Promise<never>((_,reject)=>{
        io.once('close',()=>reject(Error('Compilation input closed')));
        io.once('SIGINT',()=>reject(Error('Compilation cancelled')));
      });
      const value=await Promise.race([io.question(message,{signal}),closed]);
      if(json){
        try{return JSON.parse(value);}
        catch{throw Error('Expected a JSON answer with questionId and optionId');}
      }
      const option=/^[1-9]\d?$/.test(value.trim())?question.options[Number(value)-1]:undefined;
      if(!option) throw Error('Compilation cancelled');
      return {questionId:question.id,optionId:option.id};
    } finally {io.close();}
  };
}
