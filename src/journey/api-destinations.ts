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
  [/^(?:post|create|submit|place|add|register)\b(?!-)/i,'POST'],[/^(?:put|replace|update)\b/i,'PUT'],
  [/^patch\b/i,'PATCH'],[/^(?:delete|remove|get rid of)\b/i,'DELETE'],
];
const acting:[RegExp,(typeof apiMethods)[number]][]=[[/\b(?:creates|submits|adds|registers)\b/i,'POST'],[/\breplaces\b/i,'PUT'],[/\b(?:deletes|removes)\b/i,'DELETE']];
// What may stand before the verb of an order.
const lead=/^(?:(?:please|now|also|first|next|finally|just|again|\p{L}+ly|(?:can|could|would) you|let's|(?:i|we)(?:'d| would)? (?:want|need|like|have) to|try to|go and|(?:at|on|in|to|with|using|against|from|as) ?(?=[,:]|$|\p{L}))[\s,:]*)+/iu;
const ordered=/^(?:get rid of|\p{L}+) (?:it|them|this|that|these|those|the|an?|my|our|his|her|its|their|all|both|one|another|new|order|user|item|\S*\d)(?!\p{L})/iu;
const part=(words:string)=>new RegExp('(?<![^\\s,;:])(?:'+words+')(?=[\\s,;:.]|$)','gi');
const keyPart=part(String.raw`(?:(?:with|using|and) )?(?:the )?(?:same )?(?:idempotency )?key(?: ?[:=])? ?(?:"[^"]+"|'[^']+'|\x60[^\x60]+\x60|\$\{\w+\}|(?=[\w-]*\d)[\w-]+)`);
const callPart=part('(?:(send|make) )?(?:two|2) identical (?:calls|requests)');
/** What else may stand in a line that orders two equal calls: "order 7", "only one payment", "expect 200". */
const others=[part('with the same (?:idempotency )?key'),
  part(String.raw`(?:for )?(?:the )?(?:order|payment|invoice|cart|basket|booking|transfer|refund|user|customer|item|product|subscription|ticket) (?:id |number )?#?(?=[\w-]*\d)[\w-]+`),
  part('(?:expect )?(?:only |exactly )?(?:one|1|a single) (?:order|payment|invoice|booking|transfer|refund|charge|entry|record)'),part(String.raw`expect (?:status )?[1-5]\d\d`)];
const claimed=/^(?:(?:verify|check|confirm|assert|ensure|make sure|prove|test)(?: that)? )?(?:the )?(?:orders?|payments?|invoices?|bookings?|transfers?|refunds?|requests?|calls?|(?:order|payment) (?:creation|requests|calls)) (?:is|are) idempotent(?=[\s,;:])/i;
const sent=/^(?:send|make|fire|issue) (?=(?:two|2) identical (?:calls|requests)\b.* idempoten)/i;
/**
 * Two equal calls are paid calls, so the whole line has to be this order: "payments are idempotent: order 7, key k-77, two identical calls",
 * with the key or "send", or "Send two identical calls with the idempotency key k-77 for order 7". Any other word in the line and nothing is sent.
 */
export function ordersRepeat(instruction:string){
  const line=instruction.trim().replace(/\s+/g,' '),head=claimed.exec(line)??sent.exec(line);
  if(line.length>300||!head)return false;
  // Each known phrase leaves a comma, so that two halves never form a new phrase. Nothing else may be left.
  let rest=line.slice(head[0].length),calls=0,named=sent.test(line);
  rest=rest.replace(callPart,(_,order)=>{calls++;named||=!!order;return ',';}).replace(keyPart,()=>{named=true;return ',';});
  for(const words of others)rest=rest.replace(words,',');
  return calls===1&&named&&/^[\s,;:.]*$/.test(rest);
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
