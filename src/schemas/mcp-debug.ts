import {z} from 'zod';

const version={schemaVersion:z.literal('1.0.0')};
const session={...version,sessionId:z.string().regex(/^[0-9a-f-]{36}$/)};
const revision=z.int().positive();
const output=z.strictObject({
  ...session,revision,state:z.enum(['paused','running','pausing','cancelled','failed','passed','expired']),
  step:z.int().positive(),total:z.int().positive(),
  action:z.enum(['request','go','click','assertText','storeText']),
  matches:z.int().nonnegative().optional(),
  variables:z.array(z.strictObject({name:z.string(),type:z.string()})),
  samples:z.array(z.strictObject({step:z.int().positive(),outcome:z.string(),elapsedMs:z.number().nullable(),responseCode:z.string().optional()}))
});
export const debugSchemas={
  journey_debug_start:{input:z.strictObject({...version,path:z.string().max(512).regex(/^[a-zA-Z0-9_@./ -]+\.ya?ml$/)}),output},
  journey_debug_status:{input:z.strictObject(session),output},
  journey_debug_control:{input:z.strictObject({...session,revision,command:z.enum(['step','resume','pause','cancel'])}),output}
};
