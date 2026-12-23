// Generated reference assets; schemas in the runtime catalog are authoritative.
const name = (id, version) => id.split('-').map(x => x[0].toUpperCase() + x.slice(1)).join('') + 'V' + version.replaceAll('.', '_');
function ts(s, namespace = '') {
  const child = item => ts(item, namespace);
  if (!s || typeof s !== 'object') return 'unknown';
  if (s.if && s.then && s.else && !s.type && !s.anyOf) return child(s.then) + ' | ' + child(s.else);
  if ('const' in s) return JSON.stringify(s.const);
  if (namespace && s.$ref?.startsWith('#/$defs/')) return namespace + '_' + s.$ref.slice(8);
  if (namespace && !s.type && s.anyOf) return s.anyOf.map(child).join(' | ');
  if (namespace && s.prefixItems) return '[' + s.prefixItems.map(child).join(', ') + ']';
  if (s.oneOf && !(namespace && s.type)) return s.oneOf.map(child).join(' | ');
  if (!s.type && s.anyOf?.length === 2 && s.anyOf.some(branch => branch.type === 'null')) return s.anyOf.map(child).join(' | ');
  if (!s.type && s.anyOf?.every(branch => 'const' in branch)) return s.anyOf.map(child).join(' | ');
  if (s.enum) return s.enum.map(JSON.stringify).join(' | ');
  if (Array.isArray(s.type)) return s.type.map(type => child({ ...s, type })).join(' | ');
  if (s.type === 'string') return 'string';
  if (s.type === 'integer' || s.type === 'number') return 'number';
  if (s.type === 'boolean') return 'boolean';
  if (s.type === 'null') return 'null';
  if (s.type === 'array') return `Array<${child(s.items)}>`;
  if (s.type === 'object') {
    const fields = Object.entries(s.properties ?? {}).map(([key, val]) => `${JSON.stringify(key)}${s.required?.includes(key) ? '' : '?'}: ${child(val)};`).join(' ');
    const extra = s.additionalProperties === false ? '' : `[key: string]: ${typeof s.additionalProperties === 'object' && !fields ? child(s.additionalProperties) : 'unknown'};`;
    return `{ ${fields} ${extra} }`;
  }
  return 'unknown';
}
export function renderTypes(catalog) {
  return '// Generated from schemas/catalog.json. Do not edit.\n' + catalog.map(e => {
    const type = name(e.id, e.version);
    const namespace = e.id.startsWith('journey-') || e.id === 'cloud-review-file' ? type : '';
    const defs = namespace ? Object.entries(e.schema.$defs ?? {}).map(([key, schema]) =>
      `type ${type}_${key} = ${ts(schema, namespace)};\n`).join('') : '';
    return defs + `export type ${type} = ${ts(e.schema, namespace)};`;
  }).join('\n') + '\n';
}
export function renderDocs(catalog) {
  return '# Schema catalog\n\nGenerated from the offline catalog. Versions describe data formats, independent of package releases. Each schema defines where extra fields are allowed. [Configure an offline YAML editor](journeys.md#configure-an-offline-yaml-editor) for native journeys. Config version selection is out of band to preserve legacy keys.\n\n| ID | Version | Owner | SHA-256 | Change |\n| --- | --- | --- | --- | --- |\n' + catalog.map(e => `| ${e.id} | ${e.version} | ${e.owner} | \`${e.digest}\` | ${e.changes} |`).join('\n') + '\n\nNumeric wire discriminators remain numeric; semantic byte limits and per-outcome requirements are checked by the runtime validator. Historical fixture sets under `schemas/fixtures` are synthetic baseline examples, not evidence of released peers.\n\n## Contracts outside this catalog\n\n- YAML tool and hook declarations belong to `journey-project`. The JavaScript function interface of tools, hooks and plugins is versioned by the SDK package. Its changelog (`packages/sdk/CHANGELOG.md`) records tool ABI, contribution and plugin-author guidance changes per SDK version, and `packages/sdk/test/abi.test.mjs` freezes the exports and members against `packages/sdk/test/abi-0.1.0.json`.\n- The remote executor bridge keeps the wire protocol of the peers it talks to. Those peers own its version.\n- Messages between MiniPerf and the runtime code it generates ship in one package and are never stored.\n- MCP cloud review and transfer are covered by the `mcp-cloud-*` schemas. The review file saved by the CLI is `cloud-review-file`; `cloud run`, `status` and `cancel` refuse any other `schemaVersion`.\n- Result import reads `result-manifest`, `portable-capture` and `source-verdict`. Its offline preview is `import-preview`. Third-party report formats keep their own versions (`--format-version`).\n- Guest-module and project-sync contracts are out of scope by maintainer decision (owner standing instruction 2026-12-15: accept recommendations): the package persists neither, so there is nothing to version. The tool function interface is covered by the SDK version above. Add a catalog entry and frozen fixtures in the same change that first persists either.\n- Plugin manifests negotiate optional host capabilities (`plugin-manifest` 1.1.0, `optionalCapabilities`): a host that lacks one loads the plugin and reports the capability as unavailable. A capability in `capabilities` stays required.\n';
}
