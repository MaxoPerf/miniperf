import {SaxesParser} from 'saxes';

interface Element {
  tag: string;
  group?: 'workload' | 'ignored';
  hasCount?: boolean;
  valueStart?: number;
}

// Round each group independently, with ties going to the even integer.
// A positive group keeps at least one thread, even if the total overshoots.
function share(target: number, weight: number, total: number): number {
  if (!weight) return 0;
  const exact = target * weight / total;
  const lower = Math.floor(exact);
  const rounded = exact - lower === 0.5 ? lower + lower % 2 : Math.round(exact);
  return Math.max(1, rounded);
}

/** Change only literal thread counts. Unknown sampler XML must survive byte for byte. */
export function jmeterConcurrency(source: string, target: unknown): {xml: string; total: number} {
  const max = 2_147_483_647;
  if (typeof target !== 'number' || !Number.isInteger(target) || target < 1 || target > max)
    throw Error('Native JMeter concurrency must be a positive 32-bit integer');

  const parser = new SaxesParser();
  const stack: Element[] = [];
  const counts: {start: number; end: number; weight: number}[] = [];
  parser.on('doctype', () => { throw Error('JMeter concurrency overrides cannot use document type declarations'); });
  parser.on('xmldecl', decl => {
    if (decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw Error('JMeter concurrency overrides require UTF-8 XML');
  });
  parser.on('opentag', tag => {
    const node: Element = {tag: tag.name};
    const parent = stack.at(-1);
    const {enabled, testclass, name} = tag.attributes;
    if (tag.name.endsWith('ThreadGroup') || testclass?.endsWith('ThreadGroup')) {
      if (enabled === 'false' || ['SetupThreadGroup', 'PostThreadGroup'].includes(tag.name)) {
        node.group = 'ignored';
      } else {
        const topLevel = stack.length === 3 && stack[0].tag === 'jmeterTestPlan' &&
          stack[1].tag === 'hashTree' && parent?.tag === 'hashTree';
        if (!topLevel || tag.name !== 'ThreadGroup' || (testclass !== undefined && testclass !== 'ThreadGroup') ||
            (enabled !== undefined && enabled !== 'true'))
          throw Error('Native JMeter concurrency requires standard top-level thread groups');
        node.group = 'workload';
      }
    }
    if (name === 'ThreadGroup.num_threads' && parent?.group !== 'ignored') {
      if (parent?.group !== 'workload' || parent.hasCount || tag.isSelfClosing ||
          !['stringProp', 'intProp'].includes(tag.name))
        throw Error('Expected one literal ThreadGroup.num_threads per standard thread group');
      parent.hasCount = true;
      node.valueStart = parser.position;
    }
    stack.push(node);
  });
  parser.on('closetag', () => {
    const node = stack.pop()!;
    if (node.group === 'workload' && !node.hasCount)
      throw Error('Missing ThreadGroup.num_threads for JMeter concurrency override');
    if (node.valueStart !== undefined) {
      const end = source.lastIndexOf('<', parser.position - 1);
      const raw = source.slice(node.valueStart, end);
      if (!/^\d+$/.test(raw) || Number(raw) > max)
        throw Error('ThreadGroup.num_threads must be a literal nonnegative 32-bit integer');
      counts.push({start: node.valueStart, end, weight: Number(raw)});
    }
  });
  parser.write(source).close();

  const original = counts.reduce((sum, item) => sum + item.weight, 0);
  if (!original) throw Error('JMeter concurrency requires an enabled thread group with a positive count');
  const chunks: string[] = [];
  let cursor = 0, total = 0;
  for (const {start, end, weight} of counts) {
    const threads = share(target, weight, original);
    chunks.push(source.slice(cursor, start), String(threads));
    total += threads;
    cursor = end;
  }
  chunks.push(source.slice(cursor));
  return {xml: chunks.join(''), total};
}
