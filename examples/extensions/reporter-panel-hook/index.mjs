// A reporter, a terminal panel and a lifecycle hook in one plugin.

/** Count samples per outcome, then print one line at the end. Flushing twice must not print twice. */
const reporter = {
  create() {
    const counts = new Map();
    let flushed = false;
    return {
      onSample(sample) {
        const outcome = sample.outcome ?? 'unknown';
        counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      },
      flush() {
        if (flushed) return;
        flushed = true;
        const parts = [...counts].sort().map(([outcome, n]) => outcome + '=' + n);
        console.log('Outcomes ' + (parts.join(' ') || 'none'));
      },
    };
  },
};

/** A panel renders from the selection it is given and stops when the signal aborts. */
const slow = {
  renderView(selection, signal) {
    signal.throwIfAborted();
    // A null figure was not measured. Say so instead of printing zero.
    const ms = value => value === null ? 'unavailable' : value.toFixed(1) + ' ms';
    return 'Slow check: ' + selection.count + ' samples, p95 ' + ms(selection.p95Ms) + ', p99 ' + ms(selection.p99Ms);
  },
};

/** A hook for cleanup events must be safe to run twice and must not depend on the run having succeeded. */
const marker = {
  events: ['afterRun', 'teardown'],
  onFailure: 'skip',
  run({ event, draining, signal }) {
    if (!draining && event === 'teardown') throw Error('teardown is a cleanup event');
    if (signal.aborted && !draining) signal.throwIfAborted();
    console.log('Hook ' + event);
  },
};

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default {
  manifest: {
    id: 'latency', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
    configSchema: { type: 'object', additionalProperties: false },
    hooks: ['onSample', 'flush'], sampleKinds: ['transaction'], controls: [], capabilities: [],
  },
  contributions: { reporters: { outcomes: reporter }, panels: { slow }, hooks: { marker } },
};
