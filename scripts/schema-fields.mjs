// Field-level reference for the latest version of every schema: type, requirement, default, allowed values and the
// change history. Generated from schemas/catalog.json; docs/schema-fields.md must equal this output.
const type = s => {
  if (!s || typeof s !== 'object') return 'any';
  if ('const' in s) return '`' + JSON.stringify(s.const) + '`';
  if (s.$ref) return s.$ref.split('/').pop();
  if (s.enum) return s.enum.map(v => '`' + JSON.stringify(v) + '`').join(' or ');
  for (const key of ['oneOf', 'anyOf']) if (s[key]) return s[key].map(type).join(' or ');
  if (Array.isArray(s.type)) return s.type.join(' or ');
  if (s.type === 'array') return 'array of ' + type(s.items);
  return s.type ?? 'any';
};
const cell = text => String(text ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const semver = v => v.split('.').map(Number);
const newer = (a, b) => { const x = semver(a), y = semver(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

const defaults = (node, path = '', out = []) => {
  if (!node || typeof node !== 'object') return out;
  if ('default' in node && path) out.push([path, node.default]);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'default' || key === 'enum' || key === 'const' || key === 'examples') continue;
    if (Array.isArray(value)) value.forEach((item, i) => defaults(item, path + '[' + i + ']', out));
    else if (value && typeof value === 'object') defaults(value, ['properties', '$defs', 'definitions', 'items'].includes(key) && !path ? key : path + '/' + key, out);
  }
  return out;
};

export function renderFields(catalog) {
  const latest = new Map();
  for (const entry of catalog) if (!latest.has(entry.id) || newer(entry.version, latest.get(entry.id).version) > 0) latest.set(entry.id, entry);
  const lines = ['# Schema fields', '',
    'Generated from `schemas/catalog.json` by `node scripts/schema-fields.mjs --write`. Do not edit. Each section covers the newest version of one schema. '
    + 'The change history lists every version, oldest first. See [the schema catalog](schemas.md) for digests and owners.', ''];
  for (const [id, entry] of [...latest].sort(([a], [b]) => a.localeCompare(b))) {
    const schema = entry.schema;
    lines.push('## `' + id + '`', '', 'Version ' + entry.version + ', owner ' + entry.owner + '. '
      + (schema.additionalProperties === false ? 'Unknown fields are rejected.' : 'Extra fields are allowed.'), '');
    const properties = Object.entries(schema.properties ?? {});
    if (properties.length) {
      lines.push('| Field | Type | Required | Default | Notes |', '| --- | --- | --- | --- | --- |');
      for (const [name, raw] of properties) {
        const field = raw && typeof raw === 'object' ? raw : {};
        const notes = [field.description, field.minimum !== undefined && 'minimum ' + field.minimum, field.maximum !== undefined && 'maximum ' + field.maximum,
          field.pattern && 'pattern `' + field.pattern + '`', field.minLength !== undefined && 'min length ' + field.minLength,
          field.maxLength !== undefined && 'max length ' + field.maxLength].filter(Boolean).join('; ');
        lines.push('| `' + name + '` | ' + cell(typeof raw === 'boolean' ? (raw ? 'any' : 'never') : type(field)) + ' | ' + (schema.required?.includes(name) ? 'yes' : 'no') + ' | '
          + ('default' in field ? '`' + cell(JSON.stringify(field.default)) + '`' : 'none') + ' | ' + cell(notes) + ' |');
      }
      lines.push('');
    } else lines.push('This schema has no fixed top-level fields; see `schemas/catalog.json`.', '');
    const nested = defaults(schema).filter(([path]) => !path.startsWith('/properties/') || path.split('/').length > 3);
    if (nested.length) lines.push('Defaults declared anywhere in the schema:', '', ...nested.map(([path, value]) => '- `' + path + '` = `' + JSON.stringify(value) + '`'), '');
    const history = catalog.filter(e => e.id === id).sort((a, b) => newer(a.version, b.version));
    lines.push('Changes:', '', ...history.map(e => '- ' + e.version + ': ' + e.changes.trim()), '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

if (process.argv[1]?.endsWith('schema-fields.mjs')) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const catalog = JSON.parse(readFileSync(new URL('../schemas/catalog.json', import.meta.url), 'utf8'));
  const out = renderFields(catalog);
  if (process.argv.includes('--write')) writeFileSync(new URL('../docs/schema-fields.md', import.meta.url), out);
  else process.stdout.write(out);
}
