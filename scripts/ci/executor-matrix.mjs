import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const targets = { JM: 'JMeter', KH: 'k6 HTTP', KB: 'k6 browser', GA: 'Gatling', LO: 'Locust', SE: 'Selenium', PW: 'Playwright' };
// executor-requirements.json v1. Each advertised {target, version, os, arch}
// needs these cases per column, plus browser-action in every k6 browser cell.
// A required row replaces target with cell and adds case and fixtureDigest (SHA-256).
const columns = [
  ['Versions', 'versions'], ['Auto-install + dependencies', 'install'], ['Plugins', 'plugins'],
  ['YAML generation', 'yaml'], ['Native input + export', 'input', 'export'],
  ['Inline extension', 'inline'], ['Native patch', 'patch'],
];
const cases = new Map();
for (const target of Object.keys(targets)) {
  columns.forEach(([, ...names], i) => {
    if (target === 'KB') names.push('browser-action');
    cases.set(target + (i + 1), names);
  });
}
const fields = ['cell', 'version', 'os', 'arch', 'case', 'fixtureDigest'];

class InvalidInput extends Error {}

function requireValid(condition, message) {
  if (!condition) throw new InvalidInput(message);
}

function shape(value, keys, path) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
    path + ' has missing or unexpected fields');
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function host(row, path) {
  requireValid(matches(row.version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2,3}$/), path + ' invalid exact version');
  requireValid(['linux', 'darwin', 'win32'].includes(row.os) && ['x64', 'arm64'].includes(row.arch),
    path + ' invalid host');
}

function key(row, path) {
  host(row, path);
  requireValid(cases.get(row.cell)?.includes(row.case) &&
    matches(row.fixtureDigest, /^[a-f0-9]{64}$/), path + ' invalid case or fixture');
  return JSON.stringify(fields.map(field => row[field]));
}

function inventory(manifest) {
  const name = 'executor-requirements.json';
  shape(manifest, ['schema', 'advertised', 'required'], name);
  requireValid(manifest.schema === 1 && Array.isArray(manifest.advertised) && Array.isArray(manifest.required),
    name + ' invalid schema');
  const expected = new Set();
  const pins = new Map();
  for (const [i, row] of manifest.advertised.entries()) {
    const path = name + ' advertised[' + i + ']';
    shape(row, ['target', 'version', 'os', 'arch'], path);
    host(row, path);
    const { target, version, os, arch } = row;
    requireValid(Object.keys(targets).includes(target), path + ' invalid target');
    if (!pins.has(target)) pins.set(target, new Set());
    pins.get(target).add(version);
    for (const [cell, names] of cases) {
      if (!cell.startsWith(target)) continue;
      for (const item of names) {
        const slot = [cell, item, version, os, arch].join(' ');
        requireValid(!expected.has(slot), path + ' duplicate combination');
        expected.add(slot);
      }
    }
  }
  for (const [target, versions] of pins) requireValid(versions.size >= 2, target + ' needs two exact pins');

  const requirements = new Map();
  for (const [i, row] of manifest.required.entries()) {
    const path = name + ' required[' + i + ']';
    shape(row, fields, path);
    const id = key(row, path);
    const slot = [row.cell, row.case, row.version, row.os, row.arch].join(' ');
    requireValid(expected.delete(slot), path + ' duplicate or unadvertised case');
    requirements.set(id, row);
  }
  if (expected.size) throw new InvalidInput('Missing requirement for ' + expected.values().next().value);
  return requirements;
}

