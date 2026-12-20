import {z} from 'zod';

const version={schemaVersion:z.literal('1.0.0')};
/** Allowance fields shared by the CLI plan, the MCP tool and the client reply. */
export const allowanceCode=z.enum(['available','exhausted']);
export const allowanceFreeRemaining=z.int().nonnegative();
export const allowanceResetAt=z.iso.datetime();
export const allowanceAvailable=z.literal(30);
export const freeAllowanceSchemas={
  free_runtime_allowance:{
    input:z.strictObject(version),
    output:z.strictObject({
      ...version,startsTest:z.literal(false),
      code:allowanceCode,freeRemaining:allowanceFreeRemaining,
      remaining:allowanceAvailable,resetAt:allowanceResetAt
    })
  }
};
