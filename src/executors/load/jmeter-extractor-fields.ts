// The same constraints apply to a hand-authored YAML value and a JMX property.
export function matchNumber(value: unknown, fallback: number): number | string {
  if (value === undefined) return fallback;
  if (typeof value === 'string') {
    if (/^\$\{[\w.-]+\}$/.test(value)) return value;
    if (/^(?:-1|\d+)$/.test(value)) value = Number(value);
  }
  if (typeof value === 'number' && Number.isInteger(value) && value >= -1 && value <= 2147483647) return value;
  throw new Error('Invalid extractor match-no');
}

export const boundarySubjects: Record<string,string> = {
  body:'false', 'body-unescaped':'unescaped', 'body-as-document':'as_document',
  'response-headers':'true', 'request-headers':'request_headers', url:'URL', code:'code', message:'message',
};
