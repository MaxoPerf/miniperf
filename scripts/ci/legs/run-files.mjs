// Runs those test files of a command leg that the change affects.
//   node scripts/ci/legs/run-files.mjs <leg name, for its files in test-plan.json, or a test file>
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const name = process.argv[2];
const {selected, legs} = JSON.parse(readFileSync('plan.json', 'utf8'));
const files = (legs.find(leg => leg.name === name)?.files ?? [name]).filter(file => selected.includes(file));
console.log(`Running ${files.length} affected test file(s) for ${name}`);
if (files.length) {
  // A hung test or test file fails by name instead of using up the job. The limit covers a whole file too,
  // and the slowest file takes under 4 minutes on Windows.
  const {status, error} = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=600000',
    '--test-reporter=./scripts/ci/require-all-tests.mjs', ...files], {stdio: 'inherit'});
  if (error) throw error;
  process.exitCode = status ?? 1;
}
