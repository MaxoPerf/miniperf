import { parseStrictJson } from './strict-json.js';

type Payload = { headers?: Record<string, string>; body?: string };

const mediaType =
  /^(?:application\/(?:json|xml|octet-stream|x-www-form-urlencoded|problem\+json)|text\/(?:plain|html|xml|csv)|\*\/\*)(?:\s*;\s*(?:charset=utf-8|q=[01](?:\.\d{1,3})?))*$/i;

// An endpoint can echo input under another name or on a later request. Build
// one set per plan, leaving ordinary short literals available to assertions.
export function requestEchoes(steps: readonly Payload[], limit: number, secrets: readonly string[] = []) {
  const values = new Set<string>();
  function add(value: string) {
    if (typeof value !== 'string' || value.length > 32768) throw Error('Invalid API echo protection value');
    if (value) values.add(value);
    if (values.size > limit) throw Error('API echo protection limit exceeded');
  }
  if (!Array.isArray(secrets)) throw Error('Invalid API secrets');
  for (const secret of secrets) add(secret);
  function collect(value: unknown, wire?: string) {
    if (typeof value === 'string') {
      const literal = value.trim();
      if (literal.length < 12) return;
      add(literal);
      // A server can echo an escaped body verbatim instead of its decoded fields.
      if (wire && !wire.includes(literal)) add(wire);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) collect(child, wire);
    }
  }
  for (const { headers, body } of steps) {
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (/^(?:accept|content-type)$/i.test(name) && value.split(',').every((type) => mediaType.test(type.trim())))
        continue;
      collect(value);
    }
    if (!body) continue;
    if (!/^\s*[\[{"]/.test(body)) {
      collect(body);
      continue;
    }
    let decoded: unknown;
    try {
      decoded = parseStrictJson(body);
    } catch {
      // A plain text body can begin with a brace. Do not treat duplicate keys
      // or over-deep, syntactically valid JSON as opaque text.
      try {
        JSON.parse(body);
      } catch {
        collect(body);
        continue;
      }
      throw Error('Cannot safely inspect API request JSON');
    }
    collect(decoded, body);
  }
  return values;
}
