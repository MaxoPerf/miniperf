// Download and verify the pinned sources of one tool: node fetch.mjs ab|siege|tsung DEST_DIR
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const [tool, dest] = process.argv.slice(2);
const pins = JSON.parse(await readFile(new URL('sources.json', import.meta.url), 'utf8'));
if (!pins.tools[tool] || !dest) { console.error('usage: fetch.mjs ab|siege|tsung DEST_DIR'); process.exit(2); }
await mkdir(dest, { recursive: true });
for (const name of pins.tools[tool].needs) {
  const { url, sha256 } = pins.sources[name];
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = Buffer.from(await response.arrayBuffer());
      const got = createHash('sha256').update(body).digest('hex');
      if (got !== sha256) { console.error(`${url}: SHA-256 ${got}, expected ${sha256}`); process.exit(1); }
      await writeFile(join(dest, basename(url)), body);
      break;
    } catch (error) {
      if (attempt === 4) { console.error(`${url}: ${error.message}`); process.exit(1); }
      await new Promise(r => setTimeout(r, 5000 * attempt));
    }
  }
}
