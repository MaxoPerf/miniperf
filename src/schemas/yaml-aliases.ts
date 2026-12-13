import {aliasFor} from '../journey/yaml-keys.js';

type Shape = Record<string, unknown>;

// Project only grammar properties. Never expand names stored in additionalProperties,
// user strings, enum values, or arbitrary request/extension data.
export function withYamlAliases(schema: Shape): Shape {
  function expand(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== 'object') return value;
    const source = value as Shape;
    const result: Shape = {};
    const guards: Shape[] = [];
    for (const [field, child] of Object.entries(source)) {
      if (field === 'properties') {
        const properties: Shape = {};
        for (const [name, definition] of Object.entries(child as Shape)) {
          properties[name] = expand(definition);
          const alias = aliasFor(name);
          if (alias === name) continue;
          properties[alias] = properties[name];
          guards.push({not:{required:[name,alias]}});
        }
        result.properties = properties;
      } else if (field === 'required') {
        const required = child as string[];
        result.required = required.filter(name => aliasFor(name) === name);
        for (const name of required) {
          const alias = aliasFor(name);
          if (alias !== name) guards.push({anyOf:[{required:[name]},{required:[alias]}]});
        }
      } else result[field] = expand(child);
    }
    if (guards.length) result.allOf = [...(result.allOf as Shape[] ?? []), ...guards];
    return result;
  }
  return expand(schema) as Shape;
}
