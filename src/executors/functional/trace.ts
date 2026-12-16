import { errorSignature, reasonPhrase, stableLabelCatalogId } from '../../error-identity.js';
import { open, type Entry } from 'yauzl';

type Header = { name: string; value: string };
type Snapshot = { startedDateTime: string; time: number; request: { method: string; url: string; headers?: Header[]; bodySize?: number; postData?: { text?: string; _sha1?: string; mimeType?: string } }; response: { status: number; statusText?: string; headers?: Header[]; bodySize?: number; _failureText?: string; content?: { size?: number; mimeType?: string; _sha1?: string } } };
const headers = (items: Header[] = []) => Object.fromEntries(items.map(item => [item.name, item.value]));
/** Read a bounded native trace; callers remove the private trace directory after extraction. */
async function zipContents(path: string): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => open(path, { lazyEntries: true }, (error, zip) => {
    if (error || !zip) { reject(error ?? new Error('Cannot open trace')); return; }
    const files = new Map<string, Buffer>(); let total = 0;
    zip.on('error', reject); zip.on('end', () => resolve(files));
    zip.on('entry', (entry: Entry) => {
      if (!entry.fileName.endsWith('.network') && !entry.fileName.startsWith('resources/')) { zip.readEntry(); return; }
      if (entry.uncompressedSize > 2 * 1024 * 1024 || total + entry.uncompressedSize > 16 * 1024 * 1024) { zip.close(); reject(new Error('Playwright trace exceeds evidence processing budget')); return; }
      total += entry.uncompressedSize;
      zip.openReadStream(entry, (err, stream) => {
        if (err || !stream) { zip.close(); reject(err ?? new Error('Cannot read trace entry')); return; }
        const chunks: Buffer[] = []; stream.on('data', chunk => chunks.push(Buffer.from(chunk))); stream.on('error', reject);
        stream.on('end', () => { files.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
      });
    });
    zip.readEntry();
  }));
}
export async function observedFailures(path: string, label: string, scenarioId: string, scenarioRef: string): Promise<Record<string, unknown>[]> {
  const files = await zipContents(path), out: Record<string, unknown>[] = [];
  for (const [name, data] of files) {
    if (!name.endsWith('.network')) continue;
    for (const line of data.toString('utf8').split('\n').filter(Boolean)) {
      const record = JSON.parse(line) as { type?: string; snapshot?: Snapshot };
      const x = record.snapshot;
      if (record.type !== 'resource-snapshot' || !x) continue;
      // A transport failure has no response status. A navigation the page cancelled is not a failed exchange.
      const transport = x.response.status < 0 ? x.response._failureText : undefined;
      if (transport === undefined ? x.response.status < 400 : /ERR_ABORTED|NS_BINDING_ABORTED/.test(transport)) continue;
      const status = x.response.status, timestamp = Date.parse(x.startedDateTime);
      if (!Number.isFinite(timestamp)) throw new Error('Invalid Playwright trace timestamp');
      const body = (sha?: string): Buffer | null => sha ? files.get(`resources/${sha}`) ?? null : null;
      const requestBody = x.request.postData?.text !== undefined ? Buffer.from(x.request.postData.text) : body(x.request.postData?._sha1);
      const responseBody = body(x.response.content?._sha1);
      const labelId = stableLabelCatalogId(label);
      const code = transport === undefined ? String(status) : '', message = transport ?? reasonPhrase(status, x.response.statusText);
      out.push({ timestamp, scenario_id: scenarioId, scenario_ref: scenarioRef, executor: 'playwright', label_id: labelId, sample_label: label, duration_ms: Math.max(0, x.time), response_code: code, response_message: message, error_key: errorSignature(code, message), capture_source: 'playwright-trace', request: { method: x.request.method, url: x.request.url, headers: headers(x.request.headers), body: requestBody, body_content_type: x.request.postData?.mimeType ?? null, body_availability: requestBody ? (requestBody.length ? 'captured' : 'known_empty') : 'unavailable' }, response: { status: transport === undefined ? status : null, headers: headers(x.response.headers), body: responseBody, body_content_type: x.response.content?.mimeType ?? null, body_availability: responseBody ? (responseBody.length ? 'captured' : 'known_empty') : x.response.bodySize === 0 ? 'known_empty' : 'unavailable' } });
    }
  }
  return out;
}
