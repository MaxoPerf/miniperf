#!/usr/bin/env node
/** Writes the summary of the downloads of one CI machine. Usage: node report.mjs <name of the job> */
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const file = join(process.env.RUNNER_TEMP, 'download-cache', 'downloads.ndjson');
if (!existsSync(file)) process.exit(0); // The job ended before its first download.
const lines = readFileSync(file, 'utf8').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
const groups = new Map();
for (const {host, via, why, bytes = 0, error} of lines) {
  const key = [via, host, why ?? ''].join('\n'), group = groups.get(key) ?? {via, host, why, connections: 0, bytes: 0, errors: 0};
  group.connections++;
  group.bytes += bytes;
  if (error) group.errors++;
  groups.set(key, group);
}
const rows = [...groups.values()].sort((a, b) => a.via.localeCompare(b.via) || b.bytes - a.bytes);
const megabytes = via => (rows.filter(row => row.via === via).reduce((sum, {bytes}) => sum + bytes, 0) / 1e6).toFixed(1);
const text = [`### Downloads of ${process.argv[2]}`, '', `Through our proxy: ${megabytes('proxy')} MB. Straight from the source: ${megabytes('source')} MB.`, '',
  '| Host | Way | Connections | MB | Errors |', '| --- | --- | --- | --- | --- |',
  ...rows.map(({host, via, why, connections, bytes, errors}) => `| ${host} | ${via === 'proxy' ? 'proxy' : `source (${why})`} | ${connections} | ${(bytes / 1e6).toFixed(1)} | ${errors || ''} |`), ''].join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
if (process.env.REPORTS) {
  mkdirSync(process.env.REPORTS, {recursive: true});
  writeFileSync(join(process.env.REPORTS, 'downloads.json'), JSON.stringify({job: process.argv[2], rows}));
}
if (rows.some(({why}) => why === 'proxy: 407')) console.log('::warning::The download proxy refused the password CI_CACHE_PASSWORD.');
