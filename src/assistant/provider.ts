import { createHash } from 'node:crypto';

/** Adapters shared with compile and runtime. Without one, the request is OpenAI-compatible chat. */
export const assistantAdapters = ['anthropic','codex','claude','agy','cursor'] as const;
export interface ProviderOptions {
  /** An installed agent takes no endpoint, and an empty model selects its own default. */
  adapter?: typeof assistantAdapters[number];
  mode: 'local' | 'byo' | 'hosted'; endpoint: string; model: string; prompt: string;
  /** Explicitly supplied context only; files and evidence are never gathered automatically. */
  context?: string;
}
export interface ProviderApproval { approved: boolean; previewDigest: string; apiKey?: string; signal?: AbortSignal; timeoutMs?: number; onText?: (text:string)=>void }
const MAX_INPUT = 65_536;
export function redactProviderText(text:string): string {
  return text.replace(/(^|\n)([^\n:]*?(?:password|passwd|secret|token|authorization|cookie|api[_-]?key|signature)[^\n:]*:)\s*[^\n]*/gi,'$1$2 [REDACTED]')
    .replace(/(["']?(?<![\w.-])[\w.-]*(?:password|passwd|secret|token|authorization|cookie|api[_-]?key|signature)[\w.-]*["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,;&}"']+)/gi,'$1[REDACTED]')
    .replace(/\bhttps?:\/\/[^\s"']+/gi,'[URL]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi,'[REDACTED]');
}
export function providerEndpoint(options:Pick<ProviderOptions,'endpoint'|'mode'>) {
  if (options.mode === 'hosted') throw new Error('Hosted provider is unavailable for generic chat. See miniperf assistant hosted --help');
  if (options.mode !== 'local' && options.mode !== 'byo') throw new Error('Unknown provider mode');
  const url = new URL(options.endpoint);
  if (url.username || url.password || url.search || url.hash) throw new Error('Provider endpoint cannot contain credentials, query, or fragment');
  if (options.mode === 'local') {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid provider endpoint');
    if (!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('Local endpoint must be loopback');
  } else if (url.protocol !== 'https:') throw new Error('BYO endpoint must use HTTPS');
  return url;
}
function prepare(options:ProviderOptions) {
  const {adapter,model} = options;
  const agent = adapter !== undefined && adapter !== 'anthropic';
  if (adapter !== undefined && !assistantAdapters.includes(adapter)) throw new Error('Unknown assistant provider');
  if (agent && options.endpoint) throw new Error(`Provider ${adapter} uses its installed CLI and takes no endpoint`);
  const url = agent ? undefined : providerEndpoint(options);
  if ((!agent && !model) || model.length > 200 || !options.prompt || Buffer.byteLength(options.prompt) + Buffer.byteLength(options.context ?? '') > MAX_INPUT) throw new Error('Invalid provider input');
  const content = redactProviderText(options.prompt) + (options.context ? `\n\nApproved context:\n${redactProviderText(options.context)}` : '');
  const messages = [{role:'user',content}];
  if (agent) return {adapter,...(model && {model}),messages,stream:false};
  if (adapter) return {adapter,mode:options.mode,endpoint:url!.href,model,messages,stream:false};
  const endpoint = `${url!.href.replace(/\/$/,'')}/chat/completions`;
  return {mode:options.mode,endpoint,model,messages,stream:true};
}
export function previewProviderRequest(options:ProviderOptions) {
  const request = prepare(options);
  return {request, digest:`sha256:${createHash('sha256').update(JSON.stringify(request)).digest('hex')}`};
}
async function adapterReply(adapter:typeof assistantAdapters[number], request:ReturnType<typeof prepare>, approval:ProviderApproval, signal:AbortSignal) {
  const {askAgentText,messagesText} = await import('../journey/provider.js');
  const content = request.messages[0]!.content, {apiKey} = approval;
  const model = 'model' in request ? request.model : undefined;
  let text:string;
  if (adapter === 'anthropic') {
    if (!apiKey) throw new Error('Provider anthropic requires --api-key-env');
    text = await messagesText(new URL((request as {endpoint:string}).endpoint),{model,apiKey},signal,undefined,content);
  } else text = await askAgentText(adapter,{model,apiKey,signal},content);
  if (!text.trim()) throw new Error('Provider returned no answer');
  if (text.length > MAX_INPUT) throw new Error('Provider response exceeds limit');
  if (apiKey && text.includes(apiKey)) throw new Error('Provider response contains the credential');
  approval.onText?.(text);
  return {text};
}
export async function sendProviderRequest(options:ProviderOptions, approval:ProviderApproval): Promise<{text:string}> {
  const preview = previewProviderRequest(options);
  if (!approval.approved) throw new Error('Provider request requires explicit approval');
  if (approval.previewDigest !== preview.digest) throw new Error('Provider request differs from approved preview');
  // Agent CLIs start slowly, so adapters get the compiler's deadline.
  const timeout = AbortSignal.timeout(approval.timeoutMs ?? (options.adapter ? 60_000 : 30_000));
  const signal = approval.signal ? AbortSignal.any([approval.signal,timeout]) : timeout;
  if (options.adapter) return adapterReply(options.adapter,preview.request,approval,signal);
  const {endpoint,mode:_mode,...body} = preview.request as {mode:string;endpoint:string};
  const response = await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',...(approval.apiKey ? {authorization:`Bearer ${approval.apiKey}`} : {})},body:JSON.stringify(body),signal,redirect:'error'});
  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) throw new Error('Provider did not return an event stream');
  const decoder = new TextDecoder(); let buffer = '', result = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk,{stream:true});
    if (buffer.length > MAX_INPUT) throw new Error('Provider event exceeds limit');
    const events = buffer.split(/\r?\n\r?\n/); buffer = events.pop() ?? '';
    for (const event of events) {
      const data = event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      // End the stream at the protocol boundary, even if the server keeps writing.
      if (data === '[DONE]') return {text:result};
      let parsed: {choices?:{delta?:{content?:unknown}}[]};
      try { parsed = JSON.parse(data); } catch { throw new Error('Invalid provider event'); }
      const content = parsed.choices?.[0]?.delta?.content;
      if (typeof content === 'string') {
        result += content;
        if (result.length > MAX_INPUT) throw new Error('Provider response exceeds limit');
        approval.onText?.(content);
      }
    }
  }
  throw new Error('Provider stream ended without completion');
}
