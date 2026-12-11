import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { evaluateRuntimeAssertion } from '@maxoperf/miniperf';

// A trusted host must independently authorize the authored step and redact this PNG first.
const origin=process.env.ASSERTION_ALLOWED_ORIGIN;
const approvedStepId='assert-cart-ready';
if (!origin || !process.env.SAFE_PNG_PATH) throw new Error('Provide an authorized origin and already-redacted PNG');
const observation={schemaVersion:1,observationId:randomUUID(),pngBase64:(await readFile(process.env.SAFE_PNG_PATH)).toString('base64'),viewport:{width:320,height:240},elements:[]};
const receipt=await evaluateRuntimeAssertion({socketPath:process.env.RUNTIME_ASSERTION_SOCKET,handshake:process.env.RUNTIME_ASSERTION_HANDSHAKE,
  runId:process.env.RUNTIME_RUN_ID,runnerId:process.env.RUNTIME_RUNNER_ID,browserId:process.env.RUNTIME_BROWSER_ID,stepId:process.env.RUNTIME_STEP_ID,
  invocationId:randomUUID(),attemptId:randomUUID(),origin,allowedOrigins:[origin],observation,
  authorize:({stepId,origin:actual})=>stepId===approvedStepId && actual===origin});
console.log(JSON.stringify(receipt));
