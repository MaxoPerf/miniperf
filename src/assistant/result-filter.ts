import { z } from 'zod';

// Shared by the assistant CLI, results_explain and read-only result extensions.
export const resultFilter = z.strictObject({
  scenarioId:z.string().optional(), scenarioRef:z.string().optional(),
  executor:z.string().optional(), label:z.string().optional(),
  sampleKind:z.enum(['transaction','step','request']).optional(), stepLabel:z.string().optional(),
  outcome:z.enum(['all','passed','failed_error_code','failed_assertion']).optional(),
  fromMs:z.number().int().optional(), toMs:z.number().int().optional(),
});

export const comparisonOptions = z.strictObject({includeResultComparison:z.boolean().optional()});
