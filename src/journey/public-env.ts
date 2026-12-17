/** Canonical public bindings for cloud registration, review and worker handoff. */
export function parsePublicEnv(value: unknown): Record<string, string> {
  const invalid = () => Error('Expected 1–32 public environment bindings, up to 4096 bytes of compact JSON.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw invalid();
  const keys = Object.keys(value);
  if (!keys.length || keys.length > 32 || Reflect.ownKeys(value).length !== keys.length) throw invalid();
  const result: Record<string, string> = {};
  for (const key of keys.sort()) {
    const item = Object.getOwnPropertyDescriptor(value, key)?.value;
    if (
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) ||
      ['__proto__', 'prototype', 'constructor'].includes(key) ||
      typeof item !== 'string' ||
      !item.length ||
      item.length > 1024 ||
      /\p{Cc}/u.test(item)
    ) throw invalid();
    result[key] = item;
  }
  if (Buffer.byteLength(JSON.stringify(result)) > 4096) throw invalid();
  return result;
}
