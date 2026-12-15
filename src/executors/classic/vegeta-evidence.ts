import type { CapturedExchange } from '../load/failed-exchange.js';

// Read one lookahead byte so an exactly 64 KiB response remains identifiable.
export const vegetaCaptureBytes = 65536 + 1;

type NativeSample = Pick<CapturedExchange, 'timestamp' | 'duration' | 'label' | 'message'> & { status: number };

export function vegetaExchange(row: Record<string, unknown>, sample: NativeSample): CapturedExchange {
  if (typeof row.method !== 'string' || typeof row.url !== 'string') throw new Error('Invalid vegeta exchange identity');
  const headers: Record<string, string> = Object.create(null);
  if (row.headers != null) {
    if (typeof row.headers !== 'object' || Array.isArray(row.headers)) throw new Error('Invalid vegeta response headers');
    for (const [key, values] of Object.entries(row.headers)) {
      if (!Array.isArray(values) || !values.every(v => typeof v === 'string')) throw new Error('Invalid vegeta header values');
      headers[key.toLowerCase()] = values.join(', ');
    }
  }

  let body: Buffer | null = null;
  let length: number | undefined;
  if (sample.status && row.headers != null) {
    const encoded = row.body ?? '';
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(vegetaCaptureBytes / 3) * 4) {
      throw new Error('Invalid vegeta response body');
    }
    const bytes = Buffer.from(encoded, 'base64');
    if (row.bytes_in !== bytes.length || bytes.length > vegetaCaptureBytes || bytes.toString('base64') !== encoded) {
      throw new Error('Invalid vegeta response prefix');
    }
    const declared = headers['content-length'];
    const size = declared !== undefined && /^\d+$/.test(declared) ? Number(declared) : NaN;
    if (bytes.length < vegetaCaptureBytes) {
      // A HEAD response can declare the size of the corresponding GET entity.
      if (row.method === 'HEAD' || declared === undefined || size === bytes.length) body = bytes;
    } else if (Number.isSafeInteger(size) && size >= bytes.length) {
      // Native bytes_in measures the saved prefix. A full-size prefix without
      // Content-Length cannot establish the complete body size.
      body = bytes;
      length = size;
    }
  }
  return {
    ...sample, sampleKind: 'request', code: String(sample.status), status: sample.status || null, source: 'vegeta-json',
    method: row.method, url: row.url, requestHeaders: {}, requestBody: null,
    responseHeaders: headers, responseBody: body, responseBodyBytes: length,
  };
}
