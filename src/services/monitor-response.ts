import {parseStrictJson} from '../journey/strict-json.js';

// Large range queries can exceed the default journey limit. The transport
// separately bounds each body. Never silently overwrite a duplicate measurement.
export function monitorJson(raw:string):unknown {
  try {return parseStrictJson(raw, 262144);}
  catch {throw new SyntaxError('Invalid monitoring response');}
}

// A provider that asks to be left alone adds its delay to the source's own error. Only the number is kept.
export type RetryLater=Error&{retryAfterMs?:number};
export function withRetryAfter(error:RetryLater,response:{status:number;headers:Headers}):RetryLater {
  const header=response.headers.get('retry-after')?.trim() ?? '';
  if(response.status===429 || response.status===503 && header) {
    const wait=/^\d+$/.test(header) ? Number(header)*1000 : Date.parse(header)-Date.now();
    error.retryAfterMs=Math.min(Math.max(wait||0,0),86400000);
  }
  return error;
}

// Only inspect provider envelopes, never user-defined metric names or tags.
export function monitorIssue(record:Record<string,unknown>) {
  const reported=(items:unknown)=>items!==undefined && (!Array.isArray(items) || items.length>0);
  if(record.error || record.errorType || reported(record.errors))return 'error';
  if(record.partial || record.isPartial || record.is_partial ||
     record.truncated || record.isTruncated || record.is_truncated ||
     reported(record.warnings))return 'partial';
}

// Cancelling closes the stream immediately. A pending transport cleanup
// must never hold the poll open or replace the original error.
export function cancelMonitorBody(stream:ReadableStream<Uint8Array>|ReadableStreamDefaultReader<Uint8Array>|null) {
  stream?.cancel().catch(()=>{});
}

/** Cancel a stalled response body directly. A fetch can already have fulfilled
 * once headers arrived, while the provider has yet to finish a single sample. */
export async function* monitorChunks(body:ReadableStream<Uint8Array>,signal:AbortSignal){
  const reader=body.getReader();
  const cancel=()=>cancelMonitorBody(reader);
  if(signal.aborted)cancel();
  else signal.addEventListener('abort',cancel,{once:true});
  try {
    for(;;){
      signal.throwIfAborted();
      const chunk=await reader.read();
      signal.throwIfAborted();
      if(chunk.done)return;
      yield chunk.value;
    }
  }finally{
    signal.removeEventListener('abort',cancel);
    if(!signal.aborted)cancel();
    reader.releaseLock();
  }
}

/** The one reduction every query source applies to several series. The caller checks the result and the reducer. */
export function reduceSeries(values: number[], reducer: unknown): number {
  if (values.length === 1) return values[0]!;
  if (reducer === 'min') return Math.min(...values);
  if (reducer === 'max') return Math.max(...values);
  const sum = values.reduce((a, b) => a + b, 0);
  return reducer === 'sum' ? sum : sum / values.length;
}

export type MonitorSeries = { series: string; value: number };
export const seriesSuffix = /\{[A-Za-z0-9_.:/@=;-]{1,128}\}$/;

/** Bounded, printable series identities for `reducer: each`. */
export function monitorSeries(rows: [string, number][]): MonitorSeries[] {
  if (!rows.length || rows.length > 100) throw Error('Expected 1 to 100 monitoring series');
  const out = rows.map(([name, value]) => ({
    series: name.replace(/[^A-Za-z0-9_.:/@=;-]/g, '_').slice(0, 128) || '_',
    value,
  }));
  if (new Set(out.map((row) => row.series)).size !== out.length) throw Error('Ambiguous monitoring series names');
  return out;
}
