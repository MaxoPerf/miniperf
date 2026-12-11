// Generated reference assets; schemas in the runtime catalog are authoritative.
const name = (id, version) => id.split('-').map(x => x[0].toUpperCase() + x.slice(1)).join('') + 'V' + version.replaceAll('.', '_');
function ts(s) {
  if (!s || typeof s !== 'object') return 'unknown';
  if ('const' in s) return JSON.stringify(s.const);
  if (s.oneOf) return s.oneOf.map(ts).join(' | ');
  if (!s.type && s.anyOf?.length === 2 && s.anyOf.some(branch => branch.type === 'null')) return s.anyOf.map(ts).join(' | ');
  if (s.enum) return s.enum.map(JSON.stringify).join(' | ');
  if (Array.isArray(s.type)) return s.type.map(type => ts({ ...s, type })).join(' | ');
  if (s.type === 'string') return 'string';
  if (s.type === 'integer' || s.type === 'number') return 'number';
  if (s.type === 'boolean') return 'boolean';
  if (s.type === 'null') return 'null';
  if (s.type === 'array') return `Array<${ts(s.items)}>`;
  if (s.type === 'object') {
    const fields = Object.entries(s.properties ?? {}).map(([key, val]) => `${JSON.stringify(key)}${s.required?.includes(key) ? '' : '?'}: ${ts(val)};`).join(' ');
    const extra = s.additionalProperties === false ? '' : `[key: string]: ${typeof s.additionalProperties === 'object' && !fields ? ts(s.additionalProperties) : 'unknown'};`;
    return `{ ${fields} ${extra} }`;
  }
  return 'unknown';
}
export function renderTypes(catalog) {
  return '// Generated from schemas/catalog.json. Do not edit.\n' + catalog.map(e => `export type ${name(e.id, e.version)} = ${ts(e.schema)};`).join('\n') + '\n';
}
export function renderDocs(catalog) {
  return '# Schema catalog\n\nGenerated from the offline catalog. Versions describe data formats, independent of package releases. Unknown optional fields are tolerated. Config version selection is out of band to preserve legacy keys.\n\n| ID | Version | Owner | SHA-256 | Change |\n| --- | --- | --- | --- | --- |\n' + catalog.map(e => `| ${e.id} | ${e.version} | ${e.owner} | \`${e.digest}\` | ${e.changes} |`).join('\n') + '\n\nNumeric wire discriminators remain numeric; semantic byte limits and per-outcome requirements are checked by the runtime validator. Historical fixture sets under `schemas/fixtures` are synthetic baseline examples, not evidence of released peers.\n';
}
