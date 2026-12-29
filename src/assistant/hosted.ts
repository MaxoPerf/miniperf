import {fetch} from '../fetch.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { redactProviderText } from './provider.js';

export interface HostedIntentRequest {
  origin: string;
  accountId: string;
  tokenEnv?: string;
  surface: string;
  aiSessionId: string;
  text: string;
  context: {testId: string} | {projectId: string};
}

export type HostedDiagnosis = {origin: string; runId: string; tokenEnv?: string} | {origin: string; shareToken: string};
interface Approval {
  approved: boolean;
  previewDigest: string;
  accessToken?: string;
  signal?: AbortSignal;
  transport?: typeof fetch;
}

const testOrProject = ['http-builder.request', 'http-builder.requests', 'load-profile.section', 'failure-criteria.section', 'browser-steps.classify'];
const testOnly = ['schedule.cron', 'browser-steps.resolve-line'];
export const hostedAuthorSurfaces = [...testOrProject, ...testOnly];
const runId = z.string().regex(/^run-[0-9a-f]{10}$/);
const dateTime = z.iso.datetime({offset:true});
const count = z.number().int().nonnegative();
const strings = z.array(z.string());
const usage = z.object({inputTokens:count, outputTokens:count, cacheHitTokens:count.optional(), cacheMissTokens:count.optional()});
const intentResult = z.object({
  surface:z.string(), aiSessionId:z.string(), object:z.record(z.string(),z.unknown()),
  sourceText:z.object({text:z.string(), guidance:strings.optional(), edited:z.boolean().optional()}),
  warnings:strings, usage, latencyMs:count,
});
// Return the documented diagnosis fields needed to explain a run, excluding raw logs and evidence.
const diagnosisResult = z.object({
  runId, scope:z.literal('run'), runStatus:z.string(), live:z.boolean(), varioParentRunId:runId.nullable(),
  ai:z.object({state:z.enum(['ready','analyzing','unavailable','disabled','not_available']), reason:z.string().nullable(), model:z.string(), lastAnalyzedAt:dateTime.nullable()}),
  verdict:z.object({headline:z.string(), summary:z.string(), topActions:strings, generatedAt:dateTime, final:z.boolean()}).nullable(),
  totals:z.object({errors:count, entries:count, analyzed:count, analysisCap:count, truncated:z.boolean()}),
  timelineBucketSeconds:z.number().positive(),
  buckets:z.array(z.object({id:z.string(), label:z.string(), count, share:z.number(), entries:z.array(z.object({
    key:z.string(), title:z.string(), count, countUnit:z.string(), firstSeenAt:dateTime.nullable(), lastSeenAt:dateTime.nullable(),
    analysis:z.object({state:z.enum(['ready','pending','failed','skipped','disabled','unavailable']),
      pass:z.enum(['live','final']).nullable(), why:z.string().nullable(), fix:strings, confidence:z.enum(['high','medium','low']).nullable(),
      analyzedAt:dateTime.nullable(), failureCode:z.string().nullable()}),
  }))})),
});

function httpsOrigin(value: string) {
  let origin: URL;
  try { origin = new URL(value); } catch { throw new Error('Hosted origin must be an HTTPS origin'); }
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') throw new Error('Hosted origin must be an HTTPS origin');
  return origin.origin;
}

function bearerSource(name?: string) {
  if (name === undefined) return {};
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid bearer token environment name');
  return {bearerTokenEnv:name};
}

const validCredential = /^[\x21-\x7e]+$/;
function preview<T>(request: T, credential?: string, bindCredential = false) {
  const serialized = JSON.stringify(request);
  if (credential !== undefined) {
    if (!validCredential.test(credential)) throw new Error('Hosted authentication is required');
    if (serialized.includes(credential) || serialized.includes(JSON.stringify(credential).slice(1,-1)))
      throw new Error('Hosted preview contains the selected credential');
  }
  // Only a share token selects the report and must be bound to the digest.
  const digest = createHash('sha256').update(serialized).update(bindCredential && credential ? credential : '').digest('hex');
  return {request, digest:`sha256:${digest}`};
}

export function previewHostedIntent(input: HostedIntentRequest, accessToken?: string) {
  const context = input.context;
  if (!hostedAuthorSurfaces.includes(input.surface)) throw new Error('Unsupported hosted author surface');
  if (!/^acn-[0-9a-f]{10}$/.test(input.accountId) || !z.uuid().safeParse(input.aiSessionId).success) throw new Error('Invalid hosted account or session ID');
  if (!context || Object.keys(context).length !== 1 || !(('testId' in context && /^tst-[0-9a-f]{10}$/.test(context.testId))
    || ('projectId' in context && /^prj-[0-9a-f]{10}$/.test(context.projectId) && testOrProject.includes(input.surface)))) throw new Error('Invalid test or project anchor for hosted surface');
  if (!input.text.trim() || input.text.trim().length > 2000) throw new Error('Hosted prompt must contain 1 to 2000 characters');
  return preview({method:'POST' as const, endpoint:`${httpsOrigin(input.origin)}/v1/ai-intent/convert`, accountId:input.accountId, ...bearerSource(input.tokenEnv),
    body:{surface:input.surface, aiSessionId:input.aiSessionId, text:redactProviderText(input.text.trim()), context}}, accessToken);
}

