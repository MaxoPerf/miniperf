import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {appendFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

const provider={
  version:'1.0',capabilities:{operations:['author','diagnose','explain'],maxInputBytes:16384,toolProposals:true},
  async *stream(request,context) {
    if (process.env.INFERENCE_KEY) throw new Error('inherited a credential');
    if (request.model==='pending' || request.model==='uncooperative') {
      context.signal.addEventListener('abort',()=>appendFileSync(new URL('../../cancelled',import.meta.url),'observed\n'),{once:true});
      yield {type:'text',text:'waiting\n'};
      if (request.model==='uncooperative') for (;;) {}
      await delay(60000,null,{signal:context.signal});
    }
    if (request.model==='malformed') {yield {type:'text',text:'unfinished'};return;}
    if (request.model==='overflow') {yield {type:'text',text:'x'.repeat(65537)};return;}
    if (request.model==='refusal') throw new InferenceFailure('refused');
    const body={model:request.model,messages:[{role:'user',content:request.prompt+'\n'+request.context}],stream:false};
    const reply=await context.post(body);
    const text=reply.choices[0].message.content;
    yield {type:'text',text:text.slice(0,7)};
    yield {type:'text',text:text.slice(7)};
    if (request.model==='fixture') yield {type:'tool-proposal',name:'project.apply',arguments:{path:'must-stay-absent',apiKey:'sensitive fixture value'}};
    yield {type:'complete'};
  }
};
export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:['stream'],controls:[],sampleKinds:[],capabilities:['assistant:inference']},contributions:{inferenceProviders:{chat:provider}}};