// Proof is an opaque reference. Never resolve it or replay file contents in diagnostics.
function observations(evidence, revision) {
  shape(evidence, ['schema', 'revision', 'results'], 'evidence');
  requireValid(evidence.schema === 1 && Array.isArray(evidence.results), 'evidence invalid schema');
  requireValid(matches(revision, /^(?!0{40})[a-f0-9]{40}$/) && revision === evidence.revision, 'evidence revision mismatch');
  const seen = new Set();
  const attempts = new Map();
  const outcomes = new Map();
  for (const [i, row] of evidence.results.entries()) {
    const path = 'evidence results[' + i + ']';
    shape(row, [...fields, 'source', 'status', 'run', 'attempt', 'proof'], path);
    const id = key(row, path);
    const { source, status, run, attempt, proof } = row;
    requireValid(['ordinary', 'qualification'].includes(source) &&
      ['passed', 'failed', 'skipped', 'unselected'].includes(status), path + ' invalid source or status');
    requireValid([run, attempt].every(n => Number.isSafeInteger(n) && n > 0), path + ' invalid run or attempt');
    requireValid(status === 'unselected' ? proof === null : matches(proof, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/),
      path + ' invalid proof reference');
    const producer = source + ':' + run;
    requireValid(!attempts.has(producer) || attempts.get(producer) === attempt, path + ' mixed attempts');
    attempts.set(producer, attempt);
    const receipt = id + ':' + producer + ':' + attempt;
    requireValid(!seen.has(receipt), path + ' duplicate receipt');
    seen.add(receipt);
    if (!outcomes.has(id)) outcomes.set(id, []);
    outcomes.get(id).push({ source, status, path });
  }
  return outcomes;
}

function gap(rows) {
  if (!rows) return 'missing';
  if (rows.some(row => row.status === 'failed')) return 'failed';
  if (rows.some(row => row.source === 'qualification' && row.status === 'passed')) return;
  if (rows.some(row => row.status === 'skipped')) return 'skipped';
  return rows.every(row => row.status === 'unselected') ? 'unselected' : 'missing qualification';
}

// Offline only. A complete hypothetical run has no authority to promote production cells.
export function reconcile(manifest, evidence, revision) {
  const required = inventory(manifest);
  const outcomes = observations(evidence, revision);
  for (const [id, rows] of outcomes) requireValid(required.has(id), rows[0].path + ' unmatched requirement');
  const report = Object.fromEntries([...cases.keys()].map(cell => [cell, { status: 'missing', gaps: [] }]));
  for (const id of [...required.keys()].sort()) {
    const row = required.get(id);
    const cell = report[row.cell];
    const reason = gap(outcomes.get(id));
    if (reason) cell.gaps.push({ ...row, reason });
    else cell.status = 'verified';
  }
  for (const cell of Object.values(report)) {
    if (cell.gaps.some(row => row.reason === 'failed')) cell.status = 'failed';
    else if (cell.status === 'verified' && cell.gaps.length) cell.status = 'partial';
  }
  return { cells: report, complete: Object.values(report).every(cell => cell.status === 'verified') };
}

function read(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new InvalidInput('Cannot read valid JSON from ' + label);
  }
}

function main() {
  console.log('## MiniPerf local qualification\n');
  console.log('Managed parity: unassessed\n');
  console.log('Mandatory checks: none enforced for this matrix\n');
  console.log('Local coverage: 0 verified, 49 open. Every cell needs trusted native results for each pin and host.');
  console.log('Native input and export each need proof. Every k6 browser cell also needs a browser action.\n');
  console.log('| Target | ' + columns.map(([label]) => label).join(' | ') + ' |');
  console.log('| --- '.repeat(columns.length + 1) + '|');
  for (const [target, label] of Object.entries(targets)) {
    console.log('| ' + label + ' | ' + columns.map((_, i) => target + (i + 1) + ' open').join(' | ') + ' |');
  }

  const name = 'executor-requirements.json';
  const manifest = read(new URL(name, import.meta.url), name);
  requireValid(isDeepStrictEqual(manifest, { schema: 1, advertised: [], required: [] }),
    name + ' must use schema 1 with empty pin and promotion lists');
  const { values } = parseArgs({ options: {
    complete: { type: 'boolean' }, evidence: { type: 'string' }, revision: { type: 'string' },
  } });
  if (values.evidence !== undefined || values.revision !== undefined) {
    requireValid(values.evidence && values.revision, 'Provide both --evidence and --revision');
    const outcomes = observations(read(values.evidence, '--evidence'), values.revision);
    for (const rows of outcomes.values()) {
      const failure = rows.find(row => row.status === 'failed');
      if (failure) throw new InvalidInput(failure.path + ' failed');
    }
    throw new InvalidInput('--evidence is untrusted and cannot qualify any case');
  }
  requireValid(!values.complete, 'Local qualification incomplete. All 49 cells are open.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof InvalidInput ? error.message : 'Executor matrix failed. Check --complete or --evidence <file> --revision <sha>.');
    process.exitCode = 1;
  }
}
