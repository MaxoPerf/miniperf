import {z} from 'zod';
import {allowanceCode,allowanceFreeRemaining,allowanceResetAt} from './mcp-free-allowance.js';
import {nativeApiEngines} from '../journey/project.js';

// CLI summaries are extensible. Keep the existing numeric discriminator on
// correlation documents, which also serve as saved reviews and locks.
const object=z.looseObject;
const text=z.string(),strings=z.array(text);
const count=z.int().nonnegative(),positive=z.int().positive(),estimate=count.nullable();
const engine=z.enum(nativeApiEngines());
const schemaVersion=z.literal('1.0.0');
const demand={initialDecisions:estimate,peakDemand:estimate};
const freeRuntime=object({
  ...demand,code:allowanceCode,remaining:count,freeRemaining:allowanceFreeRemaining,resetAt:allowanceResetAt
}).optional();
const scenario=object({
  name:text,browsers:strings.min(1),concurrency:positive,steps:count,driver:engine.optional(),
  iterations:positive.nullable(),durationMs:z.number().nullable(),arrivalRate:z.number().nullable(),rampMs:z.number(),
  initialConcurrency:positive.optional(),rampWorkers:positive.optional(),coordination:z.literal('shared-v1').optional()
});
const scopes=['workspace','project','scenario','flow','call','step','ai','temporary'] as const;
const resolution=object({
  path:text,id:text.optional(),mode:z.enum(['auto','runtime','compiled','compile-on-run']),
  modeSource:z.enum([...scopes,'default','lock']),compiled:z.enum(['active','inactive']).optional(),
  source:object({file:text,path:text,calls:strings}),
  guidance:z.array(object({scope:z.enum(scopes),index:count,file:text.optional(),text:text.optional()}))
});
// Declaration only: published output schemas are frozen at 1.0.0 and already
// loose, so these optional fields join a versioned output when an engine emits them.
export const mixedResult={
  mixedVus:object({protocol:count,browser:count}).optional(),
  aiDecisions:object({count,sampled:count,sampledOut:count,latency:z.number().nonnegative(),cost:z.number().nonnegative(),outcomes:z.record(text,count)}).optional(),
  budget:object({limit:count.nullable(),spent:z.number().nonnegative(),exhausted:z.boolean()}).optional()
};
const planned=scenario.extend({
  flowSnapshot:text.optional(),pageUses:z.array(object({file:text,target:text,path:text,stamp:text})).optional(),
  tunnels:strings.optional(),resolution:z.array(resolution).optional(),
  runtimeAI:object({
    ...demand,perIteration:estimate,decisionsPerStep:positive,
    runBudget:object({decisionsPerRun:positive,maxDecisions:count,
      status:z.enum(['initial-demand-over-limit','unknown','follow-ups-may-exceed-limit','within-limit'])})
  }).optional()
});
const suggestion=object({
  scenario:text,path:text,
  matches:z.array(object({target:text,by:z.enum(['selector','overlap','label']),stamp:text.optional()})).optional(),
  page:object({match:object({url:text,title:text}),elements:z.record(text,z.union([
    object({role:z.enum(['button','link']),name:text,elementId:text.optional()}),object({css:text})
  ]))})
});
const correlation={version:z.literal(1),digest:text};
export const journeyOutputs={
  'journey-outcome':['run --progress',object({
    schemaVersion,timestampMs:count,execution:count,userId:positive,iteration:positive,
    position:text.regex(/^(?:root|[1-9]\d*(?:\.(?:then\.|else\.)?[1-9]\d*)*)$/),
    sampleKind:z.enum(['transaction','step','request']),outcome:z.enum(['skipped','timed_out','uncertain'])
  })],
  'journey-plan':['plan',object({schemaVersion,scenarios:z.array(planned).min(1),freeRuntime})],
  'journey-compile':['compile',object({schemaVersion,steps:count,scenarios:z.array(scenario).min(1),suggestions:z.array(suggestion).optional()})],
  'journey-native-summary':['plan and compile --executor',object({
    schemaVersion,executor:engine,scenario:text,users:positive,iterations:positive,requests:count,
    runtimeCalls:count,files:strings.min(1),compileCalls:count.optional(),freeRuntime
  })],
  'journey-correlation-plan':['plan --correlate',object({
    ...correlation,method:z.enum(['ai','rules']),recommended:strings,
    candidates:z.array(object({id:text,producer:text,path:text,consumer:text,parameter:text,ambiguous:z.boolean()}))
  })],
  'journey-correlation-compile':['compile --correlate',object({...correlation,ids:strings.min(1),projectSha256:text})]
} as const;
