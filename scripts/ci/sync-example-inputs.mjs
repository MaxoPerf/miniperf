// Refresh just the old inputs shipped for published commands. Never mirror new files or build output.
import {execFileSync} from 'node:child_process';
import {copyFileSync, readFileSync} from 'node:fs';
import navigation from '../../site/navigation.json' with {type: 'json'};

const {moves} = navigation;
const tracked = execFileSync('git', ['ls-files', '-z', 'examples'], {encoding: 'utf8'}).split('\0');
for (const path of tracked) {
  const prior = path.split('/').slice(0, 2).join('/');
  if (!Object.hasOwn(moves, prior)) continue;
  const source = moves[prior] + path.slice(prior.length);
  if (process.argv.includes('--write')) copyFileSync(source, path);
  else if (!readFileSync(path).equals(readFileSync(source))) throw Error('Stale compatibility input: ' + path);
}
