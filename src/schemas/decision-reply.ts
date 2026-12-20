import {z} from 'zod';

export const decisionReplySchema=z.strictObject({
  schemaVersion:z.literal(3),kind:z.literal('decision'),
  observationId:z.string().min(1).max(64),value:z.union([z.boolean(),z.string().min(1)])
});
