import { writeFile } from 'node:fs/promises';
import { catalog } from '../dist/schemas/index.js';
import { renderDocs, renderTypes } from './schema-generated.mjs';
await writeFile('schemas/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
await writeFile('schemas/catalog.d.ts', renderTypes(catalog));
await writeFile('docs/schemas.md', renderDocs(catalog));
