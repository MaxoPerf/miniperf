import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EvidenceSample } from '../../evidence.js';
import { errorSignature, reasonPhrase, stableLabelCatalogId } from '../../error-identity.js';
import { liveFile, type LiveCase } from './live-cases.js';
import { caseEvents, readNewmanCase, type FunctionalCase, type FunctionalIdentity } from './readers.js';

// Keep only the prefix the shared redactor can examine, while retaining the measured length.
const bodyPrefixBytes = 262144;
export const newmanReporter = 'miniperf-exchange';

// Newman's JSON includes the resolved originating request and final response, but drops
// the request callback's final-hop metadata and epoch. Preserve those on its own row.
export async function prepareNewmanReporter(dir:string, capture:boolean):Promise<void> {
  const pkg = join(dir,'newman-reporter-'+newmanReporter);
  await mkdir(pkg);
  await writeFile(join(pkg,'package.json'),JSON.stringify({main:'reporter.cjs'}));
  await writeFile(join(pkg,'reporter.cjs'), `module.exports = class ExchangeReporter {
    constructor(newman) {
      // Newman clones items for the request event, dropping SDK parent links.
      // Keep just the immediate parent for this iteration's matching item.
      let current;
      let written = 0, live = true;
      // pm.sendRequest raises 'request' too and Newman then reports the script's exchange as the
      // item's. Only the exchange outside the scripts is the item's own.
      let inScript = false, own;
      for (const [start, end] of [['beforePrerequest','prerequest'],['beforeTest','test']]) {
        newman.on(start, () => { inScript = true; });
        newman.on(end, () => { inScript = false; });
      }
      newman.on('item', (_, event) => {
        const rows = newman.summary.run.executions;
        for (let i = rows.length - 1; own && i >= 0 && rows[i].cursor.ref === event.cursor.ref; i--)
          Object.assign(rows[i], {request:own.request, response:own.response,
            miniperfRequest:{...own.receipt, id:rows[i].cursor.httpRequestId}});
        // The finished item, for results while the run goes on. All rows of an item are alike.
        try {
          const row = rows.at(-1);
          if (!live || !event.cursor.ref || row?.cursor.ref !== event.cursor.ref) return;
          const line = JSON.stringify({started:newman.summary.run.timings.started, row}) + '\\n';
          written += Buffer.byteLength(line);
          live = written <= 16 * 1024 * 1024;
          if (live) require('fs').appendFileSync(require('path').join(__dirname, '..', '${liveFile}'), line, {mode:0o600});
        } catch { live = false; }
      });
      newman.on('beforeItem', (_, event) => {
        own = undefined; inScript = false;
        // The collection itself has no parent. A folder can share its name.
        const group = event.item?.parent?.();
        const folder = group?.parent?.() && group.name;
        current = typeof folder === 'string' && folder
          ? {ref:event.cursor?.ref, itemId:event.item.id, folder} : undefined;
      });
      newman.on('request', (error, event) => {
        const row = newman.summary.run.executions.at(-1);
        const id = event.cursor?.httpRequestId;
        if (inScript || !row || !id || row.cursor.httpRequestId !== id) return;
        const receipt = row.miniperfRequest = {id, timestamp:Date.now()};
        own = {request:row.request, response:row.response, receipt};
        if (current?.ref && current.ref === event.cursor.ref && current.itemId === event.item?.id)
          receipt.folder = current.folder;
        const hops = event.history?.execution?.data;
        const final = hops?.at(-1);
        if (!${capture} || error || !final || final.response?.statusCode !== event.response?.code) return;
        receipt.hops = hops.length;
        receipt.method = final.request.method;
        receipt.url = final.request.href;
        if (hops.length > 1) receipt.headers = final.request.headers;
      });
    }
  };\n`,{mode:0o600});
}

function headerMap(list:unknown):Record<string,string> {
  const result:Record<string,string> = Object.create(null);
  if (!Array.isArray(list)) return result;
  for (const header of list) {
    if (header?.disabled || typeof header?.key !== 'string' || typeof header?.value !== 'string') continue;
    const key = header.key.toLowerCase();
    result[key] = result[key] === undefined ? header.value : result[key] + ', ' + header.value;
  }
  return result;
}

