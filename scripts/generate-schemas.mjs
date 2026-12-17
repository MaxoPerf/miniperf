import { writeFile } from 'node:fs/promises';
import { catalog } from '../dist/schemas/index.js';
import { renderDocs, renderTypes } from './schema-generated.mjs';
await writeFile('schemas/catalog.json', JSON.stringify(catalog, null, 2) + '\n');
await writeFile('schemas/catalog.d.ts', renderTypes(catalog));
await writeFile('docs/schemas.md', renderDocs(catalog));
for (const [kind, suffix] of [['project',''],['lock','-lock'],['bundle','-bundle']]) {
  await writeFile('schemas/journey'+suffix+'-v1.schema.json', JSON.stringify(catalog.find(e=>e.id==='journey-'+kind).schema,null,2)+'\n');
}
