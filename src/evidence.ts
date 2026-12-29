import { closeSync,constants,existsSync,fstatSync,openSync,readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { errorSignature, stableLabelCatalogId } from './error-identity.js';
import { redactErrorMessage, redactResultText } from './ldjson.js';
import { redact as hideNamed, redactBytes } from './result-profile.js';
import { evidenceStream,isScopedEvidence,scopedEvidencePath } from './evidence-streams.js';
import { EvidencePublication, type EvidenceFile } from './evidence-publication.js';
import { inferVersion, validate, type BodyAvailability, type BodySide, type ErrorBodyItem } from './schemas/index.js';

export type EvidenceSide = { headers?: Record<string, unknown>; body?: string | Uint8Array | null; original_bytes?: number; body_availability?: BodyAvailability; body_content_type?: string | null };
export type EvidenceSample = Omit<ErrorBodyItem, 'schema_version' | 'role' | 'role_index' | 'request' | 'response'> & {
  request: EvidenceSide & {method: string; url: string | null}; response: EvidenceSide & {status: number | null};
};
export type EvidenceStoreOptions = {
  path:string; runnerId:string; enabled:boolean; maxKeys?:number; maxBytes?:number; onDrop?:(message:string)=>void;
  /** Positive intervals enable coalesced live snapshots. SDK callers may also checkpoint manually. */
  publishIntervalMs?:number;
};
type Snapshot = Omit<ErrorBodyItem, 'role' | 'role_index'>;
type Slot = {first: Snapshot; last: Snapshot; recent: Snapshot[]};
const BODY_CAP = 65536, HEADER_CAP = 16384, URL_CAP = 8192, MESSAGE_CAP = 2048;
const KEY = '(?:password|passwd|secret|token|api[_-]?key|authorization|access[_-]?key|client[_-]?secret|session|cookie|email|phone)';
const sensitive = new RegExp(KEY, 'i');
const replacements: [RegExp, string][] = [
  [new RegExp(`("[^"\\\\]*${KEY}[^"\\\\]*"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?|true|false|null)`, 'gi'), '$1"[REDACTED]"'],
  [new RegExp(`<((?:[\\w-]+:)?[\\w-]*${KEY}[\\w-]*)(\\s[^<>]*)?>(?:<!\\[CDATA\\[(?:(?!<!\\[CDATA\\[|\\]\\]>)[\\s\\S])*\\]\\]>|[^<]*)<\\/\\1>`, 'gi'), '<$1$2>[REDACTED]</$1>'],
  [new RegExp(`(Content-Disposition:[^\\r\\n]*?\\bname="[^"\\r\\n]*${KEY}[^"\\r\\n]*"[^\\r\\n]*\\r?\\n(?:[^\\r\\n]+\\r?\\n){0,8}\\r?\\n)[\\s\\S]*?(?=\\r?\\n--|$)`, 'gi'), '$1[REDACTED]'],
  // This and the ones below look once at each word, from its start: a long word without the sign took minutes otherwise.
  [new RegExp(`(?<![\\w.-])(?=[\\w.-]*${KEY})([\\w.-]+)=[^&\\s"'<>#]*`, 'gi'), '$1=[REDACTED]'],
  [/(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/?#"'<>]+@/gi, '$1[REDACTED]@'],
  [/\b(Bearer|Basic) [\w.~+/-]+=*/gi, '$1 [REDACTED]'],
  // A token that was cut has no second dot.
  [/(?<![\w-])(?=[\w-]*\.)([\w-]*?)\beyJ[\w-]*\.[\w-]*(?:\.[\w-]*)?/g, '$1[REDACTED]'],
  [/(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED]'],
];
// Source-side bounds can end inside a secret value, before the closing quote or XML tag.
const partialJsonSecret = new RegExp(String.raw`("[^"\\]*${KEY}[^"\\]*"\s*:\s*)"(?:[^"\\]|\\[\s\S])*\\?$`, 'i');
const partialXmlSecret = new RegExp(String.raw`<((?:[\w-]+:)?[\w-]*${KEY}[\w-]*)(\s[^<>]*)?>(?:<!\[CDATA\[[\s\S]*|[^<]*)$`, 'i');
// Native readers may supply only a prefix. Walk JSON values without recursion,
// preserving duplicate fields, whitespace and numeric spelling outside secrets.
function jsonValueEnd(text: string, start: number): number {
  let depth = 0, quoted = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') {
        quoted = false;
        if (!depth) return i + 1;
      }
    } else if (ch === '"') quoted = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (!depth) return i;
      if (--depth === 0) return i + 1;
    } else if (!depth && /[,\s]/.test(ch)) return i;
  }
  return text.length;
}
function redactJsonFields(text: string): string {
  const separator = /\s*:\s*/y;
  let kept = 0, cursor = 0, output = '';
  while (cursor < text.length) {
    const quote = text.indexOf('"', cursor);
    if (quote === -1) break;
    cursor = jsonValueEnd(text, quote);
    separator.lastIndex = cursor;
    if (!separator.test(text)) continue;
    let key = text.slice(quote + 1, cursor - 1);
    if (key.includes('\\')) {
      try { key = JSON.parse(text.slice(quote, cursor)); } catch { continue; }
    }
    if (!sensitive.test(key)) continue;
    const start = separator.lastIndex;
    if (start === text.length) break;
    output += text.slice(kept, start) + '"[REDACTED]"';
    kept = cursor = jsonValueEnd(text, start);
  }
  return output + text.slice(kept);
}
/** For a text that was cut: hides a secret field whose end is missing. */
export const redactCutText = (text: string) => text.replace(partialJsonSecret,'$1"[REDACTED]"').replace(partialXmlSecret,'<$1$2>[REDACTED]');
function redact(text: string): string { for (const [pattern, replacement] of replacements) text = text.replace(pattern, replacement); return text; }
export { redact as redactEvidenceText };
/** redact() plus the secrets named in MINIPERF_REDACT_ENV. */
const hide = (text: string) => redact(hideNamed(text));
function cut(buffer: Buffer, cap: number): Buffer {
  if (buffer.length <= cap) return buffer;
  let end = cap;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end);
}
function limit(text: string, cap: number): string { return cut(Buffer.from(text), cap).toString('utf8'); }
function headers(input: Record<string, unknown> | undefined): Record<string,string> {
  const out: Record<string,string> = Object.create(null);
  for (const [key, value] of Object.entries(input ?? {})) {
    if (!key) continue;
    const name = hideNamed(key), val = String(value ?? '');
    const safe = sensitive.test(key) ? '[REDACTED]' : hide(val);
    out[name] = safe;
    if (Buffer.byteLength(JSON.stringify(out)) > HEADER_CAP) { delete out[name]; break; }
  }
  return out;
}
export function boundedEvidenceSide(input: EvidenceSide): BodySide {
  const original = input.body == null ? null : Buffer.from(input.body), data = original && redactBytes(original);
  const length = input.original_bytes ?? original?.length ?? 0;
  if (!Number.isSafeInteger(length) || length < (original?.length ?? 0) || (data === null && length !== 0)) throw new Error('Invalid original evidence body length');
  let binary = !!data && data.subarray(0,8192).some(byte => byte < 9);
  let payload = data;
  if (data) {
    const prefix = data.subarray(0,262144);
    let text: string | undefined;
    try {
      text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(prefix,{stream:length > prefix.length});
    } catch { binary = true; }
    if (text !== undefined) {
      if (length > prefix.length) text = redactCutText(text);
      payload = Buffer.from(redact(redactJsonFields(text)));
    }
  }
  const truncated = length > BODY_CAP || (payload?.length ?? 0) > BODY_CAP;
  const bounded = payload ? (binary ? payload.subarray(0, BODY_CAP) : cut(payload, BODY_CAP)) : null;
  const result: BodySide = { headers: headers(input.headers), body_text: bounded?.length ? bounded.toString(binary ? 'base64' : 'utf8') : null, body_truncated: truncated, body_bytes: length, body_encoding: binary ? 'base64' : 'utf-8', body_content_type: input.body_content_type == null ? null : limit(hide(input.body_content_type), 1024) };
  if (input.body_availability) result.body_availability = input.body_availability;
  else if (data !== null) result.body_availability = data.length ? 'captured' : 'known_empty';
  return result;
}
/** Redacts again on read: a saved file may come from an older or foreign writer. No-op on text this store wrote. */
export function redactStoredItem(item: ErrorBodyItem): ErrorBodyItem {
  const side = <T extends BodySide>(value: T): T => {
    let text = value.body_text;
    if (text !== null && value.body_encoding === 'utf-8') {
      if (value.body_truncated) text = redactCutText(text);
      text = redact(redactJsonFields(text));
    }
    return {...value, headers: headers(value.headers), body_text: text};
  };
  return {...item, response_message: item.response_message === null ? null : redact(item.response_message),
    request: {...side(item.request), url: item.request.url === null ? null : redact(item.request.url)}, response: side(item.response)};
}
/** Legacy null/zero does not establish whether an empty body was observed. */
export function bodyAvailability(value: Pick<BodySide,'body_text'|'body_bytes'> & Partial<Pick<BodySide,'body_availability'>>): BodyAvailability | 'legacy_unknown' {
  return value.body_availability ?? (value.body_text !== null || (value.body_bytes ?? 0) > 0 ? 'captured' : 'legacy_unknown');
}
function validateItem(item: unknown): asserts item is ErrorBodyItem {
  const version = inferVersion('error-body-item', item); const errors = validate('error-body-item', version, item);
  if (errors.length) throw new Error(`Invalid evidence: ${errors.join('; ')}`);
}
function size(slot: Slot): number { return [...new Set([slot.first,slot.last,...slot.recent])].reduce((n,item) => n + Buffer.byteLength(JSON.stringify(item)), 0); }
export function createEvidenceStore(options: EvidenceStoreOptions) {
  const slots = new Map<string,Slot>(); let bytes = 0;
  const stats = { accepted: 0, droppedKeys: 0, droppedBytes: 0, publications:0, publishFailures:0 };
  // Evidence past a cap is lost for good, so say so once per cap instead of silently counting it.
  const warned = new Set<string>();
  const drop = (cap:'key'|'byte') => {
    if (warned.has(cap)) return;
    warned.add(cap);
    const message = cap === 'key' ? 'Failed-request evidence reached its limit of distinct errors; further new errors are not retained.'
      : 'Failed-request evidence reached its size limit; further evidence is not retained.';
    (options.onDrop ?? ((text:string) => process.emitWarning(text)))(message);
  };
  const maxKeys = Math.min(500, Math.max(0, options.maxKeys ?? 500));
  const maxBytes = Math.min(64 * 1024 * 1024, Math.max(0, options.maxBytes ?? 64 * 1024 * 1024));
  function items(): ErrorBodyItem[] {
    return [...slots.values()].flatMap(slot => [
      {...slot.first,role:'first' as const,role_index:0}, {...slot.last,role:'last' as const,role_index:0},
      ...slot.recent.map((sample,index) => ({...sample,role:'last_n' as const,role_index:index})),
    ]);
  }
  const scopedPath = options.enabled ? scopedEvidencePath(options.path) : undefined;
  // A reused SDK artifact stem may still have a sidecar from its previous run.
  const replaceOldSidecar = !!scopedPath && existsSync(scopedPath);
  function snapshots(): EvidenceFile[] {
    const rows = items();
    if (!scopedPath) return [{path:options.path,rows}];
    const historical:ErrorBodyItem[] = [], scoped:ErrorBodyItem[] = [];
    for (const item of rows) (isScopedEvidence(item) ? scoped : historical).push(item);
    const files = [{path:options.path,rows:historical}];
    if (scoped.length || replaceOldSidecar) files.push({path:scopedPath,rows:scoped});
    return files;
  }
  const publisher=options.enabled ? new EvidencePublication(options.path,options.publishIntervalMs??0,snapshots,stats) : undefined;
  return {
    stats,
    record(input: EvidenceSample): 'disabled' | 'accepted' | 'dropped_key_cap' | 'dropped_byte_cap' {
      if (!publisher) return 'disabled';
      publisher.assertOpen();
      for (const [name,value] of [['scenario_id',input.scenario_id],['label_id',input.label_id]] as const) if (redact(value)!==value) throw new Error(`Sensitive data in evidence identity ${name}`);
      const step = typeof input.step_label === 'string' ? hideNamed(input.step_label) : input.step_label;
      if (step !== undefined && (typeof step !== 'string' || redact(step) !== step)) {
        throw new Error('Invalid or sensitive evidence step_label');
      }
      // A receiver recomputes both identities from the stored text, so derive them from that text too.
      const label = input.sample_label === null ? null : hide(input.sample_label);
      const code = redactResultText(hide(input.response_code));
      const message = input.response_message === null ? null : limit(redactErrorMessage(hide(input.response_message)), MESSAGE_CAP);
      // An identity the producer chose itself is kept.
      const catalog = (text: string) => stableLabelCatalogId((text.trim() === 'ALL' ? 'COMBINED' : text.trim()) || 'ERROR');
      const labelId = label !== input.sample_label && input.label_id === catalog(input.sample_label!)
        ? catalog(label!) : input.label_id;
      const errorKey = input.error_key === errorSignature(input.response_code, input.response_message)
        ? errorSignature(code, message) : limit(hide(input.error_key), MESSAGE_CAP);
      const sample: Snapshot = { schema_version:1, scenario_id:input.scenario_id, scenario_ref:redact(input.scenario_ref), executor:redact(input.executor), label_id:labelId, sample_label:label, timestamp:input.timestamp, duration_ms:input.duration_ms, response_code:code, response_message:message, error_key:errorKey, capture_source:redact(input.capture_source),
        ...(input.sample_kind !== undefined && {sample_kind:input.sample_kind}),
        ...(step !== undefined && {step_label:step}),
        request:{...boundedEvidenceSide(input.request),method:redact(input.request.method),url:input.request.url === null ? null : limit(hide(input.request.url), URL_CAP)}, response:{...boundedEvidenceSide(input.response),status:input.response.status} };
      validateItem({...sample,role:'first',role_index:0});
      const key = JSON.stringify([options.runnerId,input.scenario_id,labelId,errorKey,sample.sample_kind ?? 'transaction',sample.step_label ?? '']);
      const existing = slots.get(key);
      if (!existing && slots.size >= maxKeys) { stats.droppedKeys++; drop('key'); return 'dropped_key_cap'; }
      const next = existing ? {first:existing.first,last:sample,recent:[...existing.recent,sample].slice(-5)} : {first:sample,last:sample,recent:[sample]};
      const delta = size(next) - (existing ? size(existing) : 0);
      if (bytes + delta > maxBytes) { stats.droppedBytes++; drop('byte'); return 'dropped_byte_cap'; }
      bytes += delta; slots.set(key,next); stats.accepted++; publisher.changed(); return 'accepted';
    },
    items(): ErrorBodyItem[] {
      // Readers own their projections. The publisher retains the sanitized source rows.
      return items().map(item=>({...item,request:{...item.request,headers:{...item.request.headers}},
        response:{...item.response,headers:{...item.response.headers}}}));
    },
    flush(): void {publisher?.flush();},
    async finish(): Promise<void> {
      await publisher?.finish();
      // The first drop warns once; the final totals say how much evidence was lost.
      if (stats.droppedKeys || stats.droppedBytes)
        (options.onDrop ?? ((text:string) => process.emitWarning(text)))(
          `Failed-request evidence not retained: ${stats.droppedKeys} past the distinct-error limit, ${stats.droppedBytes} past the size limit.`);
    },
  };
}
/** A canonical historical filename opens the complete retained set. A custom SDK filename opens that file. */
export function readEvidence(path: string): ErrorBodyItem[] {
  const stream = evidenceStream(basename(path));
  let remaining = 193*1024*1024;
  function read(file:string, scoped?:boolean):ErrorBodyItem[] {
    const fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > remaining) throw new Error('Evidence exceeds the retained snapshot size limit or is not a regular file');
      remaining -= info.size;
      const parsed: unknown = JSON.parse(readFileSync(fd,'utf8'));
      if (!Array.isArray(parsed)) throw new Error('Invalid evidence: expected an array');
      for (const item of parsed) {
        validateItem(item);
        if (scoped !== undefined && isScopedEvidence(item) !== scoped) throw new Error('Evidence tier conflicts with its snapshot stream');
      }
      return parsed;
    } finally { closeSync(fd); }
  }
  const historical = read(path,stream?.scoped);
  if (!stream || stream.scoped) return historical;
  try { return historical.concat(read(scopedEvidencePath(path)!,true)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return historical;
    throw error;
  }
}
