import {publishedPredicate} from './journey-rule.js';
import {z} from 'zod';
import {allowanceCode,allowanceFreeRemaining,allowanceResetAt} from './mcp-free-allowance.js';
import {nativeApiEngines} from '../journey/project.js';

// CLI summaries are extensible. Keep the existing numeric discriminator on
// correlation documents, which also serve as saved reviews and locks.
const object=z.looseObject;
const text=z.string(),strings=z.array(text);
const count=z.int().nonnegative(),positive=z.int().positive(),estimate=count.nullable();
const engine=z.enum(nativeApiEngines());
const nativeEngine=z.enum([...nativeApiEngines(),'playwright','selenium','k6-browser']);
const yamlPath=z.array(z.union([text,count])).min(1);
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
  'journey-native-control-map':['compile --frozen --executor source map',z.strictObject({
    version:z.literal(1),executor:nativeEngine,scenario:text,capability:z.literal('aiControlV1'),
    revision:text.regex(/^[a-f0-9]{64}$/),pluginRevision:text.regex(/^[a-f0-9]{40}$/),
    requests:z.array(z.strictObject({label:text,yaml:yamlPath,followUpOf:text.optional()})),
    controls:z.array(z.strictObject({id:text,kind:z.enum(['if','switch','decide','waitFor','while','until']),yaml:yamlPath})).min(1)
  })],
  'journey-correlation-plan':['plan --correlate',object({
    ...correlation,method:z.enum(['ai','rules']),recommended:strings,
    candidates:z.array(object({id:text,producer:text,path:text,consumer:text,parameter:text,ambiguous:z.boolean()}))
  })],
  'journey-correlation-compile':['compile --correlate',object({...correlation,ids:strings.min(1),projectSha256:text})]
} as const;

const controls=z.array(object({
  controlVersion:z.literal(1),kind:z.enum(['if','switch','decide','waitFor','while','until']),
  mode:z.literal('decide').optional(),path:text,id:text,evidence:z.enum(['page','http']),children:strings,
  question:text.optional(),labels:strings.optional(),destination:text.optional(),
  maxAttempts:positive.optional(),timeoutMs:positive.optional(),intervalMs:positive.optional(),
  refresh:z.strictObject({method:z.enum(['GET','HEAD'])}).optional()
})).optional();

// New readers accept the legacy discriminator and the current wire version.
const controlVersion=z.enum(['1.0.0','1.1.0']);
export const controlJourneyOutputs={
  'journey-native-summary':journeyOutputs['journey-native-summary'][1].extend({
    schemaVersion:controlVersion,
    executor:nativeEngine,requests:count.nullable().describe('Maximum HTTP requests or null when browser traffic is measured during execution.')
  }),
  'journey-plan':journeyOutputs['journey-plan'][1].extend({
    schemaVersion:controlVersion,
    scenarios:z.array(planned.extend({
      browserDriver:z.enum(['playwright','selenium','k6-browser']).optional(),
      controls,runtimeAI:planned.shape.runtimeAI.unwrap().extend({hasControls:z.literal(true).optional(),controls}).optional()
    })).min(1)
  }),
  'journey-outcome':journeyOutputs['journey-outcome'][1].extend({
    schemaVersion:controlVersion,
    position:z.union([journeyOutputs['journey-outcome'][1].shape.position,
      text.regex(/^[1-9]\d*(?:\.(?:(?:then|else)\.|cases\.[A-Za-z_][A-Za-z0-9_-]{0,62}\.)?[1-9]\d*)+$/)])
  })
} as const;

// A plan can include public guidance and the typed rule on explicit request.
// The compile summary carries the resolution without disclosing the prompt.
const resolvedControl=controls.unwrap().element.extend({
  executionMode:resolution.shape.mode.optional(),modeSource:resolution.shape.modeSource.optional(),
  resolution:z.enum(['locked','local','unresolved','runtime','prepared']).optional()
});
function consistentMode({executionMode,modeSource,resolution}:z.infer<typeof resolvedControl>){
  if(!executionMode)return !resolution&&!modeSource;
  if(!resolution||!modeSource)return false;
  return executionMode==='auto'||(executionMode==='runtime')===(resolution==='runtime');
}
const resolvedControls=z.array(resolvedControl.refine(consistentMode).refine(
  row=>row.predicate===undefined&&row.guidance===undefined
)).optional();
const explainedControls=z.array(resolvedControl.extend({
  guidance:strings.optional(),predicate:publishedPredicate.optional()
}).refine(consistentMode).refine(row=>{
  if(!row.predicate)return true;
  if(!row.resolution||['runtime','unresolved'].includes(row.resolution))return false;
  if(row.predicate.domain!==(row.evidence==='http'?'http':'browser'))return false;
  const cases=row.predicate.cases;
  return row.labels?cases.length===row.labels.length&&cases.every(c=>typeof c.value==='string'&&row.labels!.includes(c.value)):
    cases.length===1&&cases[0].value===true;
})).optional();
const controlPlan=controlJourneyOutputs['journey-plan'].shape.scenarios.element;
export const modeJourneyOutputs={
  'journey-plan':{
    version:'1.2.0',
    shape:controlJourneyOutputs['journey-plan'].extend({
      schemaVersion:z.enum(['1.0.0','1.1.0','1.2.0']),
      scenarios:z.array(controlPlan.extend({
        controls:resolvedControls,
        runtimeAI:controlPlan.shape.runtimeAI.unwrap().extend({controls:explainedControls}).optional(),
      })).min(1),
    }),
    changes:'Report control execution modes, their source and resolution, and optional guidance and deterministic rules.',
  },
  'journey-compile':{
    version:'1.1.0',
    shape:journeyOutputs['journey-compile'][1].extend({
      schemaVersion:controlVersion,
      scenarios:z.array(scenario.extend({
        controls:resolvedControls,browserDriver:controlPlan.shape.browserDriver,runtimeAI:controlPlan.shape.runtimeAI,
      })).min(1),
    }),
    changes:'Report compiled control modes and resolutions with the remaining live demand.',
  },
} as const;

const compiledLine=object({scenario:text,path:text,line:positive.optional(),result:z.enum(['reused','compiled','healed']),
  reason:z.enum(['new','changed','dependency']).optional(),dependency:text.optional()});
export const compileLinesOutput=modeJourneyOutputs['journey-compile'].shape.extend({
  schemaVersion:z.enum(['1.0.0','1.1.0','1.2.0']),
  scenarios:z.array(z.union([journeyOutputs['journey-compile'][1].shape.scenarios.element,
    modeJourneyOutputs['journey-compile'].shape.shape.scenarios.element])).min(1),
  lines:z.array(compiledLine).optional(),
});
