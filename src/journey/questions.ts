import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import type {Readable,Writable} from 'node:stream';
import {z} from 'zod';

export interface CompileQuestion {
  id:string;
  path:string;
  prompt:string;
  options:{id:string;label:string}[];
}
import {selectionAnswer} from './artifacts.js';
export {selectionAnswer};
export type SelectionAnswer=z.infer<typeof selectionAnswer>;
export type QuestionHandler=(question:CompileQuestion,signal:AbortSignal)=>Promise<{questionId:string;optionId:string;text?:string}>;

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

/** A question of the compile provider: one of its choices, or a typed answer. */
export async function askAnswer(path:string,prompt:string,choices:string[],ask:QuestionHandler,signal:AbortSignal):Promise<string>{
  const question:CompileQuestion={id:randomUUID(),path,prompt,
    options:[...choices.map((label,i)=>({id:String(i+1),label})),{id:'text',label:'Type an answer'}]};
  const reply=await ask(structuredClone(question),signal);
  signal.throwIfAborted();
  const option=question.options.find(item=>item.id===reply?.optionId);
  const answer=option?.id==='text'?reply.text?.trim().slice(0,300):option?.label;
  if(reply?.questionId!==question.id||!answer)throw Error('Invalid or stale compilation answer');
  return answer;
}

export function terminalQuestions(json:boolean,input?:Readable&{isTTY?:boolean},output?:Writable):QuestionHandler {
  return async(question,signal)=>{
    input??=process.stdin; // Opened with the first question, not before
    if(input.readableEnded||input.destroyed) throw Error('Compilation input closed');
    const io=createInterface({input,output:output??process.stderr,terminal:!json&&!!input.isTTY});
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
      if(option.id!=='text')return {questionId:question.id,optionId:option.id};
      const text=(await Promise.race([io.question('Your answer: ',{signal}),closed])).trim();
      if(!text)throw Error('Compilation cancelled');
      return {questionId:question.id,optionId:option.id,text};
    } finally {io.close();}
  };
}
