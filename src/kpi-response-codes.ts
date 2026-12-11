export type ResponseCodes = Record<string,number>;

type Population = {count: number; response_code_counts?: ResponseCodes};

export function validateResponseCodes(row: Population): void {
  const values = row.response_code_counts;
  if (values === undefined) return;
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw Error('Invalid response-code distribution');
  const weights = Object.values(values);
  if (!weights.length || weights.some(n => !Number.isSafeInteger(n) || n < 1) ||
      weights.reduce((sum,n) => sum + n,0) !== row.count) throw Error('Response-code counts must cover the measured population');
}

export function combineResponseCodes(parts: readonly (ResponseCodes | null | undefined)[]): ResponseCodes | null {
  if (!parts.length) return null;
  const counts = new Map<string,number>();
  for (const part of parts) {
    if (!part) return null;
    for (const [code,n] of Object.entries(part)) counts.set(code,(counts.get(code) ?? 0) + n);
  }
  return Object.fromEntries(counts);
}

/** A measured parent distribution bounds every measured outcome, including partial outcome coverage. */
export function remainingResponseCodes(all: Population, parts: readonly Population[]): ResponseCodes | undefined {
  if (!all.response_code_counts) return undefined;
  const remaining = new Map(Object.entries(all.response_code_counts));
  for (const part of parts) {
    for (const [code,n] of Object.entries(part.response_code_counts ?? {})) {
      const left = (remaining.get(code) ?? 0) - n;
      if (left < 0) throw Error('Outcome response-code counts exceed the blended distribution');
      if (left) remaining.set(code,left);
      else remaining.delete(code);
    }
  }
  return Object.fromEntries(remaining);
}
