import { writeFile } from 'node:fs/promises';
import { catalog } from '../dist/schemas/index.js';
import { renderDocs, renderTypes } from './schema-generated.mjs';
await writeFile('schemas/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
await writeFile('schemas/catalog.d.ts', renderTypes(catalog));
await writeFile('docs/schemas.md', renderDocs(catalog));
await writeFile('schemas/journey-v1.schema.json', JSON.stringify(catalog.find(e=>e.id==='journey-project').schema,null,2)+'\n');
