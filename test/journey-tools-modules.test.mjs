// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {createTools} from '../dist/journey/tools.js';
import {toolPins} from '../dist/journey/tool-pins.js';

async function workspace(t, files) {
  const root = await mkdtemp(join(process.cwd(), '.journey-tools-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  for(const [name,body] of Object.entries(files)) {
    await mkdir(join(root,name,'..'),{recursive:true});
    await writeFile(join(root,name),body);
  }
  return root;
}

function registry(t, root, tools) {
  const made = createTools({tools},root,new AbortController().signal);
  t.after(()=>made.close());
  return made;
}

const typed = 'export function total(input: {price: number; count: number}): number { return input.price*input.count }\n';

test('a plain TypeScript export runs as a tool without an SDK', async t => {
  const root = await workspace(t,{'shop.ts':typed});
  assert.equal(await registry(t,root,{shop:'./shop.ts'}).call('shop.total',{price:3,count:4},{}),12);
});

test('TypeScript that Node cannot strip fails closed', async t => {
  const root = await workspace(t,{'shop.ts':'enum Kind { A }\nexport const kind = () => Kind.A;\n'});
  await assert.rejects(registry(t,root,{shop:'./shop.ts'}).call('shop.kind',{},{}),/Tool shop\.kind failed/);
});

test('a Node runtime without type stripping names the requirement for a TypeScript tool', async t => {
  const root = await workspace(t,{'shop.ts':typed});
  const script = `import {createTools} from './dist/journey/tools.js';
    const r = createTools({tools:{shop:'./shop.ts'}},${JSON.stringify(root)},new AbortController().signal);
    await r.call('shop.total',{},{}).catch(e=>console.log(e.message)); await r.close();`;
  const {stdout} = await promisify(execFile)(process.execPath,
    ['--no-experimental-strip-types','--input-type=module','-e',script],{timeout:20000});
  assert.match(stdout,/TypeScript tool modules need Node\.js 22\.18 or later/);
});

for(const [shape,exportsField] of [
  ['a string export','./i.js'],
  ['only an import condition',{'.':{types:'./i.d.ts',import:'./i.js'}}],
  ['import condition sugar',{node:{import:'./i.js'}}],
]) test('an installed npm package with '+shape+' runs as a pinned tool', async t => {
  const root = await workspace(t,{
    'node_modules/@shop/catalog/package.json':JSON.stringify({name:'@shop/catalog',version:'1.0.0',type:'module',exports:exportsField}),
    'node_modules/@shop/catalog/i.js':'export const read = ({sku}) => ({sku,stock:2});\n',
  });
  const tools = {catalog:{package:'@shop/catalog'}};
  assert.deepEqual(await registry(t,root,tools).call('catalog.read',{sku:'a'},{}),{sku:'a',stock:2});
  const pins = () => toolPins(root,{tools},{},[{call:'catalog.read'}]);
  const before = pins();
  await writeFile(join(root,'node_modules/@shop/catalog/i.js'),'export const read = () => 0;\n');
  assert.notDeepEqual(pins(),before);
});

test('a package with no importable entry or an entry outside itself is refused', async t => {
  const root = await workspace(t,{
    'node_modules/browser-only/package.json':JSON.stringify({name:'browser-only',exports:{'.':{browser:'./i.js'}}}),
    'node_modules/escape/package.json':JSON.stringify({name:'escape',exports:{'.':{import:'./../../outside.mjs'}}}),
    'outside.mjs':'export const read = () => 1;\n',
  });
  for(const name of ['browser-only','escape','not-installed'])
    await assert.rejects(registry(t,root,{catalog:{package:name}}).call('catalog.read',{},{}),name);
});
