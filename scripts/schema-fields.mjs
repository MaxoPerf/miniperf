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

// Every declared field by path, with what a saved document depends on: its type, whether it is required and its allowed values.
const shape = (node, path = '', out = new Map()) => {
  if (!node || typeof node !== 'object') return out;
  for (const group of ['properties', '$defs'])
    for (const [name, child] of Object.entries(node[group] ?? {})) {
      const at = path + (group === '$defs' ? '#' : path ? '.' : '') + name;
      out.set(at, { type: type(child), required: group === 'properties' && Boolean(node.required?.includes(name)),
        values: child?.enum ?? ('const' in Object(child) ? [child.const] : undefined) });
      shape(child, at, out);
    }
  if (node.items) shape(node.items, path + '[]', out);
  return out;
};

/** What a document written for `before` has to change to satisfy `after`, read from the two schemas. */
export function migration(before, after) {
  const old = shape(before), next = shape(after), steps = [];
  const names = list => list.map(name => '`' + name + '`').join(', ');
  const gone = [...old.keys()].filter(path => !next.has(path));
  // A removed object takes its children with it; name only the object.
  const removed = gone.filter(path => !gone.some(parent => path !== parent && (path.startsWith(parent + '.') || path.startsWith(parent + '[]'))));
  if (removed.length) steps.push('remove or rename ' + names(removed));
  const required = [...next].filter(([path, field]) => field.required && !old.get(path)?.required
    && (old.has(path) || old.has(path.slice(0, path.lastIndexOf('.'))) || !path.includes('.'))).map(([path]) => path);
  if (required.length) steps.push('add ' + names(required));
  const changed = [...next].filter(([path, field]) => {
    const was = old.get(path);
    if (!was) return false;
    if (was.values || field.values) return field.values && !(was.values ?? [null]).every(value => field.values.includes(value));
    return was.type !== field.type;
  }).map(([path]) => path);
  if (changed.length) steps.push('check the value of ' + names(changed));
  return steps.join('; ');
}

export function renderFields(catalog) {
  const latest = new Map();
  for (const entry of catalog) if (!latest.has(entry.id) || newer(entry.version, latest.get(entry.id).version) > 0) latest.set(entry.id, entry);
  const lines = ['# Schema fields', '',
    'Generated from `schemas/catalog.json` by `node scripts/schema-fields.mjs --write`. Do not edit. Each section covers the newest version of one schema. '
    + 'The change history lists every version, oldest first, with the migration from the one before it, computed by comparing the two schemas. See [the schema catalog](schemas.md) for digests and owners.', ''];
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
    lines.push('Changes:', '', ...history.map((e, i) => {
      const line = '- ' + e.version + ': ' + e.changes.trim();
      if (!i) return line;
      const steps = migration(history[i - 1].schema, e.schema);
      return line + ' Migrating from ' + history[i - 1].version + ': ' + (steps ? steps + '.' : 'no declared field was removed, newly required or retyped.');
    }), '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

const groups = { navigation: 'Navigation', interaction: 'Interaction', wait: 'Wait', assertion: 'Assertions', store: 'Store', output: 'Output',
  control: 'Control flow', requests: 'Requests', ai: 'AI' };
// Every field with its path: the fields of a group, of each variant and of one item.
const fieldNames = (fields, prefix = '') => fields.flatMap(field => {
  const path = prefix + field.name;
  const inside = [...field.fields ?? [], ...field.item ?? [], ...(field.variants ?? []).flatMap(variant => variant.fields)];
  return ['`' + path + '` ' + field.label, ...fieldNames(inside.filter(child => child.name !== field.name), path + '.')];
});

/** `page` with its "All steps" section, which ends the page, written from the step catalog. */
export function renderSteps(catalog, page) {
  const lines = ['## All steps', '',
    'Generated from `@maxoperf/miniperf/steps` by `node scripts/schema-fields.mjs --write`. Do not edit. Editors draw their menus and forms from the same list.'];
  for (const [group, title] of Object.entries(groups)) {
    lines.push('', '### ' + title, '', '| Step | Key | Runs in | Fields |', '| --- | --- | --- | --- |');
    for (const step of catalog.filter(entry => entry.group === group))
      lines.push('| ' + step.label + ' | `' + step.key + '` | ' + step.runsIn.join(', ') + ' | '
        + cell(step.form === false ? 'written as YAML' : [...new Set(fieldNames(step.fields))].join(', ') || 'none') + ' |');
  }
  return page.split('\n## All steps\n')[0].trimEnd() + '\n\n' + lines.join('\n') + '\n';
}

if (process.argv[1]?.endsWith('schema-fields.mjs')) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const catalog = JSON.parse(readFileSync(new URL('../schemas/catalog.json', import.meta.url), 'utf8'));
  const out = renderFields(catalog);
  if (process.argv.includes('--write')) {
    writeFileSync(new URL('../docs/schema-fields.md', import.meta.url), out);
    // The step list comes from the built package.
    const { stepCatalog } = await import('../dist/steps/index.js');
    const page = new URL('../site/ref/modules/steps.md', import.meta.url);
    writeFileSync(page, renderSteps(stepCatalog, readFileSync(page, 'utf8')));
  } else process.stdout.write(out);
}
