// Action schemas that the lock reader (`artifacts.ts`) and the pinned `ai.compiled` reader (`twin.ts`) share.
import {z} from 'zod';

const text=z.string().min(1).max(8192);
export const locators=z.array(z.strictObject({
  by:z.enum(['id','name','css','xpath','linktext']),value:text
})).min(1).max(100);
export const single=z.union([
  z.strictObject({css:text}),z.strictObject({
    role:text,name:text,elementId:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).optional()
  }),
  z.strictObject({label:text}),z.strictObject({testId:text}),z.strictObject({text})
]);
export const twinTarget=z.union([single,z.strictObject({locators})]);
export const expected=z.string().max(8192);
export const check=z.union([z.strictObject({target:single,expected}),z.strictObject({css:text,expected}),z.strictObject({locators,expected})]);
export const timedWait=(text:z.ZodString)=>z.strictObject({
  css: text,
  condition: z.enum([
    'visible',
    'notvisible',
    'present',
    'notpresent',
    'clickable',
  ]),
  timeout: z.string().regex(/^[1-9][0-9]{0,4}(ms|s)$/),
});
export const keyPress=(text:z.ZodString)=>z.strictObject({ press: z.strictObject({ css: text, key: text }) });
// Reviewed alternatives are source-owned. Keep generated actions and the lock
// reader on their existing provider contract.
export const fallbackWait=timedWait(text).omit({css:true}).extend({locators});
export const fallbackPress=z.strictObject({locators,key:text});
export const pauseAction=z.strictObject({pauseFor:z.string().regex(/^[1-9][0-9]{0,4}(ms|s)$/)});
// Literal page source. The vars mapping keeps the runner from interpolating values into code.
const variableNames=z.array(z.string().regex(/^[A-Za-z_]\w{0,63}$/)).max(32);
export const scriptAction=z.strictObject({scriptEval:z.strictObject({
  vars:z.strictObject({read:variableNames.optional(),write:variableNames.optional()}),code:text,
})});
/** Work inside a frame of the page, or go back to the page. */
/** Both ends are named, because dropping needs a place. */
export const dragAction=z.strictObject({drag:z.strictObject({source:z.strictObject({css:text}),target:z.strictObject({css:text})})});
/** A file of the project that the sentence names. */
export const uploadAction=z.strictObject({upload:z.strictObject({css:text,file:text})});
export const frameSwitch=z.strictObject({switchFrame:z.union([z.strictObject({css:text}),z.literal('default')])});
/** The answer to the next dialog that the browser itself shows. */
export const dialogAnswer=z.strictObject({dialog:z.strictObject({mode:z.enum(['accept','dismiss'])})});
/** A message that the last action brought up, also when it is gone again. The page remembers it. */
export const messageWait=z.strictObject({message:text.max(200),timeout:z.string().regex(/^[1-9][0-9]{0,4}(ms|s)$/)});
/** One option of a list, or all that are selected afterwards in a list that keeps several. */
export const chosen=z.union([text,z.array(text).min(1).max(40)]);
export const maxCompiledActions=40;
