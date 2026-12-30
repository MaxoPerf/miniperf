import {z} from 'zod';

// Kept free of runtime imports. Source loading, compilation and evaluation all read it.
const origin=z.string().max(2048).refine(value=>/^https?:/.test(value)&&URL.parse(value)?.origin===value);
export const apiMethods=['GET','HEAD','POST','PUT','PATCH','DELETE'] as const;
export const apiDestinations=z.strictObject({
  origins:z.array(origin).min(1).max(16),methods:z.array(z.enum(apiMethods)).min(1).default(['GET']),
});
/** The reviewed destinations of a step and how often one user may use them. */
export const apiAllow=apiDestinations.extend({calls:z.number().int().min(1).max(10000)});

const writes:[RegExp,(typeof apiMethods)[number]][]=[
  [/^(?:post|create|submit|place|add|register)\b/i,'POST'],[/^(?:put|replace|update)\b/i,'PUT'],
  [/^patch\b/i,'PATCH'],[/^(?:delete|remove|get rid of)\b/i,'DELETE'],
];
const acting:[RegExp,(typeof apiMethods)[number]][]=[[/\b(?:creates|submits|adds|registers)\b/i,'POST'],[/\breplaces\b/i,'PUT'],[/\b(?:deletes|removes)\b/i,'DELETE']];
// What may stand before the verb of an order.
const lead=/^(?:(?:please|now|also|first|next|finally|just|again|\p{L}+ly|(?:can|could|would) you|let's|(?:i|we)(?:'d| would)? (?:want|need|like|have) to|try to|go and|(?:at|on|in|to|with|using|against|from|as) ?(?=[,:]|$|\p{L}))[\s,:]*)+/iu;
const ordered=/^(?:get rid of|\p{L}+) (?:it|them|this|that|these|those|the|an?|my|our|his|her|its|their|all|both|one|another|new|order|user|item|\S*\d)(?!\p{L})/iu;
const asking=/^\W*(?:is|are|was|were|does|did|do|can|could|will|would|has|have|should|what|why|how|when|which|who)\s+(?!you(?!\p{L}))/iu;
const forbids=[/(?:\b(?:not|never|without|no)|n['’]t)\s+(?:\p{L}+\s+)?(?:send|mak|pay|call|post|submit|fir|issu|plac|charg)/iu,
  /(?:\b(?:never|without|avoid\p{L}*|do not|does not|must not|should not)|n['’]t)\b[^.;!]*?\b(?:send|sent|fir(?:e|ing)|submit|issu(?:e|ing))/iu,
  /\b(?:dry[- ]?run|read[- ]only)\b|\bsend(?:s|ing)? nothing\b|\bnothing (?:is |gets |must be |may be |should be )?sent\b/i];
/** "payments are idempotent: key k-1, two identical calls" orders the calls, whatever verb it starts with. A question orders none. */
export function ordersRepeat(instruction:string){
  const line=instruction.replace(/https?:\/\/\S+/gi,' ');
  if(!/\bidempoten/i.test(line)||!/\b(?:two|2) identical (?:calls|requests)\b/i.test(line)||/\?|\b(?:whether|if)\b/i.test(line)||
      asking.test(line)||forbids.some(words=>words.test(line)))return false;
  // A key in a line that checks what a text, a list or the docs say is what they name, no order for calls.
  return !/\b(?:docs?|documentation|text|lists?|listed|logs?|page|heading|readme|guide|article|paragraph|message|says?|mentions?)\b/i.test(line)&&
      /\bkey\s*[:=]?\s*(?:["'`][^"'`]+["'`]|\$\{\w+\}|[\w.-]*\d)/i.test(line)||
    line.split(/[.;,:!\n]+(?:\s|$)|\b(?:and|then|but)\b/i).some(text=>/^(?:send|pay|make|post|submit|fire|issue|charge|place|call)\b/i.test(text.trim().replace(lead,'')));
}
/** GET and the write methods that a sentence orders. "Get the latest post" and "items I can delete" order none. */
export function sentenceMethods(instruction:string){
  const clauses=instruction.replace(/https?:\/\/\S+/gi,' , ').split(/[.;,:!?\n]+(?:\s|$)|\b(?:and|then|but)\b/i).map(text=>text.trim().replace(/^\W+/,'').replace(lead,''));
  const reads=readingSentence.test(instruction);
  return ['GET' as const,...(['POST','PUT','PATCH','DELETE'] as const).filter(method=>new RegExp('\\b'+method+'\\b').test(instruction)||method==='POST'&&ordersRepeat(instruction)||
    !reads&&new RegExp('\\b'+method+' (?:request|call)\\b','i').test(instruction)||
    // After a reading order, "and place of birth" and "and update time" name fields. "And delete it" is an order.
    clauses.some(text=>(!reads||!/^(?:post|place|update|patch|put|register|submit)\b/i.test(text)||ordered.test(text))&&writes.some(([verb,name])=>name===method&&verb.test(text)))||!reads&&acting.some(([verb,name])=>name===method&&verb.test(instruction)))];
}
/** A sentence that only reads or claims something. It gets no write method it does not name. */
export const readingSentence=/^\W*(?:please\s+)?(?:get(?! rid of\b)|fetch|read|show|list|view|look|see|find|check(?! ?(?:out|in)\b)|verify|assert|make sure|ensure|confirm(?= (?:that|whether|if)\b)|expect)\b/i;
/** Destinations a plain sentence grants: the origins of its URLs, GET and the write verbs it states. */
export function sentenceAllow(instruction:string){
  const origins=[...new Set((instruction.match(/https?:\/\/[^\s'"<>]+/gi)??[]).map(u=>URL.parse(u.replace(/[.,;:!)]+$/,''))?.origin))];
  const parsed=apiDestinations.safeParse({origins,methods:sentenceMethods(instruction)});
  return parsed.success?parsed.data:undefined;
}
/** The one response status a sentence expects, such as "expect 201". */
export function sentenceStatus(instruction:string){
  const found=new Set([...instruction.matchAll(/\b(?:expect(?:s|ing)?|returns?|responds? with)\s+(?:an?\s+)?(?:(?:http\s+)?status(?:\s+code)?\s+)?([1-5]\d\d)\b/gi)].map(m=>Number(m[1])));
  return found.size===1?[...found][0]:undefined;
}