/** One line of the reporter, with the same events that the complete report gives for its item. */
export function readNewmanLive(line:string, identity:FunctionalIdentity, capture:boolean):LiveCase {
  const {started, row} = JSON.parse(line);
  if (typeof row?.cursor?.ref !== 'string') throw new Error('Invalid Newman case');
  const sample = readNewmanCase(row, started ?? Date.now());
  const evidence = capture ? newmanExchange(row, sample, identity) : undefined;
  return {key:row.cursor.ref, events:[
    ...(evidence ? [{kind:'failed-exchange' as const, timestamp:evidence.timestamp, evidence}] : []),
    ...caseEvents([sample], identity),
  ]};
}

/** Preserve native Buffer JSON. Entries in forms and file names do not prove wire bytes. */
export function newmanExchange(item:any, sample:FunctionalCase, identity:FunctionalIdentity):EvidenceSample | undefined {
  const response = item.response, receipt = item.miniperfRequest;
  if (!Number.isInteger(response?.code) || response.code < 100 || response.code > 599 ||
      (response.code < 400 && sample.failureKind !== 'assertion')) return;
  if (!receipt || !item.cursor?.httpRequestId || receipt.id !== item.cursor.httpRequestId ||
      !Number.isSafeInteger(receipt.timestamp) || receipt.timestamp < 0 ||
      !Number.isSafeInteger(receipt.hops) || receipt.hops < 1 ||
      typeof receipt.method !== 'string' || !receipt.method || typeof receipt.url !== 'string' || !/^https?:\/\//i.test(receipt.url)) return;

  const requestHeaders = headerMap(receipt.hops === 1 ? item.request?.header : receipt.headers);
  const responseHeaders = headerMap(response.header);
  const raw = item.request?.body;
  let requestBody:Buffer|null = null, requestBytes:number | undefined;
  if (receipt.hops === 1 && raw?.mode === 'raw' && !raw.disabled && typeof raw.raw === 'string') {
    const length = Buffer.byteLength(raw.raw);
    if (requestHeaders['content-length'] === String(length)) {
      requestBytes = length;
      requestBody = Buffer.from(raw.raw.slice(0,bodyPrefixBytes)).subarray(0,bodyPrefixBytes);
    }
  } else if (requestHeaders['content-length'] === '0') requestBody = Buffer.alloc(0);

  const stream = response.stream;
  let responseBody:Buffer|null = null, responseBytes:number | undefined;
  if (stream?.type === 'Buffer' && Array.isArray(stream.data) &&
      stream.data.every((byte:unknown) => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
    if (response.responseSize === undefined || response.responseSize === stream.data.length) {
      responseBytes = stream.data.length;
      responseBody = Buffer.from(stream.data.slice(0,bodyPrefixBytes));
    }
  } else if (stream == null && response.responseSize === 0) responseBody = Buffer.alloc(0);
  const code = String(response.code);
  const message = reasonPhrase(code, (sample.failureKind === 'assertion' && sample.message) || (typeof response.status === 'string' ? response.status : ''));
  return {scenario_id:identity.scenarioId,scenario_ref:identity.scenarioRef ?? identity.scenarioId,
    executor:identity.executor,label_id:stableLabelCatalogId(sample.label),sample_label:sample.label,
    timestamp:receipt.timestamp,duration_ms:sample.elapsedMs,response_code:code,response_message:message,
    error_key:errorSignature(code,message),capture_source:'newman-json',
    request:{method:receipt.method,url:receipt.url,headers:requestHeaders,body:requestBody,original_bytes:requestBytes,
      body_content_type:requestHeaders['content-type'] ?? null,body_availability:requestBody===null ? 'unavailable' : requestBody.length ? 'captured' : 'known_empty'},
    response:{status:response.code,headers:responseHeaders,body:responseBody,original_bytes:responseBytes,
      body_content_type:responseHeaders['content-type'] ?? null,body_availability:responseBody===null ? 'unavailable' : responseBody.length ? 'captured' : 'known_empty'}};
}