export function previewHostedDiagnosis(input: HostedDiagnosis, accessToken?: string) {
  const origin = httpsOrigin(input.origin);
  if ('shareToken' in input) {
    const shareId = /^mprs_(rsl-[0-9a-f]{10})_[A-Za-z0-9_-]{16,}$/.exec(input.shareToken)?.[1];
    if (!shareId) throw new Error('Invalid run share token');
    return preview({method:'GET' as const, endpoint:`${origin}/v1/public/runs/{share-token}/root-cause`, shareId,
      effect:'Reads the shared report. This route never requests analysis.'}, input.shareToken, true);
  }
  if (!runId.safeParse(input.runId).success) throw new Error('Invalid hosted run ID');
  return preview({method:'GET' as const, endpoint:`${origin}/v1/runs/${input.runId}/root-cause`, ...bearerSource(input.tokenEnv),
    effect:'Opening a finished run can request background analysis under its account preferences.'}, accessToken);
}

export class HostedResponseError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`Hosted request returned HTTP ${status}${code ? ' (' + code + ')' : ''}`);
  }
}

async function responseText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Hosted response exceeds size limit');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
}

async function requestJson(endpoint: string, init: RequestInit, digest: string, approval: Approval, credential: string) {
  if (!approval.approved) throw new Error('Hosted request requires explicit approval');
  if (approval.previewDigest !== digest) throw new Error('Hosted request differs from approved preview');
  if (!validCredential.test(credential)) throw new Error('Hosted authentication is required');
  const timeout = AbortSignal.timeout(90_000);
  const signal = approval.signal ? AbortSignal.any([approval.signal, timeout]) : timeout;
  let response: Response;
  let raw: string;
  try {
    signal.throwIfAborted();
    response = await (approval.transport ?? fetch)(endpoint,{...init, signal, redirect:'error'});
    raw = await responseText(response);
  } catch {
    if (signal.aborted) throw new Error('Hosted request interrupted or timed out. A dispatched request may have reached the server.');
    throw new Error('Hosted request failed');
  }
  let data: unknown;
  try { data = JSON.parse(raw); } catch { /* Status still identifies a non-JSON rejection. */ }
  if (!response.ok) {
    const code = z.object({code:z.string().regex(/^(AI_INTENT_[A-Z_]{1,60}|AI_QUOTA_EXCEEDED|AI_UNAVAILABLE|ROOT_CAUSE_UNSUPPORTED_RUN|FORBIDDEN|UNAUTHORIZED|NOT_FOUND|TOO_MANY_REQUESTS)$/)}).safeParse(data);
    throw new HostedResponseError(response.status,code.success && !code.data.code.includes(credential) ? code.data.code : undefined);
  }
  if (data === undefined || JSON.stringify(data).includes(JSON.stringify(credential).slice(1,-1))) throw new Error('Invalid hosted response');
  return data;
}

export async function sendHostedIntent(input: HostedIntentRequest, approval: Approval) {
  const {request, digest} = previewHostedIntent(input,approval.accessToken);
  const token = approval.accessToken ?? '';
  const data = await requestJson(request.endpoint,{method:request.method,headers:{
    'Content-Type':'application/json', Authorization:`Bearer ${token}`, 'X-Account-Id':request.accountId,
  },body:JSON.stringify(request.body)},digest,approval,token);
  const result = intentResult.safeParse(data);
  if (!result.success || result.data.surface !== request.body.surface || result.data.aiSessionId !== request.body.aiSessionId) throw new Error('Invalid hosted intent response');
  return result.data;
}

export async function readHostedDiagnosis(input: HostedDiagnosis, approval: Approval) {
  const {request, digest} = previewHostedDiagnosis(input,approval.accessToken);
  const shared = 'shareToken' in input;
  const token = shared ? input.shareToken : approval.accessToken ?? '';
  const endpoint = shared ? request.endpoint.replace('{share-token}',encodeURIComponent(token)) : request.endpoint;
  const headers: Record<string,string> = shared ? {} : {Authorization:`Bearer ${token}`};
  const data = await requestJson(endpoint,{method:'GET',headers},digest,approval,token);
  const result = diagnosisResult.safeParse(data);
  if (!result.success || (!shared && result.data.runId !== input.runId)) throw new Error('Invalid hosted diagnosis response');
  return result.data;
}
