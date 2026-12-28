import type { GatlingRequest } from './gatling-log.js';

export type GatlingGroups = 'requests' | 'transactions';

export function gatlingGroups(...sources: Record<string, unknown>[]): GatlingGroups | undefined {
  for (const source of sources) {
    const key = source['gatling-groups'];
    const alias = source.gatlingGroups;
    if (key === undefined && alias === undefined) continue;
    if (key !== undefined && alias !== undefined) throw Error('Duplicate gatling-groups option');
    const value = key === undefined ? alias : key;
    if (value !== 'requests' && value !== 'transactions')
      throw Error('gatling-groups must be requests or transactions');
    return value;
  }
}

// Modern logs lack a per-user identifier. As in the reference reader, the
// next outer summary consumes the pending messages for that outer label.
// Bound retained state even for an indefinitely tailed or corrupt stream.
export class GatlingTransactions {
  private pending = new Map<string, { errors: Set<string>; bytes: number; start: number; end: number }>();
  private bytes = 0;
  private errors = 0;
  private completed = false;

  request(row: GatlingRequest): GatlingRequest | undefined {
    if (!row.groups.length) {
      this.completed = true;
      return row;
    }
    const label = row.groups[0];
    if (!label) throw Error('Invalid Gatling group name');
    let group = this.pending.get(label);
    if (!group) {
      this.bytes += Buffer.byteLength(label);
      if (this.pending.size >= 100000 || this.bytes > 8 * 1024 * 1024)
        throw Error('Gatling group capacity exceeded');
      group = { errors: new Set(), bytes: 0, start: Infinity, end: 0 };
      this.pending.set(label, group);
    }
    group.start = Math.min(group.start, row.timestampMs - row.elapsedMs);
    group.end = Math.max(group.end, row.timestampMs);
    const message = row.message || (row.passed ? '' : 'request failed');
    if (message && !group.errors.has(message)) {
      const size = Buffer.byteLength(message) + (group.errors.size ? 1 : 0);
      group.bytes += size;
      this.bytes += size;
      if (++this.errors > 100000 || group.bytes > 1024 * 1024 || this.bytes > 8 * 1024 * 1024)
        throw Error('Gatling group error capacity exceeded');
      group.errors.add(message);
    }
  }

  summary(groups: string[], start: number, end: number, cumulative: number, passed: boolean): GatlingRequest | undefined {
    if (!groups.length || groups.some(g => !g) || end < start || cumulative < 0)
      throw Error('Invalid Gatling group summary');
    if (groups.length > 1) return;
    const label = groups[0];
    const group = this.pending.get(label);
    if (group) {
      this.pending.delete(label);
      this.bytes -= Buffer.byteLength(label) + group.bytes;
      this.errors -= group.errors.size;
    }
    this.completed = true;
    const message = group ? [...group.errors].join(';') : '';
    return {
      label, groups: [], timestampMs: end, elapsedMs: cumulative,
      passed: passed && !message, message: message || (passed ? '' : 'group failed'), groupSummary: true,
    };
  }

  text(fields: string[], legacy: boolean): GatlingRequest | undefined {
    const integer = (field: string) => {
      if (!/^\d+$/.test(field) || !Number.isSafeInteger(Number(field))) throw Error('Invalid Gatling group timing');
      return Number(field);
    };
    // A short GROUP records a standalone build error, with no request or duration.
    if (fields.length === 3 && fields[1].trim()) {
      this.completed = true;
      return { label: '[empty]', groups: [], timestampMs: integer(fields[2]), elapsedMs: 0,
        passed: false, message: fields[1], groupSummary: true };
    }
    if (fields.length !== (legacy ? 7 : 6) || (legacy && !/^\d+$/.test(fields[1])))
      throw Error('Invalid Gatling group record');
    const [path, from, to, elapsed, status] = fields.slice(legacy ? 2 : 1);
    const groups = path.split(',', 100001);
    if (groups.length > 100000 || (status !== 'OK' && status !== 'KO')) throw Error('Invalid Gatling group record');
    return this.summary(groups, integer(from), integer(to), integer(elapsed), status === 'OK');
  }

  /** The failed groups that never got a summary. */
  finish(): GatlingRequest[] {
    // A timed simulation can stop between a child and its summary. A group with a failed
    // child has failed whatever would have followed, so it counts, up to its last request.
    const failed = [...this.pending].filter(([, group]) => group.errors.size);
    if (!this.completed && this.pending.size && !failed.length) throw Error('Incomplete Gatling group: missing outer summary');
    return failed.map(([label, group]) => ({
      label, groups: [], timestampMs: group.end, elapsedMs: group.end - group.start,
      passed: false, message: [...group.errors].join(';'), groupSummary: true as const,
    }));
  }
}
