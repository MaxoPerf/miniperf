import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

type Outcome = 'passed' | 'skipped' | 'operational_failure';
type Entry = {scenario: string; path: string; total: number; counts: number[]; effects: number[]; failed: boolean};

/** Collect only operation identity and observed effects for a managed worker receipt. */
export function managedOperations() {
  const entries = new Map<string, Entry>();
  return {
    observe(scenario: string, operation: {path: string; index: number; total: number}, outcome: Outcome): void {
      const {path, index, total} = operation;
      if (!scenario || scenario.length > 1024 || !path || path.length > 1024 ||
          !Number.isSafeInteger(total) || total < 1 || total > 1000 ||
          !Number.isSafeInteger(index) || index < 0 || index >= total ||
          !['passed', 'skipped', 'operational_failure'].includes(outcome)) throw new Error('Invalid managed operation');
      const key = JSON.stringify([scenario, path]);
      let entry = entries.get(key);
      if (!entry) {
        if (entries.size >= 1000) throw new Error('Too many managed operations');
        entry = {scenario, path, total, counts: Array(total).fill(0), effects: [], failed: false};
        entries.set(key, entry);
      }
      if (entry.total !== total || entry.counts[index] >= 10000) throw new Error('Invalid managed operation count');
      if (outcome === 'passed' && entry.effects.length >= 10000) throw new Error('Too many managed operation effects');
      entry.counts[index]++;
      if (outcome === 'passed') entry.effects.push(index);
      if (outcome === 'operational_failure') entry.failed = true;
    },
    async write(directory: string, runId: string): Promise<void> {
      if (!entries.size) return;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(runId)) throw new Error('Invalid managed run ID');
      const rows = [...entries.values()].flatMap(entry => {
        const complete = entry.counts.every(count => count > 0 && count === entry.counts[0]);
        if (!entry.failed && !complete) return [];
        return [{version: 1, scenario: entry.scenario, path: entry.path,
          outcome: entry.failed ? 'operational_failure' : entry.effects.length ? 'passed' : 'skipped',
          executedEffects: entry.effects}];
      });
      const content = rows.map(row => JSON.stringify(row) + '\n').join('');
      if (Buffer.byteLength(content) > 1024 * 1024) throw new Error('Managed operation report too large');
      await writeFile(join(directory, `${runId}.operations.jsonl`), content, {mode: 0o600,flag:'wx'});
    }
  };
}
