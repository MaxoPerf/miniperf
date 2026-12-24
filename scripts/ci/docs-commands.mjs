// Replays the commands published in the docs against the installed CLI: every documented
// subcommand must exist and every documented long option must appear in the CLI's own help.
// Usage: node scripts/ci/docs-commands.mjs [path-to-cli.js]   (default: miniperf on PATH)
import {readFileSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';

const cli = process.argv[2] ? [process.execPath, process.argv[2]] : ['miniperf'];
const help = (...args) => {
  const run = spawnSync(cli[0], [...cli.slice(1), ...args, '--help'], {encoding: 'utf8', shell: process.platform === 'win32' && !process.argv[2]});
  return run.status === 0 ? run.stdout + run.stderr : undefined;
};
const files = ['README.md', ...['docs', 'site/guides', 'site/ref', 'agent-skill'].flatMap(dir =>
  readdirSync(dir, {recursive: true}).filter(name => name.endsWith('.md') && !name.startsWith('evidence')).map(name => join(dir, name)))];
const commands = [];
for (const file of files) {
  let fenced = false;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trimStart().startsWith('```')) { fenced = !fenced; continue; }
    const match = fenced && /^\s*(?:\$ )?miniperf ([a-z][a-z-]*)(?![\w./:-])(.*)$/.exec(line);
    if (match) commands.push({file, group: match[1], flags: [...match[2].matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)/g)].map(flag => flag[1])});
  }
}
const root = help('--all') ?? '';
const all = [root];
const groups = new Map();
const failures = [];
// Read every help text first, so the result does not depend on the order of the pages.
for (const {group} of commands)
  if (!groups.has(group)) { const text = help(group); if (text) all.push(text); groups.set(group, text ?? (root.includes(group) ? root : undefined)); }
for (const {file, group, flags} of commands) {
  const text = groups.get(group);
  if (!text) { failures.push(`${file}: unknown command "miniperf ${group}"`); continue; }
  for (const flag of flags) if (!all.some(known => known.includes(flag))) failures.push(`${file}: "miniperf ${group}" does not document ${flag}`);
}
if (!commands.length) failures.push('no published commands found');
if (failures.length) { console.error([...new Set(failures)].join('\n')); process.exit(1); }
console.log(`${commands.length} published commands match the CLI`);
