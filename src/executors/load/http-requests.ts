import {requestLeaves} from './transaction-requests.js';
import { mapping } from '../../plan.js';
type Obj = Record<string, unknown>;
export interface HttpRequest { url:string; method:string; body?:string; headers:Record<string,string>; label:string }

function mergeRequestHeaders(defaults: Obj, overrides: Obj): Record<string, string> {
  const headers = new Map<string, [string, string]>();
  for (const [name, value] of [...Object.entries(defaults), ...Object.entries(overrides)]) {
    if (typeof value !== 'string') throw new Error('Request header values must be strings');
    headers.set(name.toLowerCase(), [name, value]);
  }
  return Object.fromEntries(headers.values());
}

export function parseRequests(scenario: Obj): HttpRequest[] {
  const unsupportedScenario = Object.keys(scenario).filter(k => !['requests', 'default-address', 'headers'].includes(k));
  if (unsupportedScenario.length) throw new Error(`Unsupported generated scenario fields: ${unsupportedScenario.join(', ')}`);
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Generated scenario requires requests');
  return Array.from(requestLeaves(scenario.requests,'k6'),parseHttpRequest(scenario));
}

export function parseHttpRequest(scenario: Obj): (item: unknown, index: number) => HttpRequest {
  const defaultAddress = scenario['default-address'];
  if (defaultAddress !== undefined && (typeof defaultAddress !== 'string' || !URL.canParse(defaultAddress) ||
      !['http:', 'https:'].includes(new URL(defaultAddress).protocol))) {
    throw new Error('Scenario default-address must be an absolute HTTP or HTTPS URL');
  }
  const defaultHeaders = mapping(scenario.headers, 'scenario headers');
  return (item, index) => {
    const request = typeof item === 'string' ? {url:item} : mapping(item, `request ${index}`);
    const unsupported = Object.keys(request).filter(k => !['url','method','body','headers','label'].includes(k));
    if (unsupported.length) throw new Error(`Unsupported generated request fields: ${unsupported.join(', ')}`);
    if (typeof request.url !== 'string') throw new Error('Request URL must be a string');
    const parsed = new URL(request.url, defaultAddress);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Request URL must use HTTP or HTTPS');
    const method = request.method ?? 'GET';
    if (typeof method !== 'string' || !/^[A-Za-z]+$/.test(method)) throw new Error('Invalid request method');
    if (request.body != null && typeof request.body !== 'string') throw new Error('Only string request bodies are supported');
    if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Request label must be a string');
    return {
      url: defaultAddress === undefined ? request.url : parsed.href,
      method: method.toUpperCase(),
      headers: mergeRequestHeaders(defaultHeaders, mapping(request.headers, 'request headers')),
      label: request.label ?? request.url,
      ...(typeof request.body === 'string' && {body:request.body}),
    };
  };
}
