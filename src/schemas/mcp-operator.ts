import {z} from 'zod';

const version = {schemaVersion:z.literal('1.0.0')};
const id = z.string().min(1).max(128);
const count = z.number().int().nonnegative();
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const bound = {runId:id,planDigest:digest};
const binding = {...bound,actorId:id,registrationId:id,expectedRevision:count};
const actor = z.strictObject({
  actorId:id, registrationId:id, revision:count, scenarioId:id, target:count, busy:count,
  assigned:count, completed:count, failed:count, draining:count,
  actions:z.array(z.enum(['concurrency','stop'])),
});
const plan = z.strictObject({
  path:z.string(), planDigest:digest, origin:z.string(), targets:z.array(z.string()),
  limits:z.strictObject({initialVus:count,maxVus:count,iterations:count,maxRequests:count,timeoutMs:count}),
});
const status = z.strictObject({...version,...bound,state:z.enum(['running','exited']),exitCode:z.number().int().nullable(),
  signal:z.string().nullable(),actor:actor.nullable(),observationError:z.string().optional(),remainingChanges:count});
const revision = z.strictObject({...version,...bound,receipt:z.strictObject({
  actorId:id,registrationId:id,correlationId:id,revision:count,kind:z.enum(['concurrency','stop']),
  status:z.enum(['applied','rejected','partial','timeout']),mechanism:z.literal('cohort'),
})});

export const operatorSchemas = {
  run_review:{input:z.strictObject({...version,path:z.string().min(1).max(1024)}),output:z.strictObject({...version,reviewId:id,plan,maxChanges:count})},
  run_start:{input:z.strictObject({...version,reviewId:id,planDigest:digest}),output:status},
  run_status:{input:z.strictObject({...version,...bound}),output:status},
  run_control:{input:z.strictObject({...version,...binding,target:z.number().int().positive()}),output:revision},
  run_cancel:{input:z.strictObject({...version,...binding}),output:revision},
};
export type OperatorBinding = z.infer<typeof operatorSchemas.run_cancel.input>;
export type OperatorActor = z.infer<typeof actor>;
