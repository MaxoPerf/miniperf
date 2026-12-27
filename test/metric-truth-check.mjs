// What the target served, and the checks that compare every result with it. Pure: it starts no command and no server.
import assert from 'node:assert/strict';

export const DELAY_MS = 40;
export const BODY = { '/ok': [200, 'x'.repeat(1000)], '/wrong': [200, 'unexpected content'],
  '/missing': [404, '{"error":"missing-item"}'], '/page': [200, '<!doctype html><title>Shop</title><button id="buy">Buy</button>'] };
export const RULES = ['avg-rt>10ms', 'p90>10ms', 'concurrency>=2', 'fail>0', 'fail>10%', 'succ<90%', 'hits>1', 'rc404>0', 'rc2??>0', 'bytes>10', 'avg-lt>1ms', 'avg-ct>5s', 'stdev-rt>5s'];

export const SECRET = 'p@ss w/rd*!~';
/** The spellings that tools write: raw, encodeURIComponent, strict, strict with /, plus, plus with %7E, form-encoded, and Siege's own (only ~ added). */
export const secretForms = (value) => {
  const strict = encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const plus = strict.replaceAll('%20', '+');
  return [...new Set([value, encodeURIComponent(value), strict, strict.replaceAll('%2F', '/'), plus, plus.replaceAll('~', '%7E'),
    encodeURIComponent(value).replaceAll('~', '%7E'), new URLSearchParams([['', value]]).toString().slice(1)])];
};
export const FORMS = secretForms(SECRET);

export const PATHS = { OK: '/ok', MISSING: '/missing', WRONG: '/wrong', PAGE: '/page', DROP: '/drop', BASE: '' };
export const fill = (text, base) => text.replace(/\$(OK|MISSING|WRONG|PAGE|DROP|BASE)(_PATH|_HOST)?/g, (_, name, part) =>
  (part === '_PATH' ? '' : part === '_HOST' ? new URL(base).hostname : base) + PATHS[name]);

