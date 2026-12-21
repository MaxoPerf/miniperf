import { types } from 'node:util';
import { redactProviderText } from '../assistant/provider.js';
import { redactEvidenceText } from '../evidence.js';
import { aiJson } from './ai-json.js';
import { parseStrictJson } from './strict-json.js';

type Payload = { headers?: Record<string, string>; body?: string };
const maxBytes = 32768;
const reserved =
  /^(?:host|connection|keep-alive|content-length|content-encoding|transfer-encoding|accept-encoding|upgrade|expect|te|trailer|origin|referer|forwarded|via|x-real-ip|x-original-url|x-rewrite-url|x-(?:http-)?method(?:-override)?|proxy-.*|sec-.*|x-forwarded-.*)$/i;
export const privateField =
  /password|passwd|passcode|secret|token|authorization|cookie|credential|(?:api|private|access)[-_ ]?key|session|signature|email|phone|(?:^|[-_ ])(?:auth|pwd|key|csrf|xsrf|jwt)(?:$|[-_ ])/i;
const credential = /\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:bearer|basic)\s+\S+|\beyJ[\w-]*\.[\w-]*\.[\w-]*|https?:\/\/[^\s/]*@|\b(?:password|passwd|passcode|token|authorization|secret|api[-_ ]?key|cookie)\s*[:=]/i;

function invalid(where: string): never {
  throw Error(where + ' requires public literal values without credentials, expressions or transport overrides');
}

export function validateApiLiteral(value: string, where: string) {
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value) ||
    /[$#]\{/.test(value) ||
    credential.test(value) ||
    redactProviderText(redactEvidenceText(value)) !== value
  )
    invalid(where);
}

function field(obj: object, key: string, where: string): unknown {
  if (!obj || typeof obj !== 'object' || types.isProxy(obj)) invalid(where);
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  if (!desc) return undefined;
  if (!desc.enumerable || !('value' in desc)) invalid(where);
  return desc.value;
}

function applyHeaders(
  target: Map<string, string>,
  headers: unknown,
  where: string,
  scope: 'default' | 'request' | 'sdk',
) {
  if (headers === undefined) return;
  if (
    !headers ||
    typeof headers !== 'object' ||
    types.isProxy(headers) ||
    Array.isArray(headers) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(headers))
  )
    invalid(where);
  const keys = Reflect.ownKeys(headers);
  if (keys.length > 128) invalid(where);
  const seen = new Set<string>();
  let budget = maxBytes;
  for (const name of keys) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name) || name.length > 128) invalid(where);
    const key = name.toLowerCase();
    if (
      seen.has(key) ||
      Object.hasOwn(Object.prototype, key) ||
      key === 'prototype' ||
      reserved.test(key.replaceAll('_', '-')) ||
      privateField.test(key)
    )
      invalid(where);
    seen.add(key);
    validateApiLiteral(key, where);
    const raw = field(headers, name, where);
    if (raw === null && scope !== 'sdk') {
      target.delete(key);
      continue;
    }
    if (typeof raw !== 'string' && !(scope === 'request' && (typeof raw === 'boolean' || Number.isFinite(raw))))
      invalid(where);
    const value = String(raw);
    budget -= key.length + value.length;
    if (budget < 0 || !value || value.trim() !== value || /[^\x20-\x7e]/.test(value)) invalid(where);
    validateApiLiteral(value, where);
    target.set(key, value);
  }
}

export function validateNativeHeaders(headers: unknown, where: string): void {
  applyHeaders(new Map(), headers, where, 'default');
}

// aiJson checks structure and accessors before serialization. Use the original
// insertion order for wire bytes, not its sorted AI-facing representation.
function jsonBody(value: unknown, where: string) {
  try {
    aiJson(value, new Set(), maxBytes);
    return JSON.stringify(value, (key, v: unknown) => {
      if (privateField.test(key) || (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)))
        invalid(where);
      validateApiLiteral(key, where);
      if (typeof v === 'string') validateApiLiteral(v, where);
      return v;
    });
  } catch {
    invalid(where);
  }
}

function checkText(body: unknown, where: string): asserts body is string {
  if (typeof body !== 'string' || Buffer.byteLength(body) > maxBytes)
    throw Error(where + ' requires a UTF-8 string of at most 32 KiB');
  validateApiLiteral(body, where);
  // A raw body can still be JSON. Check escaped names and values as well.
  if (/^\s*[\[{"]/.test(body)) {
    let parsed;
    try {
      parsed = parseStrictJson(body);
    } catch {
      // Ordinary text may begin with a brace or quote. A valid document
      // rejected by the strict parser contains ambiguous or excessive data.
      try {
        JSON.parse(body);
      } catch {
        return;
      }
      invalid(where);
    }
    jsonBody(parsed, where);
  }
}

function build(
  method: string,
  spec: Record<string, unknown>,
  where: string,
  defaults: unknown[],
  sdk: boolean,
): Payload {
  const headers = new Map<string, string>();
  for (const source of defaults) applyHeaders(headers, source, where + '.headers', 'default');
  applyHeaders(headers, field(spec, 'headers', where), where + '.headers', sdk ? 'sdk' : 'request');
  const raw = field(spec, 'body', where),
    json = field(spec, 'json', where);
  let body: string | undefined;
  if (raw !== undefined || json !== undefined) {
    if (typeof method !== 'string' || !/^(POST|PUT|PATCH|DELETE)$/i.test(method))
      throw Error(where + ' does not allow a GET body or json');
    if (json !== undefined && (sdk || raw !== undefined)) throw Error(where + ' requires one of body or json');
    if (json !== undefined) body = jsonBody(json, where + '.json');
    else {
      checkText(raw, where + '.body');
      body = raw;
    }
    if (!headers.has('content-type'))
      headers.set('content-type', json !== undefined ? 'application/json' : 'text/plain;charset=UTF-8');
  }
  let budget = maxBytes;
  for (const [name, value] of headers) budget -= name.length + value.length;
  if (headers.size > 128 || budget < 0) invalid(where + '.headers');
  return { ...(headers.size && { headers: Object.fromEntries(headers) }), ...(body !== undefined && { body }) };
}

export function nativePayload(
  method: string,
  spec: Record<string, unknown>,
  where: string,
  ...defaults: unknown[]
): Payload {
  return build(method, spec, where, defaults, false);
}

export function validateNativePayload(step: {
  method: string;
  headers?: Record<string, string>;
  body?: string;
}): Payload {
  const method = field(step, 'method', 'request');
  if (typeof method !== 'string') invalid('request');
  return build(method, step, 'request', [], true);
}

/** The multipart body of a reviewed `upload`. Field, filename and type are already restricted by the plan. */
export function multipartUpload({field,filename,contentType,content}:{field:string;filename:string;contentType:string;content?:string}){
  // Text bodies only: a binary part would be corrupted by string handling, so refuse it.
  if(content===undefined)throw Error('Binary upload is not emitted for this engine');
  let boundary = 'miniperf-upload';
  while (content.includes(boundary)) boundary += '-x';
  return {
    contentType: 'multipart/form-data; boundary=' + boundary,
    body: '--' + boundary + '\r\nContent-Disposition: form-data; name="' + field + '"; filename="' + filename +
      '"\r\nContent-Type: ' + contentType + '\r\n\r\n' + content + '\r\n--' + boundary + '--\r\n',
  };
}
