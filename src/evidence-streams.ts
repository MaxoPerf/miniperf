import {basename,dirname,join} from 'node:path';
import type {ErrorBodyItem} from './schemas/index.js';

const legacyPrefix = 'maxoperf-error-bodies.';
const scopedPrefix = 'miniperf-scoped-error-bodies.v1.';
export function evidenceStream(name: string): {stem:string; scoped:boolean} | undefined {
  const scoped = name.startsWith(scopedPrefix);
  if (!scoped && !name.startsWith(legacyPrefix)) {
    if (name.startsWith('miniperf-scoped-error-bodies.') && name.endsWith('.json')) throw new Error('Unsupported scoped evidence stream version');
    return;
  }
  if (!name.endsWith('.json')) return;
  const stem = name.slice((scoped ? scopedPrefix : legacyPrefix).length,-'.json'.length);
  if (!stem) throw new Error('Missing evidence snapshot stem');
  return {stem,scoped};
}
export function scopedEvidencePath(path: string): string | undefined {
  const stream = evidenceStream(basename(path));
  if (stream?.scoped) throw new Error('Use the historical evidence filename as the store path');
  return stream && join(dirname(path),scopedPrefix+stream.stem+'.json');
}
export function isScopedEvidence(item: Pick<ErrorBodyItem,'sample_kind'|'step_label'>): boolean {
  return item.sample_kind !== undefined && (item.sample_kind !== 'transaction' || !!item.step_label);
}
