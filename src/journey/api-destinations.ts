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
  [/\b(?:post|create|creates|submit|place|add|register)\b/i,'POST'],[/\b(?:put|replace|update)\b/i,'PUT'],
  [/\bpatch\b/i,'PATCH'],[/\b(?:delete|remove|get rid of)\b/i,'DELETE'],
];
/** GET and the write verbs a sentence states. */
export const sentenceMethods=(instruction:string)=>['GET' as const,...writes.filter(([re])=>re.test(instruction)).map(([,m])=>m)];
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
