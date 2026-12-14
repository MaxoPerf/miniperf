import {z} from 'zod';

const version={schemaVersion:z.literal('1.0.0')};
export const freeAllowanceSchemas={
  free_runtime_allowance:{
    input:z.strictObject(version),
    output:z.strictObject({
      ...version,startsTest:z.literal(false),
      code:z.enum(['available','exhausted']),freeRemaining:z.int().nonnegative(),
      remaining:z.literal(30),resetAt:z.iso.datetime()
    })
  }
};
