// Inputs shipped before the topic move (63412586, excluding project READMEs).
// Never derive this list from surviving copies or mirror new files and build output.
import {execFileSync} from 'node:child_process';
import {lstatSync, readFileSync, writeFileSync} from 'node:fs';
import {posix} from 'node:path';
import navigation from '../../site/navigation.json' with {type: 'json'};

const inventory = new URL('../../test/fixtures/legacy-example-inputs.txt', import.meta.url);
const inputs = readFileSync(inventory, 'utf8').trim().split(/\r?\n/);
const files = new Set(execFileSync('git', ['ls-files', '-z', 'examples'],
  {encoding: 'utf8'}).split('\0'));
const write = process.argv.includes('--write');
for (const path of inputs) {
  const prior = path.split('/').slice(0, 2).join('/');
  const source = navigation.moves[prior] + path.slice(prior.length);
  if (!files.has(path)) throw Error('Missing compatibility input: ' + path);
  if (!files.has(source) || !lstatSync(source).isFile()) throw Error('Missing canonical input for ' + path);
  // Only the stock lab is copied out as a standalone project before running its verifier.
  const forward = path.endsWith('/verify.test.mjs') && prior !== 'examples/extension';
  const content = forward ? Buffer.from(`import '${posix.relative(prior, source)}';\n`) : readFileSync(source);
  const target = lstatSync(path, {throwIfNoEntry: false});
  if (target && !target.isFile()) throw Error('Expected a regular compatibility file: ' + path);
  if (target && readFileSync(path).equals(content)) continue;
  if (!write) throw Error('Stale or missing compatibility input: ' + path);
  writeFileSync(path, content);
}
