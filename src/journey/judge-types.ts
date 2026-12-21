import {z} from 'zod';
import type {RuntimeObservation} from '../assistant/runtime-assertion.js';

// The authored `judge:` block. Bounds here are the schema bounds in src/schemas/journey.ts.
export const judgeBlock=z.strictObject({
  rubric:z.string().min(1).max(2000),
  threshold:z.number().min(0).max(1).optional(),
  samples:z.int().min(1).max(5).optional(),
  judges:z.array(z.strictObject({provider:z.string().min(1),model:z.string().min(1).optional()})).min(1).max(4).optional(),
  vote:z.enum(['majority','unanimous','any']).optional(),
  baseline:z.strictObject({run:z.string().min(1),max_score_drop:z.number().min(0).max(1)}).optional(),
  budget:z.strictObject({max_cost_usd:z.number().positive().optional(),timeout_ms:z.int().positive().optional()}).optional(),
});
export type JudgeSpec=z.infer<typeof judgeBlock>;
export type JudgeVote=NonNullable<JudgeSpec['vote']>;

// One tagged union over the three surfaces. The body is already redacted by the caller.
export type JudgeEvidence=
  |{kind:'api';status:number;headers?:Record<string,string>;body:string}
  |{kind:'browser';observation:RuntimeObservation}
  |{kind:'load';status:number;headers?:Record<string,string>;body:string;sampledAt:number};

export const judgeOutcomeCodes=[
  'deterministic_precheck_failed','judge_unavailable','judge_uncertain','judge_refused',
  'budget_exhausted','score_regression','passed','failed',
] as const;
export type JudgeOutcomeCode=typeof judgeOutcomeCodes[number];