export function check({ tier: measured = 'transaction', fails, closes, empty, served, executor, users, arrivals, connects, labels, quiet, exits, also, browser }, { hits, url, verdicts, kpis, errors, exitCode, output }) {
  if (fails) {
    assert.match(output, fails, 'reason');
    return assert.notEqual(exitCode, 0, 'a run that measured nothing fails');
  }
  if (served) assert.ok(hits[served] > 0, `the command sent no request to ${served}`);
  if (empty) return assert.equal(exitCode, 0, 'a run without requests passes');
  if (closes) return assert.equal(exitCode, 0, 'a run survives closed connections');
  // Exit code 3 is the criteria verdict. Any other failure would hide behind it. `exits`: a tool whose own exit code carries
  // the verdict of its failed cases (`dotnet test`), so the run ends failed with that code and still reports every case.
  assert.equal(exitCode, exits ?? (quiet ? 3 : 0), 'exit code');
  const rows = kpis.filter((row) => (row.sample_kind ?? 'transaction') === measured && row.outcome === 'all');
  const count = (row) => row.succ + row.fail;
  // WebdriverIO names a test after the browser that ran it, with its version: the version changes with the image.
  for (const row of rows) row.label = row.label.replace(/^(?:chrome|firefox|MicrosoftEdge|edge)\.[\d_]+\.linux\./, '');
  for (const row of rows) {
    const where = `${row.label} at ${row.timestamp}`;
    for (const field of ['concurrency', 'bytes', 'avg_lt', 'avg_ct', 'avg_rt', 'succ', 'fail'])
      assert.ok(Number.isFinite(row[field]), `${field} is ${row[field]} for ${where}`);
    // Users that arrive at a rate overlap when the machine is slow, so only a fixed number of users is a limit.
    assert.ok(row.concurrency >= 1 && (arrivals || row.concurrency <= users), `${row.concurrency} VUs for ${where}`);
    assert.ok(count(row) > 0 && row.avg_rt < 30 && row.avg_lt <= row.avg_rt + 0.001 && row.avg_ct <= row.avg_rt + 0.001, `impossible sample in ${where}`);
  }
  if (!arrivals) assert.equal(Math.max(...rows.map((row) => row.concurrency)), users, 'peak VUs');
  if (connects) assert.ok(rows.some((row) => row.avg_ct > 0), 'connect time');
  const named = rows.filter((row) => row.label !== 'COMBINED');
  const total = (list, of) => list.reduce((sum, row) => sum + of(row), 0);
  assert.equal(total(rows.filter((row) => row.label === 'COMBINED'), count), total(named, count), 'COMBINED adds up');

  const expected = Object.fromEntries(Object.entries(labels).map(([label, spec]) => [fill(label, url), spec]));
  const seen = [...new Set(named.map((row) => row.label))].sort();
  assert.deepEqual(seen, Object.keys(expected).sort(), 'labels');
  for (const [label, spec] of Object.entries(expected)) {
    const mine = named.filter((row) => row.label === label), n = total(mine, count);
    // The run can end while each user still has one request in flight. Gatling also leaves
    // its last requests out of its own log when the machine is busy.
    const unlogged = users + (executor === 'gatling' ? Math.ceil(hits[spec.path] * 0.15) : 0);
    if (spec.path) assert.ok(n > 0 && n <= hits[spec.path] && n >= hits[spec.path] - unlogged, `${label}: ${n} samples, ${hits[spec.path]} served`);
    if (spec.n) assert.equal(n, spec.n, `${label}: samples`);
    const bytes = total(mine, (row) => row.bytes) / n;
    // No `bytes` or `timed` states that the tool does not report it. When it starts to, say so here.
    const [least, most] = spec.bytes ?? [0, 0];
    assert.ok(bytes >= least && bytes <= most, `${label}: ${bytes} bytes a sample`);
    const delay = DELAY_MS / 1000 - 0.002;
    if (spec.path) assert.ok(spec.instant || mine.every((row) => row.avg_rt >= delay), `${label}: faster than the server`);
    assert.ok(mine.every((row) => (spec.timed ? row.avg_lt >= delay : row.avg_lt === 0)), `${label}: latency`);

    // A refused browser request has its own error row, without a type.
    const failed = errors.filter((row) => row.label === label && row.errorType);
    const failures = total(mine, (row) => row.fail);
    if (!spec.fail) { assert.equal(failures + failed.length, 0, `${label} must pass`); continue; }
    const [code, type, message] = spec.fail;
    assert.equal(failures, n, `${label}: every sample fails`);
    assert.ok(total(failed, (row) => row.sample_count) === n, `${label}: error rows cover every failure`);
    for (const row of failed.filter((row) => !also?.test(row.responseMessage))) {
      assert.ok(code instanceof RegExp ? code.test(row.responseCode) : row.responseCode === code, `${label}: code ${row.responseCode}`);
      assert.equal(row.errorType, type, `${label}: type`);
      assert.match(row.responseMessage, message, `${label}: message`);
    }
  }
  // Steps and requests belong to the transaction they ran in, and each counts once.
  const tier = (kind, label, name) => total(kpis.filter((row) => row.sample_kind === kind && row.outcome === 'all' &&
    row.label === label && (!name || name.test(row.step_label))), (row) => row.count);
  for (const kind of ['step', 'request']) {
    const owners = new Set(kpis.filter((row) => row.sample_kind === kind && row.label !== 'COMBINED').map((row) => row.label));
    for (const owner of owners) assert.ok(expected[owner] || Object.values(expected).some((spec) => spec.owner === owner || url + spec.path === owner), `${kind} rows for unknown label ${owner}`);
  }
  for (const [label, { step, path, instant, owner = label }] of Object.entries(expected)) {
    if (step) assert.equal(tier('step', owner, step), total(named.filter((row) => row.label === label), count), `${label}: steps`);
    if (!browser || instant || !path) continue;
    // Chrome also asks for an icon, which the capture may or may not see.
    const requests = tier('request', owner);
    assert.ok(requests >= hits[path] && requests <= hits[path] + (hits['/favicon.ico'] ?? 0), `${label}: ${requests} requests, ${hits[path]} served`);
    const refused = errors.filter((row) => row.label === owner && !row.errorType);
    assert.equal(total(refused, (row) => row.sample_count), BODY[path][0] < 400 ? 0 : hits[path], `${label}: refused requests`);
  }
  if (browser) assert.equal(tier('request', 'COMBINED'), total([...new Set(Object.entries(expected).map(([label, spec]) => spec.owner ?? label))], (label) => tier('request', label)), 'COMBINED requests add up');
  // How many arriving users overlap varies, and with it the rule on users.
  const varies = arrivals ? RULES.indexOf('concurrency>=2') : -1;
  if (quiet) assert.deepEqual(verdicts?.filter((_, index) => index !== varies), [...RULES.filter((_, index) => index !== varies).map((rule) => !quiet.has(rule)), true], `criteria ${RULES.join(' | ')} | label`);
}

/** The rule results file must agree with the verdict file, rule by rule. Call it with the parsed miniperf-criteria.json of the run.
 *  A rule that must pass and found no data fails in the verdict file and shows `no-data` with `fail: true` in the results file. */
export function checkRuleResults(rules, verdicts) {
  assert.equal(rules.length, verdicts.length, 'one result for each rule');
  rules.forEach((rule, index) => assert.equal(rule.outcome === 'breached' || (rule.outcome === 'no-data' && rule.fail), verdicts[index], `rule ${index + 1}: ${rule.text}`));
}

/** A secret never reaches a file, the terminal, a label or an error message, in any spelling. It shows as ******** instead. */
export function checkSecrets({ exitCode, output, kpis, errors, files }) {
  assert.equal(exitCode, 0, 'a failed test case is a result, not a failed run');
  const shown = [...kpis.map((row) => row.label), ...errors.flatMap((row) => [row.label, row.responseMessage])].filter((text) => typeof text === 'string');
  assert.ok(shown.some((text) => text.includes('********')), 'a hidden value shows as ********, so absence alone proves nothing');
  for (const form of FORMS) {
    assert.ok(!output.includes(form), `${form} in the terminal output`);
    for (const [name, content] of files) assert.ok(!content.includes(form), `${form} in ${name}`);
  }
}
