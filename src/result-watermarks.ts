/** A native result reader owns one wire partition. Plugins and replay can emit other identities. */
export interface ResultSource {
  executor: string;
  scenarioId: string;
  policy: 'stream' | 'event-time' | 'reader' | 'ordered' | 'final' | 'unrestricted';
}

// Writers ask for this on every sample. Both levels are capped for long-lived processes.
const partitions = new Map<string, Map<string, string>>();
export function resultPartition(executor: string, scenarioId: string): string {
  let scenarios = partitions.get(executor);
  if (!scenarios) {
    if (partitions.size >= 100) partitions.clear();
    partitions.set(executor, scenarios = new Map());
  }
  let key = scenarios.get(scenarioId);
  if (key === undefined) {
    if (scenarios.size >= 1000) scenarios.clear();
    scenarios.set(scenarioId, key = JSON.stringify([executor, scenarioId]));
  }
  return key;
}

interface ReaderGroup {
  remaining: number;
  policy: ResultSource['policy'];
  latest: number;
  lastArrival: number;
  closedBefore:number;
}

/** Cutoffs are exclusive whole event-time seconds. Wall time alone cannot close a reader. */
export class ResultWatermarks {
  private readonly groups = new Map<string, ReaderGroup>();
  private unrestricted = 0;
  private readonly finished = new Set<number>();
  private readonly confirmedReaders = new Set<number>();

  constructor(private readonly sources: readonly ResultSource[]) {
    for (const source of sources) {
      if (source.policy === 'unrestricted' || source.policy === 'reader') this.unrestricted++;
      const key = resultPartition(source.executor, source.scenarioId);
      const group = this.groups.get(key);
      // Two actors with the same wire identity cannot seal each other's outstanding observations.
      if (group) { group.remaining++; group.policy = 'final'; }
      else this.groups.set(key, {remaining:1, policy:source.policy, latest:-Infinity, lastArrival:0, closedBefore:-Infinity});
    }
  }

  observe(key: string, time: number, arrival: number): void {
    const group = this.groups.get(key);
    if (group) {
      group.latest = Math.max(group.latest, time);
      group.lastArrival = arrival;
    }
  }

  advance(index:number,before:number):boolean {
    const source=this.sources[index];
    if(!source || source.policy!=='reader' || !Number.isSafeInteger(before) || before%1000!==0) throw Error('Invalid result reader watermark');
    const group=this.groups.get(resultPartition(source.executor,source.scenarioId))!;
    if(!this.confirmedReaders.has(index) && !this.finished.has(index)) {
      this.confirmedReaders.add(index);
      this.unrestricted--;
    }
    if(group.policy!=='reader') return false;
    group.closedBefore=Math.max(group.closedBefore,before);
    return true;
  }

  complete(index: number): void {
    if (this.finished.has(index)) return;
    const source = this.sources[index];
    if (!source) throw new RangeError('Unknown result source');
    this.finished.add(index);
    this.groups.get(resultPartition(source.executor, source.scenarioId))!.remaining--;
    if (source.policy === 'unrestricted' || source.policy==='reader' && !this.confirmedReaders.has(index)) this.unrestricted--;
  }

  cutoff(key: string, now: number, lateness: number): number {
    if (this.unrestricted) return -Infinity;
    const group = this.groups.get(key);
    if (!group) return -Infinity;
    if (!group.remaining) return Infinity;
    if (group.policy === 'reader') return group.closedBefore;
    if (group.latest === -Infinity || group.policy === 'final' || group.policy === 'unrestricted') return -Infinity;
    if (group.policy === 'ordered') return Math.floor(group.latest / 1000) * 1000;
    // The managed reader releases its last observed bucket after five monotonic idle seconds.
    if (group.policy === 'stream' && now - group.lastArrival >= 5000) return (Math.floor(group.latest / 1000) + 1) * 1000;
    return Math.floor((group.latest - lateness) / 1000) * 1000;
  }

  globalCutoff(now: number, lateness: number): number {
    let before = Infinity;
    for (const key of this.groups.keys()) before = Math.min(before, this.cutoff(key, now, lateness));
    return before;
  }
}
