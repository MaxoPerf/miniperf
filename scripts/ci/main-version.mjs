// Allocate one stable npm version per first-parent main commit. Never push a version commit.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const anchor = '8003091f3420b80c4e15a6aeed304e451f67c0fb';
const git = (...args) => execFileSync('git',args,{encoding:'utf8'}).trim();

export function mainVersion(base, distance) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(base) ||
      !Number.isSafeInteger(distance) || distance < 1) throw Error('Invalid npm version or main history');
  const [major,minor,patch] = base.split('.').map(Number);
  const next = patch + distance - 1;
  if (![major,minor,next].every(Number.isSafeInteger)) throw Error('Unsafe npm version');
  return [major,minor,next].join('.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (git('rev-parse','HEAD') !== process.env.GITHUB_SHA || git('rev-parse','--is-shallow-repository') !== 'false')
    throw Error('Expected the complete history of the exact push');
  const distance = Number(git('rev-list','--first-parent','--count',anchor+'..HEAD'));
  if (!distance || git('rev-parse','HEAD~'+distance) !== anchor) throw Error('Missing release anchor on first-parent history');
  const pkg = JSON.parse(readFileSync('package.json'));
  const lock = JSON.parse(readFileSync('package-lock.json'));
  if (pkg.name !== '@maxoperf/miniperf' || pkg.version !== lock.version || pkg.version !== lock.packages[''].version)
    throw Error('Unexpected CLI manifest or lock');
  const version = mainVersion(pkg.version,distance);
  pkg.version = lock.version = lock.packages[''].version = version;
  writeFileSync('package.json',JSON.stringify(pkg,null,2)+'\n');
  writeFileSync('package-lock.json',JSON.stringify(lock,null,2)+'\n');
  console.log(version);
}
