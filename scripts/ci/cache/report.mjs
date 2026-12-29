#!/usr/bin/env node
/**
 * The downloads of one CI machine: writes a summary and fails on a download that does not go through the cache and is not
 * listed with a reason in direct.json. Usage: node report.mjs <name of the job>
 */
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const dir = join(process.env.RUNNER_TEMP, 'download-cache');
if (!existsSync(join(dir, 'server.log'))) process.exit(0); // The job ended before its first download.
const lines = file => existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }) : [];
const direct = JSON.parse(readFileSync(new URL('direct.json', import.meta.url), 'utf8')).map(({host, why}) => ({host: new RegExp(`^(?:${host})$`, 'i'), why}));
const allowed = host => direct.some(entry => entry.host.test(host)) || hub && /^(.+\.)?docker\.(io|com)$|^docker-images-prod\..+\.amazonaws\.com$/.test(host);
const megabytes = list => Math.round(list.reduce((sum, {bytes = 0}) => sum + bytes, 0) / 1e6);

const downloads = lines('downloads.ndjson');
// Docker asks Docker Hub by itself when our mirror gives no answer: the cache is off or broke off, or a fork has no password.
const hub = downloads.some(({host, status, why, error}) => host === 'docker' && (error || status === 502 && why !== 'cache answered 404'));
// Docker's mirror does not say whether it had the layers.
const docker = downloads.filter(({via, host}) => via === 'cache' && host === 'docker');
const cache = downloads.filter(({via, host}) => via === 'cache' && host !== 'docker'), stored = cache.filter(({hit}) => hit && hit !== 'MISS' && hit !== 'EXPIRED');
const source = downloads.filter(({via}) => via === 'source');
// Two ways to miss the cache: its list does not have the file, or a program asked for a host that nobody listed.
const unknown = source.filter(({why, status, host, path}) => status === 200 && (why === 'not listed' || why === 'cache answered 404') && !allowed(host) && !allowed(host + path));
// After an alias, `question` is the name behind it and `collectedQuestions` starts with the name the program asked for.
const names = lines('names.ndjson').map(({question, collectedQuestions}) => (collectedQuestions?.[0] ?? question?.[0])?.name?.replace(/\.$/, '')).filter(Boolean);
const outside = [...new Set(names)].filter(name => name.includes('.') && !allowed(name)).sort();

const count = list => Object.entries(Object.groupBy(list, ({host, why}) => `${host} (${why})`)).map(([key, all]) => `${key}: ${all.length} files, ${megabytes(all)} MB`).sort();
const text = [`### Downloads of ${process.argv[2]}`, '', '| From | Files | MB |', '| --- | --- | --- |',
  `| Our cache, stored before | ${stored.length} | ${megabytes(stored)} |`, `| Our cache, fetched for this run | ${cache.length - stored.length} | ${megabytes(cache) - megabytes(stored)} |`,
  `| Our cache, Docker images | ${docker.length} | ${megabytes(docker)} |`,
  `| The source | ${source.length} | ${megabytes(source)} |`, '', ...count(source).map(line => '- ' + line), ''].join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
if (process.env.REPORTS) {
  mkdirSync(process.env.REPORTS, {recursive: true});
  writeFileSync(join(process.env.REPORTS, 'downloads.json'), JSON.stringify({job: process.argv[2], stored: megabytes(stored), fetched: megabytes(cache) - megabytes(stored), docker: megabytes(docker), source: megabytes(source), files: downloads.length, direct: count(source), names: outside}));
}
if (source.some(({why}) => why === 'cache answered 401')) console.log('::warning::The download cache refused the password CI_CACHE_PASSWORD.');
if (unknown.length || outside.length) {
  // The next round of a pull request then repeats this job.
  const report = join(process.env.REPORTS ?? '', process.argv[2] + '.ndjson');
  if (process.env.REPORTS && existsSync(report)) appendFileSync(report, JSON.stringify({leg: process.argv[2], ok: false}) + '\n');
  for (const {host, path} of unknown) console.log(`::error::The download cache does not know https://${host}${path}. Add it to scripts/ci/cache/sources.json and to the cache itself.`);
  for (const name of outside) console.log(`::error::This job reached ${name} directly. Download it through the cache (sources.json), or list the host with the reason in scripts/ci/cache/direct.json.`);
  process.exit(1);
}
