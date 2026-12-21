import { isDeepStrictEqual, types } from 'node:util';
import { isScalar, parseDocument, visit } from 'yaml';
import { discoverApiCorrelation } from './api-correlation.js';
import { xmlSelector, responseSelector, apiCorrelationPath, apiCorrelationVariable, apiNativePlan, type ApiNativePlan, type ResponseSelector } from './api-native-plan.js';

export interface Correlation {
  id: string;
  producer: string;
  extractor: string;
  variable: string;
  transformation: 'none';
  consumer: string;
  parameter: string;
  scope: string;
  confidence: 'unique' | 'ambiguous';
  evidence: string;
  alternatives: string[];
}

function approvalIds(ids: string[], limit: number) {
  const selected = new Set<string>();
  if (
    types.isProxy(ids) ||
    !Array.isArray(ids) ||
    Object.getPrototypeOf(ids) !== Array.prototype ||
    !ids.length ||
    ids.length > limit ||
    Reflect.ownKeys(ids).length !== ids.length + 1
  )
    throw Error('Select one or more distinct API correlation candidates');
  for (let i = 0; i < ids.length; i++) {
    const id = Object.getOwnPropertyDescriptor(ids, i)?.value;
    if (typeof id !== 'string' || selected.has(id)) throw Error('Invalid or duplicate API correlation candidate');
    selected.add(id);
  }
  return selected;
}

function variableName(parts: string[], used: Set<string>) {
  const last = parts[parts.length - 1];
  const hint = last.toLowerCase() === 'id' && parts.length > 1 ? parts[parts.length - 2] : last;
  const stem = apiCorrelationVariable(hint) ? hint : 'correlated';
  if (!used.has(stem)) return stem;
  for (let i = 2; ; i++) {
    const suffix = String(i);
    const name = stem.slice(0, 64 - suffix.length) + suffix;
    if (!used.has(name) && apiCorrelationVariable(name)) return name;
  }
}

/** Recompute the review from its inputs. Never accept caller-supplied paths,
 * query names or captured values as edits. */
export function approveApiCorrelation(
  yaml: string,
  recordings: unknown,
  digest: string,
  ids: string[],
  options: { acceptAmbiguous?: boolean } = {},
): { version: 1; digest: string; ids: string[]; correlations: Correlation[]; yaml: string } {
  const review = discoverApiCorrelation(yaml, recordings);
  if (digest !== review.digest)
    throw Error('Stale API correlation digest. Review the current source and recordings again.');
  const selected = approvalIds(ids, review.candidates.length);
  const matches = review.candidates.filter((c) => selected.has(c.id));
  if (matches.length !== selected.size) throw Error('Unknown API correlation candidate');
  // An ambiguous match is a guess between producers. Approving it must be a deliberate, separate act.
  const guesses = matches.filter((c) => c.ambiguous);
  if (guesses.length && !options.acceptAmbiguous)
    throw Error('Ambiguous API correlation needs explicit acceptance (--accept-ambiguous): ' + guesses.map((c) => c.id).join(', '));

  const plan = apiNativePlan(yaml);
  const doc = parseDocument(yaml, { prettyErrors: false });
  visit(doc, {
    Alias(_, alias) {
      if (!isScalar(alias.resolve(doc)))
        throw Error('Expand shared YAML collections before approving API correlations');
    },
  });
  const byId = new Map<string, { step: ApiNativePlan['steps'][number]; index: number }>();
  const used = new Set<string>();
  let index = 0;
  for (const step of plan.steps) {
    byId.set(step.id, { step, index });
    index += 1 + step.assertions.length;
    for (const name of Object.keys(step.extract ?? {})) used.add(name);
    // Runtime `save` names share the variable namespace; extract rejects a clash.
    for (const check of step.assertions) if (check.save !== undefined) used.add(check.save);
  }
  function append(i: number, field: 'extract' | 'query', key: string, value: string | ResponseSelector) {
    doc.setIn(['scenarios', plan.scenario, 'steps', i, 'request', field, key], doc.createNode(value));
  }

  const provenance: Correlation[] = [];
  // Use discovery order for stable names and YAML regardless of click order.
  for (const match of matches) {
    const from = byId.get(match.producer);
    const to = byId.get(match.consumer);
    if (!from || !to || from.index >= to.index || new URL(from.step.url).origin !== new URL(to.step.url).origin)
      throw Error('API correlation requires an earlier same-origin request');
    const query = (to.step.query ??= {});
    if (Object.keys(query).some((key) => key.toLowerCase() === match.parameter.toLowerCase()))
      throw Error('Conflicting API correlations. Select one source per query parameter.');
    const extract = (from.step.extract ??= {});
    const field = /^(header|location|form|text|xml|html):(.+)$/.exec(match.path);
    const parts = field
      ? (field[1] === 'xml' ? xmlSelector({ xml: field[2] }) : responseSelector({[field[1]]:field[2]},from.step.status))
      : apiCorrelationPath(match.path);
    if (!parts) throw Error('Invalid correlation path');
    let variable = Object.keys(extract).find((name) => isDeepStrictEqual(extract[name], parts));
    if (!variable) {
      const fields = Array.isArray(parts)
        ? parts.filter((part): part is string => typeof part === 'string')
        : [match.parameter];
      variable = variableName(fields.length ? fields : [match.parameter], used);
      used.add(variable);
      extract[variable] = parts;
      append(from.index, 'extract', variable, Array.isArray(parts) ? match.path : parts);
    }
    query[match.parameter] = variable;
    provenance.push({
      id: match.id,
      producer: match.producer,
      extractor: match.path,
      variable,
      transformation: 'none',
      consumer: match.consumer,
      parameter: match.parameter,
      scope: new URL(from.step.url).origin,
      confidence: match.ambiguous ? 'ambiguous' : 'unique',
      evidence: match.evidence,
      alternatives: match.alternatives,
    });
    append(to.index, 'query', match.parameter, '${' + variable + '}');
  }
  const output = doc.toString({ lineWidth: 0 });
  if (!isDeepStrictEqual(apiNativePlan(output), plan))
    throw Error('API correlation edits did not preserve the reviewed plan');
  return { version: 1, digest, ids: matches.map((c) => c.id), correlations: provenance, yaml: output };
}
