import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { catalog, validate, inferVersion, minimumVersion, checkCompatibility } from '../dist/schemas/index.js';
import { renderDocs, renderTypes } from './schema-generated.mjs';

const args = process.argv.slice(2);
const option = key => { const i = args.indexOf(key); if (i < 0) return undefined; if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${key} needs a value`); return args[i + 1]; };
const root = resolve(option('--root') ?? '.');
const base = option('--base');
const read = path => readFile(resolve(root, path), 'utf8');
const hash = data => `sha256:${createHash('sha256').update(data).digest('hex')}`;
const versionCompare = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
const fail = message => { throw new Error(message); };
const current = JSON.parse(await read('schemas/catalog.json'));
if (JSON.stringify(current) !== JSON.stringify(catalog)) fail('catalog differs from runtime canonical schemas');
if (await read('schemas/catalog.d.ts') !== renderTypes(current)) fail('generated declarations drift');
if (await read('docs/schemas.md') !== renderDocs(current)) fail('generated documentation drift');
for (const [kind, suffix] of [['project',''],['lock','-lock'],['bundle','-bundle']]) {
  if (await read('schemas/journey'+suffix+'-v1.schema.json') !== JSON.stringify(current.find(e=>e.id==='journey-'+kind).schema,null,2)+'\n') fail('offline journey schema drift');
}
const identities = new Set();
for (const entry of current) {
  const key = `${entry.id}@${entry.version}`;
  if (identities.has(key)) fail(`duplicate schema ${key}`);
  identities.add(key);
  // CLI startup is lazy. Exercise every compiler here, even without fixtures.
  validate(entry.id, entry.version, null);
  if (!/^\d+\.\d+\.\d+$/.test(entry.version) || !entry.owner || !entry.changes || !entry.producers?.length || !entry.consumers?.length) fail(`incomplete catalog ${key}`);
  if (entry.schema.$id !== `urn:miniperf:${entry.id}:${entry.version}`) fail(`schema ID mismatch ${key}`);
  if (entry.digest !== hash(JSON.stringify(entry.schema))) fail(`digest mismatch ${key}`);
}
const histories = (await readdir(resolve(root, 'schemas/history'))).filter(x => x.endsWith('.json')).sort();
const fixtureFiles = (await readdir(resolve(root, 'schemas/fixtures'))).filter(x => x.endsWith('.json')).sort();
if (!histories.length || !fixtureFiles.length) fail('historical schemas and fixtures required');
for (const file of fixtureFiles) if (!histories.includes(file)) fail(`unpaired fixture file: ${file}`);
if (base) {
  // Git's base tree, not a mutable digest in this checkout, is the immutability anchor.
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', base, '--', 'schemas/history', 'schemas/fixtures'], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  for (const file of files) {
    const prior = execFileSync('git', ['show', `${base}:${file}`], { cwd: root, encoding: 'utf8' });
    if (await read(file) !== prior) fail(`immutable historical file changed: ${file}`);
  }
}
const frozen = new Set();
const examples = [];
for (const file of histories) {
  const old = JSON.parse(await read(`schemas/history/${file}`));
  const fixtures = JSON.parse(await read(`schemas/fixtures/${file}`));
  if (!Array.isArray(old) || !old.length || !Array.isArray(fixtures)) fail(`invalid history or fixture list: ${file}`);
  for (const entry of old) {
    const key = `${entry.id}@${entry.version}`;
    if (frozen.has(key)) fail(`duplicate historical schema ${key}`);
    frozen.add(key);
    if (entry.digest !== hash(JSON.stringify(entry.schema))) fail(`historical digest mismatch ${key}`);
    const retained = current.find(x => x.id === entry.id && x.version === entry.version);
    // Initial operator snapshots predate ownership metadata. Match every frozen field.
    if (!retained || Object.keys(entry).some(k => JSON.stringify(retained[k]) !== JSON.stringify(entry[k])))
      fail(`published version changed or removed: ${key}`);
    if (!fixtures.some(f => f.id === entry.id && f.version === entry.version)) fail(`fixture missing for ${key}`);
  }
  for (const fixture of fixtures) {
    if (!old.some(e => e.id === fixture.id && e.version === fixture.version)) fail(`unregistered fixture ${fixture.id}@${fixture.version}`);
    examples.push(fixture);
  }
}
for (const key of identities) if (!frozen.has(key)) fail(`history missing for ${key}`);

function readers(entry) {
  return current.filter(x => x.id === entry.id && versionCompare(x.version, entry.version) >= 0)
    .sort((a, b) => versionCompare(a.version, b.version));
}
for (const entry of current) {
  const versions = readers(entry);
  if (versions.length === 1) continue;
  // A later minor cannot repair an incompatible intermediate release.
  for (const next of new Set([versions[1], versions.at(-1)])) {
    const errors = checkCompatibility(entry.schema, next.schema, entry.version, next.version, next.changes);
    if (errors.length) fail(`${entry.id}@${entry.version} -> ${next.version}: ${errors.join('; ')}`);
  }
}
for (const fixture of examples) {
  const { id, version, value } = fixture;
  for (const reader of readers(fixture)) {
    const errors = validate(id, reader.version, value);
    if (errors.length) fail(`fixture ${id}@${version} with reader ${reader.version}: ${errors.join('; ')}`);
  }
  // A metadata-only patch can retain the previous wire discriminator.
  const matches = v => v === version || (v.split('.').slice(0, 2).join('.') === version.split('.').slice(0, 2).join('.') && versionCompare(v, version) < 0);
  if (!matches(inferVersion(id, value)) || !matches(minimumVersion(id, value)))
    fail(`fixture does not exercise ${id}@${version}`);
}
console.log(`Schema gate passed: ${current.length} versions, ${histories.length} historical fixture sets${base ? `; base ${base}` : ' (local; pass --base for immutable history)'}.`);
