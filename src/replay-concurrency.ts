/** A CSV replay reader owns one allThreads gauge in the external-results consolidator.
 * Keep its identity off the saved latest-gauge interchange and SDK JSON. */
export const replayGauge = Symbol('JTL reader concurrency');
export interface ReplayGauge {
  source: string;
  value: number | null;
}

type Peak = {count: number; value: number | null};
type Labels = Map<string, Peak>;
const update = (labels: Labels, label: string, value: number | null, count = 1) => {
  const prior = labels.get(label);
  if (!prior) labels.set(label, {value, count});
  else {
    prior.count += count;
    prior.value = value === null || prior.value === null ? null : Math.max(prior.value, value);
  }
};

/** Current points sum each active reader's per-label maximum. A silent reader
 * contributes its last point only for labels present in the active point. */
export class ReplayConcurrency {
  private readonly seconds = new Map<number, Map<string, Labels>>();
  private projection?: {current: Map<number, Labels>; cumulative: Labels; latest: Map<string, Labels>; through: number};
  private readonly pending = new Set<number>();

  private labels(second: number, source: string): Labels {
    if (this.projection) {
      if (second <= this.projection.through) this.projection = undefined;
      else this.pending.add(second);
    }
    let readers = this.seconds.get(second);
    if (!readers) this.seconds.set(second, readers = new Map());
    let labels = readers.get(source);
    if (!labels) readers.set(source, labels = new Map());
    return labels;
  }

  add(second: number, source: string, label: string, value: number | null) {
    const labels = this.labels(second, source);
    update(labels, label, value);
    update(labels, '', value);
  }

  merge(other: ReplayConcurrency) {
    for (const [second, sources] of other.seconds) for (const [source, labels] of sources) {
      const target = this.labels(second, source);
      for (const [label, point] of labels) update(target, label, point.value, point.count);
    }
  }

  private calculate() {
    const seconds = this.projection ? this.pending : this.seconds.keys();
    const projection = this.projection ??= {current:new Map(), cumulative:new Map(), latest:new Map(), through:-1};
    const {current, cumulative, latest} = projection;
    for (const second of [...seconds].sort((a,b) => a-b)) {
      const active = this.seconds.get(second)!;
      const points: Labels = new Map();
      for (const [source, labels] of active) {
        latest.set(source, labels);
        for (const [label, point] of labels) {
          const total = points.get(label) ?? {count: 0, value: 0};
          total.count += point.count;
          points.set(label, total);
        }
      }
      for (const [label, total] of points) {
        for (const labels of latest.values()) {
          const peak = labels.get(label);
          if (peak) total.value = total.value === null || peak.value === null ? null : total.value + peak.value;
        }
        update(cumulative, label, total.value, total.count);
      }
      current.set(second, points);
      projection.through = second;
    }
    this.pending.clear();
    return projection;
  }

  value(label: string, second: number | undefined, coverage: {count: number; concurrency: number | null}, fromMs?: number, toMs?: number) {
    if (!this.seconds.size) return coverage.concurrency;
    const {current,cumulative} = this.calculate();
    let points = second === undefined ? cumulative : current.get(second);
    if (second === undefined && (fromMs !== undefined || toMs !== undefined)) {
      // The reference keeps ramp seconds in current results and excludes them from final peaks.
      points = new Map();
      for (const [timestamp, labels] of current) {
        const sample = labels.get(label);
        if (timestamp >= (fromMs ?? 0) && timestamp < (toMs ?? Infinity) && sample) update(points, label, sample.value, sample.count);
      }
    }
    const point = points?.get(label);
    if (!point) return coverage.concurrency;
    return point.count === coverage.count ? point.value : null;
  }
}
