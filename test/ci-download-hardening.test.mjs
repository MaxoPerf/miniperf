// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {parse} from 'yaml';

// Every CI network step retries transient failures. A red CI must mean the change is wrong.
const files = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});
// A step is one shell text: workflow `run:` blocks plus CI scripts, with `\` continuations joined.
const steps = [];
for (const path of [...files('.github/workflows'), ...files('.github/actions')].filter(p => /\.ya?ml$/.test(p))) {
  const doc = parse(readFileSync(path, 'utf8'));
  const list = doc.runs?.steps ? [{steps: doc.runs.steps}] : Object.values(doc.jobs ?? {});
  for (const job of list) for (const [i, step] of (job.steps ?? []).entries()) {
    if (step.run) steps.push({where: `${path} step ${i + 1} (${step.name ?? ''})`, text: step.run.replace(/\\\n\s*/g, ' '), env: {...doc.env, ...job.env, ...step.env}});
  }
}
for (const path of files('scripts/ci').filter(p => /\.(sh|mjs)$/.test(p) && !p.endsWith('install-fixtures.mjs'))) {
  steps.push({where: path, text: readFileSync(path, 'utf8').replace(/\\\n\s*/g, ' '), env: {}});
}

test('every curl command retries every error', () => {
  const bad = [];
  for (const {where, text} of steps) {
    for (const line of text.split('\n')) {
      for (const part of line.split(/&&|\|\||;|\|/)) {
        if (/(^|[\s(`])curl\s+(-|"?https?:|"?\$)/.test(part) && !(part.includes('--retry-all-errors')&&/--retry\s+\d/.test(part))) bad.push(`${where}: ${part.trim().slice(0, 90)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('every apt call retries, and Playwright --with-deps cannot reach the Microsoft repo', () => {
  const bad = [];
  for (const {where, text} of steps) {
    const apt = /apt-get\s+(-\S+\s+)*(update|install|download|satisfy)|\$\{apt\[@\]\}|--with-deps/.test(text);
    if (apt && !/Acquire::Retries|for i in/.test(text)) bad.push(`${where}: no apt retries`);
    if (/--with-deps/.test(text) && !/packages\\\.microsoft\\\.com' \/etc\/apt\/sources\.list\.d \|\| true; } \| xargs -r sudo rm/.test(text)) bad.push(`${where}: Microsoft apt source stays`);
  }
  assert.deepEqual(bad, []);
});

test('every npm ci and install of registry dependencies sets fetch retries', () => {
  const bad = [];
  for (const {where, text, env} of steps.filter(s => s.where.startsWith('.github'))) {
    if (/\bnpm\s+(ci|install)\b/.test(text) && !env.NPM_CONFIG_FETCH_RETRIES && !/--fetch-retries/.test(text)) bad.push(where);
  }
  assert.deepEqual(bad, []);
});

test('git fetch and clone of external repos retry', () => {
  const bad = steps.filter(({text}) => /git\b.*\b(fetch|clone)\b.*https:\/\//.test(text) && !/for i in/.test(text)).map(s => s.where);
  assert.deepEqual(bad, []);
});
