import {attachPlaywrightSteps} from './playwright-options.js';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface NavigationMetrics {
  responseCode?: string;
  latencyMs?: number;
  connectMs?: number;
  bytes?: number;
}
export function normalizeNavigation(row: Record<string, unknown>): NavigationMetrics {
  const measured = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const code = row.status;
  return {
    ...(typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599 && {responseCode:String(code)}),
    ...(measured(row.connectTime) && {connectMs:row.connectTime}),
    ...(measured(row.latency) && {latencyMs:row.latency}),
    ...(measured(row.byteCount) && Number.isSafeInteger(row.byteCount) && {bytes:row.byteCount}),
  };
}

export const networkAttachment = 'miniperf-navigation-metrics';
export const contextAttachment = 'miniperf-browser-context-metrics';
export const metricsReporter = fileURLToPath(new URL('./playwright-metrics.js', import.meta.url));

export function managedNetworkDirectory() {
  return process.env.MINIPERF_PLAYWRIGHT_REPORT_DIR || process.env.TAURUS_PWREPORT_DIR;
}

export function playwrightMetricsEnv(nodeOptions: string | undefined): NodeJS.ProcessEnv {
  if (managedNetworkDirectory()) return {};
  const preload = fileURLToPath(new URL('./playwright-worker.cjs', import.meta.url));
  return {NODE_OPTIONS: [nodeOptions, '--require ' + JSON.stringify(preload)].filter(Boolean).join(' ')};
}

type Position = {size: number; ino: number; partial: boolean};
type Attempt = {parallelIndex: number; workerIndex: number; status: string; attachments: {name: string; contentType: string; body?: Buffer}[]};

/** The managed producer appends one line per closed context. Case windows also cover
 * browserless attempts and restarts, where process-local ordinals alone are ambiguous. */
export class SlotMetrics {
  private positions = new Map<number, Position | null>();
  constructor(private readonly directory: string) {}
  private read<T>(slot: number, fn: (fd:number, size:number, ino:number)=>T): T | undefined {
    if (!Number.isSafeInteger(slot) || slot < 0) return;
    let fd: number | undefined;
    try {
      fd = openSync(join(this.directory, `.maxoperf-netmetrics.pw-${slot}.jsonl`), 'r');
      const stat = fstatSync(fd);
      if (stat.isFile()) return fn(fd, stat.size, stat.ino);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  begin(slot: number) {
    const position = this.read(slot, (fd, size, ino) => {
      const last = Buffer.alloc(1);
      if (size > 0) readSync(fd, last, 0, 1, size - 1);
      return {size, ino, partial:size > 0 && last[0] !== 10};
    });
    this.positions.set(slot, position ?? null);
  }
  end(slot: number): NavigationMetrics | undefined {
    const position = this.positions.get(slot);
    this.positions.delete(slot);
    if (position === undefined) return;
    return this.read(slot, (fd, size, ino) => {
      const start = position?.size ?? 0;
      const length = size - start;
      if ((position && position.ino !== ino) || length <= 0 || length > 65536) return;
      const buf = Buffer.alloc(length);
      if (readSync(fd, buf, 0, length, start) !== length) return;
      const lines = buf.toString('utf8').split('\n');
      // A suffix without a newline, or more than one new context, cannot identify this navigation.
      if (lines.pop() !== '') return;
      if (position?.partial) lines.shift();
      if (lines.length !== 1) return;
      let row;
      try { row = JSON.parse(lines[0]); } catch { return; }
      if (!row || row.slot !== String(slot)) return;
      return normalizeNavigation(row);
    });
  }
}

export default class MetricsReporter {
  private readonly slots: SlotMetrics | undefined;
  constructor() {
    const directory = managedNetworkDirectory();
    if (directory) this.slots = new SlotMetrics(directory);
  }
  onTestBegin(_test: unknown, result: Attempt) {
    if (result.workerIndex >= 0) this.slots?.begin(result.parallelIndex);
  }
  onTestEnd(test: {ok():boolean}, result: Attempt) {
    if (result.workerIndex < 0) return;
    if(process.env.MINIPERF_PLAYWRIGHT_STEPS==='1')attachPlaywrightSteps(result);
    let measured: NavigationMetrics | undefined;
    if (this.slots) measured = this.slots.end(result.parallelIndex);
    else {
      const contexts = result.attachments.filter(item => item.name === contextAttachment);
      if (contexts.length === 1 && contexts[0].body) {
        try { measured = normalizeNavigation(JSON.parse(contexts[0].body.toString())); } catch { /* malformed attachment */ }
      }
    }
    const verdictCode = test.ok() && result.status !== 'interrupted' ? '200' : '500';
    result.attachments.push({ name:networkAttachment, contentType:'application/json',
      body:Buffer.from(JSON.stringify({...measured, ...(!measured?.responseCode && {verdictCode})})) });
  }
}
