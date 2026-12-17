// The shared load grammar truncates numbers, but only accepts integer text.
// JMeter has a separate decimal rate grammar.
export function wholeRate(value:unknown) {
  if (typeof value === 'number') {
    if (value !== 0 && Math.trunc(value) === 0) throw Error('Invalid throughput below one whole request per second');
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^[+]?\d+$/.test(value.trim())) return Number(value);
  return value;
}
