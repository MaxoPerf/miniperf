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
export const debugTags=['main','nav','header','footer','article','section','div','span','a','button',
  'input','label','form','select','textarea','summary','details','dialog','p','ul','ol','li','table',
  'tr','td','th','h1','h2','h3','h4','h5','h6','img','other'] as const;
const structure=z.strictObject({
  ...session,revision,step:z.int().positive(),truncated:z.boolean(),
  nodes:z.array(z.strictObject({
    tag:z.enum(debugTags),depth:z.int().nonnegative(),visible:z.boolean(),disabled:z.boolean(),
    target:z.boolean(),expanded:z.boolean().optional()
  })).max(128)
});
export const debugSchemas={
  journey_debug_snapshot:{input:z.strictObject({...session,revision}),output:structure},
  journey_debug_start:{input:z.strictObject({...version,path:z.string().max(512).regex(/^[a-zA-Z0-9_@./ -]+\.ya?ml$/)}),output},
  journey_debug_status:{input:z.strictObject(session),output},
  journey_debug_control:{input:z.strictObject({...session,revision,command:z.enum(['step','resume','pause','cancel'])}),output}
};

const aiOutput=output.extend({
  action:z.enum([...output.shape.action.options,'ai']),
  receipts:z.array(z.strictObject({
    step:z.int().positive(),outcome:z.enum(['passed','assertion_failed','operational_failure']),
    reasonCode:z.string(),decisions:z.int().nonnegative(),aiMs:z.int().nonnegative(),actionMs:z.int().nonnegative()
  }))
});
export const aiDebugSchemas={
  journey_ai_debug_start:{input:debugSchemas.journey_debug_start.input,output:aiOutput},
  journey_ai_debug_status:{input:debugSchemas.journey_debug_status.input,output:aiOutput},
  journey_ai_debug_control:{input:debugSchemas.journey_debug_control.input,output:aiOutput}
};
