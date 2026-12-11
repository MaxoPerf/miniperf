import { createHash } from 'node:crypto';
import { redactProviderText } from './provider.js';
/** Specialized authenticated intent-conversion contract; no generic hosted chat endpoint is assumed. */
export interface HostedIntentRequest {
  origin:string; accountId:string; surface:string; aiSessionId:string; text:string;
  context: {testId:string} | {projectId:string};
}
export function previewHostedIntent(input:HostedIntentRequest) {
  const origin = new URL(input.origin);
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') throw new Error('Hosted origin must be an HTTPS origin');
  if (!input.accountId || !input.surface || !input.aiSessionId || !input.text || input.text.length > 2000) throw new Error('Invalid hosted intent request');
  const context = input.context;
  if (!context || Object.keys(context).length !== 1 || !(('testId' in context && typeof context.testId === 'string' && context.testId) || ('projectId' in context && typeof context.projectId === 'string' && context.projectId))) throw new Error('Hosted intent requires one scoped test or project');
  const request = {endpoint:`${origin.origin}/v1/ai-intent/convert`,accountId:input.accountId,body:{surface:input.surface,aiSessionId:input.aiSessionId,text:redactProviderText(input.text),context}};
  return {request,digest:`sha256:${createHash('sha256').update(JSON.stringify(request)).digest('hex')}`};
}
/** An injected transport enables local contract tests; no credentials or provider fallback are built in. */
export async function sendHostedIntent(input:HostedIntentRequest, approval:{approved:boolean;previewDigest:string;accessToken:string;signal?:AbortSignal;transport?:typeof fetch}):Promise<unknown> {
  const preview=previewHostedIntent(input);
  if (!approval.approved) throw new Error('Hosted request requires explicit approval');
  if (approval.previewDigest !== preview.digest) throw new Error('Hosted request differs from approved preview');
  if (!approval.accessToken) throw new Error('Hosted authentication is required');
  const response=await (approval.transport ?? fetch)(preview.request.endpoint,{method:'POST',headers:{'Content-Type':'application/json','Authorization':`Bearer ${approval.accessToken}`,'X-Account-Id':preview.request.accountId},body:JSON.stringify(preview.request.body),signal:approval.signal,redirect:'error'});
  if (!response.ok) throw new Error(`Hosted intent returned HTTP ${response.status}`);
  const data:unknown = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data) || !('object' in data) || typeof data.object !== 'object' || data.object === null || Array.isArray(data.object)) throw new Error('Invalid hosted response');
  return data;
}
