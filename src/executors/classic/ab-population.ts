import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

type UniformOutcome = 'passed' | 'failed_error_code';

// A clean fixed-count run with equal, positive document lengths proves that every
// completion included an HTTP header. A socket closed before headers can otherwise
// count as complete in the native tool. Zero-length bodies cannot prove this.
export function uniformResponseClass(output: string, expected: number): UniformOutcome | undefined {
  if (
    !Number.isSafeInteger(expected) ||
    expected < 2 ||
    // httpd 2.4.66 prints a source revision; newer releases (Debian's 2.4.72) print the bare version.
    !/^This is ApacheBench, Version 2\.3(?: <\$Revision: 1923142 \$>)?\r?\n/.test(output)
  )
    return;
  const counters = new Map<string, number>();
  for (const line of output.split(/\r?\n/)) {
    const field =
      /^(Document Length|HTML transferred|Complete requests|Failed requests|Write errors|Non-2xx responses):[ \t]*(.*)$/.exec(
        line
      );
    if (!field) continue;
    const [, name, raw] = field;
    if (!name || !raw || counters.has(name)) return;
    const bytes = name === 'Document Length' || name === 'HTML transferred';
    const value = (bytes ? /^(\d+) bytes$/ : /^(\d+)$/).exec(raw)?.[1];
    if (value === undefined || !Number.isSafeInteger(Number(value))) return;
    counters.set(name, Number(value));
  }
  const length = counters.get('Document Length') ?? 0;
  if (
    length <= 0 ||
    !Number.isSafeInteger(length * expected) ||
    counters.get('HTML transferred') !== length * expected ||
    counters.get('Complete requests') !== expected ||
    counters.get('Failed requests') !== 0 ||
    (counters.get('Write errors') ?? 0) !== 0
  )
    return;
  const non2xx = counters.get('Non-2xx responses') ?? 0;
  if (non2xx === 0) return 'passed';
  if (non2xx === expected) return 'failed_error_code';
}

export async function completeTimingReport(path: string, expected: number): Promise<boolean> {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let header = false;
  let count = 0;
  try {
    for await (const line of lines) {
      if (!header) {
        if (line !== 'starttime\tseconds\tctime\tdtime\tttime\twait') return false;
        header = true;
      } else {
        const fields = line.split('\t');
        if (
          fields.length !== 6 ||
          !fields[0] ||
          !fields.slice(1).every((value) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)))
        )
          return false;
        if (++count > expected) return false;
      }
    }
    return header && count === expected;
  } finally {
    lines.close();
    stream.destroy();
  }
}
