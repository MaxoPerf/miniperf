/** Version 1 managed transport stores outcomes as rows. A local v1.1 saved report
 * can embed a partial set in its blended row for readers that require complete totals. */
type Row = Record<string, unknown>;
const identity = ['schema_version','source_kind','run_id','runner_id','timestamp','scenario_id','scenario_ref','executor','label','sample_kind','step_label'];
const classes = new Set(['passed','failed_assertion','failed_error_code']);
const moments = ['sum_rt_ms','sumsq_rt_ms','min_rt_ms','max_rt_ms'];
const uint = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const record = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const blended = (r: Row) => !r.outcome || r.outcome === 'all';
function dimension(row: Row): string {
  return JSON.stringify([row.run_id, row.runner_id, row.timestamp, row.scenario_id, row.scenario_ref,
    row.executor, row.label, row.sample_kind ?? 'transaction', row.step_label ?? '']);
}
export function outcomeSegmentErrors(row: Row): string[] {
  const segments = row.outcome_segments;
  if (segments === undefined) return [];
  if (!blended(row) || row.timing_unavailable || !uint(row.count) || !uint(row.succ) || !uint(row.fail) || row.count !== row.succ + row.fail)
    return ['Embedded outcome segments require a measured blended row with complete verdict counts'];
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > 3) return ['Invalid number of embedded outcome segments'];
  const seen = new Set<string>(), bins = new Map<string,number>();
  let passed = 0, failures = 0, sum = 0, squares = 0;
  for (const segment of segments) {
    if (!record(segment) || identity.some(key => Object.hasOwn(segment,key)) || Object.hasOwn(segment,'outcome_segments') ||
        typeof segment.outcome !== 'string' || !classes.has(segment.outcome) || seen.has(segment.outcome) ||
        !uint(segment.count) || !segment.count || !record(segment.rt_hist)) return ['Invalid or duplicate embedded outcome segment'];
    seen.add(segment.outcome);
    if (segment.outcome === 'passed') passed += segment.count;
    else failures += segment.count;
    if (moments.some(key => typeof segment[key] !== 'number' || !Number.isFinite(segment[key]) || Number(segment[key]) < 0) ||
        Number(segment.min_rt_ms) > Number(segment.max_rt_ms)) return ['Invalid embedded outcome moments'];
    sum += Number(segment.sum_rt_ms); squares += Number(segment.sumsq_rt_ms);
    let count = 0;
    for (const [ms,n] of Object.entries(segment.rt_hist)) {
      if (!/^(0|[1-9]\d*)$/.test(ms) || !uint(n) || !n) return ['Invalid embedded outcome histogram'];
      bins.set(ms,(bins.get(ms) ?? 0) + n);
      count += n;
    }
    if (count !== segment.count) return ['Embedded histogram mass does not match the outcome count'];
  }
  if (passed > row.succ || failures > row.fail || passed + failures >= row.count) return ['Embedded outcomes exceed verdict counts or already form a complete set'];
  for (const [part,total] of [[sum,row.sum_rt_ms],[squares,row.sumsq_rt_ms]] as const) {
    if (typeof total === 'number' && part - total > 1e-9 * Math.max(1,part,total)) return ['Embedded moments exceed the blended moments'];
  }
  if (record(row.rt_hist)) for (const [ms,n] of bins) {
    if (!uint(row.rt_hist[ms]) || n > Number(row.rt_hist[ms])) return ['Embedded histogram exceeds blended histogram'];
  }
  return [];
}
function assertSegments(row: Row) {
  const problems = outcomeSegmentErrors(row);
  if (problems.length) throw Error(problems.join(', '));
}
function expandOutcomeSegments<T extends object>(row: T): T[] {
  if (!('outcome_segments' in row)) return [row];
  const wire = row as Row;
  assertSegments(wire);
  const {outcome_segments, ...all} = wire;
  const shared = Object.fromEntries(identity.filter(key => Object.hasOwn(all,key)).map(key => [key,all[key]]));
  return [all,...(outcome_segments as Row[]).map(segment => ({...shared,...segment}))] as T[];
}
export function expandOutcomeRows<T extends object>(rows: readonly T[]): readonly T[] {
  const packed = rows.filter(row => 'outcome_segments' in row);
  if (!packed.length) return rows;
  const keys = new Set(packed.map(row => dimension(row as Row)));
  if (keys.size !== packed.length || rows.some(row => !('outcome_segments' in row) && keys.has(dimension(row as Row))))
    throw Error('A retained population contains overlapping embedded and standalone outcome rows');
  return rows.flatMap(expandOutcomeSegments);
}
export function materializeOutcomeRows(rows: readonly Row[], managed: boolean): Row[] {
  const flat = expandOutcomeRows(rows);
  const groups = new Map<string, {all?:Row; segments:Row[]}>();
  for (const row of flat) {
    if (row.timing_unavailable) continue;
    const key = dimension(row);
    const group = groups.get(key) ?? {segments:[]};
    if (blended(row)) group.all = row;
    else group.segments.push(row);
    groups.set(key,group);
  }
  const embedded = new Map<Row,Row>(), omitted = new Set<Row>();
  for (const {all,segments} of groups.values()) {
    if (!all || !segments.length || segments.reduce((n,r) => n + Number(r.count),0) === all.count) continue;
    const packed = {...all, outcome_segments:segments.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !identity.includes(key))))};
    assertSegments(packed);
    if (managed) {
      const typedFailures = segments.filter(r => r.outcome !== 'passed').reduce((n,r) => n + Number(r.count),0);
      if (segments.some(r => r.outcome === 'passed' ? r.count !== all.succ : typedFailures !== all.fail))
        throw Error('Managed v1 cannot materialize an incomplete outcome population');
    } else {
      embedded.set(all,packed);
      for (const row of segments) omitted.add(row);
    }
  }
  return flat.filter(row => !omitted.has(row)).map(row => embedded.get(row) ?? row);
}
