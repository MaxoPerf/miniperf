import { isUntimedMarker, parseUntimedSidecar, reconcileUntimed, sidecarPath, type UntimedMarker } from '../untimed.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { compileConfig } from '../config.js';
import { compilePlan } from '../plan.js';
import { lintConfig } from '../lint.js';
import { ResultAggregator, type ResultFilter } from '../results.js';
import { summarizeKpiRows, type HistoricalKpiRow } from '../kpi-rows.js';
import { inferVersion, validate, type ErrorBodyItem } from '../schemas/index.js';
import { bodyAvailability } from '../evidence.js';
import { redactProviderText } from './provider.js';

const MAX_BYTES = 1_048_576;
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const secretKey = /pass(?:word|wd)?|secret|token|authorization|cookie|api.?key|credential/i;
function redact(value: unknown, key = ''): unknown {
  if (secretKey.test(key)) return '[REDACTED]';
  if (typeof value === 'string') return value.replace(/\bhttps?:\/\/[^\s"']+/gi, '[URL]').replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[REDACTED]');
  if (Array.isArray(value)) return value.map(item => redact(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,redact(v,k)]));
  return value;
}
function displayDiff(before: string, after: string): string {
  // Deliberately redact the diff itself; the preview never transmits source secrets.
  const clean = (text: string) => text.split('\n').map(line => /^\s*[^:#]*(?:pass(?:word|wd)?|secret|token|authorization|cookie|api.?key|credential)[^:]*:/i.test(line) ? '[REDACTED LINE]' : String(redact(line))).join('\n');
  return `--- current\n+++ proposed\n${clean(before).split('\n').map(s=>`- ${s}`).join('\n')}\n${clean(after).split('\n').map(s=>`+ ${s}`).join('\n')}`;
}

export class AssistantService {
  private previews = new Map<string,{path:string;base:string;content:string}>();
  private root: string;
  private constructor(root: string, private readonly allowWrites: boolean, private readonly allowEvidenceDetails: boolean) { this.root = root; }
  static async create(workspace: string, options: {allowWrites?:boolean;allowEvidenceDetails?:boolean} = {}): Promise<AssistantService> {
    return new AssistantService(await realpath(workspace), options.allowWrites === true, options.allowEvidenceDetails === true);
  }
  private async path(path: string): Promise<string> {
    if (!path || isAbsolute(path)) throw new Error('A workspace-relative path is required');
    const lexical = resolve(this.root,path);
    const rel = relative(this.root,lexical);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Path is outside workspace');
    const actual = await realpath(lexical);
    const physical = relative(this.root,actual);
    if (physical === '..' || physical.startsWith(`..${sep}`) || isAbsolute(physical)) throw new Error('Path is outside workspace');
    return actual;
  }
  private async read(path: string): Promise<{path:string;text:string}> {
    const actual = await this.path(path);
    const fd = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('File is not a bounded regular file');
      return {path:actual,text:await fd.readFile('utf8')};
    } finally { await fd.close(); }
  }
  async validateContent(content: string): Promise<{valid:boolean;diagnostics:unknown[];plan?:unknown}> {
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error('Configuration exceeds size limit');
    try {
      const documents = parseAllDocuments(content);
      if (documents.some(doc=>doc.errors.length)) return {valid:false,diagnostics:[{message:'Invalid YAML'}]};
      const parsed = documents.map(doc=>doc.toJS()).filter(value=>value !== null);
      if (parsed.some(value => !value || typeof value !== 'object' || Array.isArray(value))) return {valid:false,diagnostics:[{message:'Configuration must be a mapping'}]};
      if (parsed.some(value => Object.keys(value).some(key => key.replace(/^[~$^]/,'') === 'included-configs'))) return {valid:false,diagnostics:[{message:'Included configurations are not permitted during assistant inspection'}]};
      const {config} = await compileConfig([], {generated:parsed});
      const lint = lintConfig(config);
      const diagnostics = lint.problems;
      if (diagnostics.length) return {valid:false,diagnostics:redact(diagnostics) as unknown[]};
      const plan = compilePlan(config);
      if (!plan.executions.length) return {valid:false,diagnostics:[{message:'At least one execution is required'}]};
      return {valid:true,diagnostics:[],plan:redact(plan)};
    } catch { return {valid:false,diagnostics:[{message:'Configuration could not be validated'}]}; }
  }
  async validate(path: string) { const file = await this.read(path); return this.validateContent(file.text); }
  async preview(path: string, content: string) {
    const file = await this.read(path);
    const validation = await this.validateContent(content);
    if (!validation.valid) return validation;
    const baseDigest = digest(file.text), previewId = randomUUID();
    if (this.previews.size >= 100) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(previewId,{path:file.path,base:baseDigest,content:digest(content)});
    return {...validation,baseDigest,previewId,diff:displayDiff(file.text,content)};
  }
  async apply(path:string, content:string, baseDigest:string, previewId:string, confirmed:boolean) {
    if (!this.allowWrites || !confirmed) throw new Error('Write requires enabled workspace access and explicit confirmation');
    const preview = this.previews.get(previewId);
    this.previews.delete(previewId);
    const file = await this.read(path);
    if (!preview || preview.path !== file.path || preview.base !== baseDigest || preview.content !== digest(content) || digest(file.text) !== baseDigest) throw new Error('Preview is missing or base content has changed');
    const validation = await this.validateContent(content);
    if (!validation.valid) throw new Error('Proposed configuration is invalid');
    const temp = resolve(dirname(file.path), `.miniperf-${randomUUID()}.tmp`);
    try {
      await writeFile(temp,content,{flag:'wx',mode:0o600});
      const check = await this.read(path);
      if (check.path !== file.path || digest(check.text) !== baseDigest) throw new Error('Base content has changed');
      await rename(temp,file.path);
    } finally { await unlink(temp).catch(() => {}); }
    return {applied:true,digest:digest(content)};
  }
  async evidence(path:string, scenarioId:string, index?:number, includeBody = false) {
    const file = await this.read(path);
    const data:unknown = JSON.parse(file.text);
    if (!Array.isArray(data) || data.length > 5000) throw new Error('Invalid evidence file');
    const entries = data as ErrorBodyItem[];
    for (const item of entries) if (validate('error-body-item', inferVersion('error-body-item',item),item).length) throw new Error('Invalid evidence item');
    const selected = entries.filter(item=>item.scenario_id===scenarioId);
    const metadata = (item:ErrorBodyItem) => ({scenarioId:item.scenario_id,labelId:item.label_id,label:redact(item.sample_label),role:item.role,roleIndex:item.role_index,timestamp:item.timestamp,durationMs:item.duration_ms,responseCode:item.response_code,matchStrength:'recorded_exchange',request:{availability:bodyAvailability(item.request),truncated:item.request.body_truncated,bytes:item.request.body_bytes},response:{availability:bodyAvailability(item.response),truncated:item.response.body_truncated,bytes:item.response.body_bytes}});
    if (index === undefined) return {items:selected.slice(0,100).map(metadata),total:selected.length};
    if (!Number.isSafeInteger(index) || index < 0 || index >= selected.length) throw new Error('Evidence row not found');
    const item = selected[index]!;
    if (!includeBody) return {item:metadata(item)};
    if (!this.allowEvidenceDetails) throw new Error('Body detail access is not enabled for this session');
    const snippet = (side:ErrorBodyItem['request'] | ErrorBodyItem['response']) => {
      if (side.body_encoding !== 'utf-8' || side.body_text === null) return {snippet:null, snippetTruncated:false};
      const safe = redactProviderText(side.body_text);
      return {snippet:safe.slice(0,2048),snippetTruncated:safe.length > 2048 || side.body_truncated};
    };
    const meta = metadata(item);
    return {item:{...meta,request:{...meta.request,...snippet(item.request)},response:{...meta.response,...snippet(item.response)}}};
  }
  async results(path:string, filter:ResultFilter = {}) {
    const file = await this.read(path);
    if (file.text && !file.text.endsWith('\n')) throw new Error('Incomplete final LDJSON record');
    const lines = file.text.split('\n').filter(line => line.trim());
    if (lines.length > 10000) throw new Error('Too many result records');
    let rows: (HistoricalKpiRow|UntimedMarker)[];
    try { rows = lines.map(line => JSON.parse(line) as HistoricalKpiRow|UntimedMarker); }
    catch { throw new Error('Invalid result record'); }
    if (rows.some(isUntimedMarker)) {
      const filePath = sidecarPath(file.path);
      const sidecar = parseUntimedSidecar((await this.read(relative(this.root,filePath))).text);
      const aggregate = new ResultAggregator();
      aggregate.addHistoricalRows(reconcileUntimed(rows,sidecar));
      aggregate.addUntimedRows(sidecar);
      return {evidence:{path,filter},summary:redact(aggregate.snapshot(filter))};
    }
    return {evidence:{path,filter},summary:redact(summarizeKpiRows(rows as HistoricalKpiRow[],filter))};
  }
}
