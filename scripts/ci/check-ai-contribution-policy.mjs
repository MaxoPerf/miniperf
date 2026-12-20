import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));

export const files = ['AGENTS.md', 'CONTRIBUTING.md', '.github/pull_request_template.md'];
export const obligations = [
  'offer compiled, compile-on-run, runtime and auto',
  'honoring inherited settings and explicit overrides',
  'Natural prompt shorthand must match explicit ai with equivalent settings',
  'Recognize natural prompts locally by default for every AI-capable test action and directive',
  'The optional `ai:` form accepts settings',
  'Preserve quoted and block scalar content exactly',
  'Compiled predicates must be reusable and deterministic on fresh evidence with zero runtime model calls',
  'reject malformed, ambiguous or unsafe inputs locally without model traffic',
];

export function checkPolicy(read = (file) => readFileSync(resolve(root, file), 'utf8')) {
  const missing = [];
  for (const file of files) {
    const content = read(file);
    for (const obligation of obligations) {
      if (!content.includes(obligation)) missing.push(`${file}: ${obligation}`);
    }
  }
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = checkPolicy();
  if (missing.length) {
    console.error(`Missing AI contribution policy:\n${missing.join('\n')}`);
    process.exitCode = 1;
  } else console.log('AI contribution policy: OK');
}
