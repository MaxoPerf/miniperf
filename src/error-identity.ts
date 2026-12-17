import { createHash } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
/** Compatible opaque label identifier used by existing result catalogs. */
export function stableLabelCatalogId(label: string): string {
  return 'lbl-' + createHash('sha256').update(['maxoperf-entity-id', 'v1', 'label', label].join('\0')).digest('hex').slice(0, 10);
}
const secret = '(?:password|passwd|secret|token|api[_-]?key|authorization|access[_-]?key|client[_-]?secret|session|cookie)';
const xml = new RegExp(`<((?:[\\w-]+:)?[\\w-]*${secret}[\\w-]*)(\\s[^<>]*)?>(?:<!\\[CDATA\\[(?:(?!<!\\[CDATA\\[|\\]\\]>)[\\s\\S])*\\]\\]>|[^<]*)<\\/\\1>`, 'gi');
const unfinishedXml = new RegExp(`<((?:[\\w-]+:)?[\\w-]*${secret}[\\w-]*)(\\s[^<>]*)?>(?:<!\\[CDATA\\[[\\s\\S]*|[^<]*)$`, 'i');
const secretPair = new RegExp(`\\b(\\w*${secret}\\w*)=\\S+`, 'gi');
function cut(value: string, n: number): string {
  if (value.length <= n) return value;
  const part = value.slice(0, n), last = part.charCodeAt(part.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? part.slice(0, -1) : part;
}
/** Normalize engine error text for stable grouping, using the existing wire contract. */
export function errorSignature(code: string | null | undefined, message: string | null | undefined): string {
  const plain = (message ?? '').replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\[(?:\d{1,3}(?:;\d{1,3})*)?m(?!\])/g, '');
  let value = cut(plain, 1024);
  if (plain.length > 1024) value = value.replace(/\S+$/, '');
  value = value.replace(xml, '<$1$2><redacted></$1>').replace(unfinishedXml, '<$1$2><redacted>');
  value = value.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  value = value.replace(/(?<!\/\/[^\s/]*)[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>');
  value = value.replace(/\b([a-z][a-z0-9+.-]*):\/\/([^\s/?#'"]*@)?([^\s/?#'"]+)([^\s?#'"]*)(\?[^\s'"]*)?/gi, (_all, scheme: string, credentials: string | undefined, host: string, path: string, query: string | undefined) => `${scheme}://${credentials ? '<redacted>@' : ''}${host}${path ? '/<path>' : ''}${query ? '?<query>' : ''}`);
  value = value.replace(/\?[^\s'"]+/g, '?<query>').replace(/'[^'\n]*'/g, "'<str>'").replace(/"[^"\n]*"/g, '"<str>"');
  value = value.replace(/\b0x[0-9a-f]{4,}\b/gi, '<addr>').replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<hex>');
  value = value.replace(/(for url: )\/\S*/g, '$1/<path>').replace(secretPair, '$1=<redacted>').replace(/\b(Bearer|Basic) \S+/gi, '$1 <redacted>').replace(/\beyJ[\w-]*\.[\w-]*\.[\w-]*/g, '<jwt>');
  value = value.replace(/(\[step \d+)|\bfound (\d{3})\b|(?<![A-Za-z])\d+(?:\.\d+)?/g, (text: string, step: string | undefined, found: string | undefined) => step || found ? text : text.replace('.', '').length >= 2 ? '<n>' : text);
  value = cut(value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(), 180);
  return cut(`${(code ?? '').trim() || '-'} ${value}`.trimEnd(), 200);
}

/** HTTP/2 and HTTP/3 carry no reason phrase; keep error rows and sample signatures aligned ("404 Not Found"). */
export function reasonPhrase(code: string | number | null | undefined, message?: string | null): string {
  if (message) return message;
  const status = Number(code ?? '');
  if (code === '' || code == null || !Number.isInteger(status)) return '';
  return status === 0 ? 'Transport error' : status >= 400 && status <= 599 ? STATUS_CODES[status] ?? '' : '';
}
