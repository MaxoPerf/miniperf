// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {toolPins} from '../dist/journey/tool-pins.js';

function setup(t) {
  const parent=mkdtempSync(join(process.cwd(),'.journey-transitive-'));
  t.after(()=>rmSync(parent,{recursive:true,force:true}));
  const root=join(parent,'project');
  mkdirSync(root);
  function put(path,data) {
    const file=join(root,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,data);
  }
  function inspect(tool='entry.ts') {
    return toolPins(root,{tools:{shop:tool}},{},[{call:'shop.read'}]);
  }
  return {root,put,inspect};
}

const digest=text=>createHash('sha256').update(text).digest('hex');

test('offline TypeScript traversal pins transitive JS and data dependencies, follows cycles and ignores unrelated source',t=>{
  const {put,inspect}=setup(t);
  const files={
    'entry.ts':`
      import type {Options} from './unused.ts';
      import 'node:fs';
      import './side-effect.js';
      import {read} from './sub/index.mts';
      export {get} from './other.cjs';
      export * from './sub/index.mts';
      // import './fake.js'
      const note = "require('./fake.js')";
      export function run(input:Options) { return read(input) }
    `,
    'side-effect.js':"throw Error('must never execute')",
    'sub/index.mts':"export const read=async()=>import(\`../nested.mjs\`)",
    'nested.mjs':"export {run} from './entry.ts';",
    'other.cjs':"module.exports.get = () => require('./lib').get();",
    'lib/index.js':"exports.get=()=>require('../data.json')",
    'data.json':'{"unit":1}'
  };
  for(const [path,content] of Object.entries(files)) put(path,content);
  put('unused.ts','export type Options = number');
  const first=inspect();
  assert.deepEqual(Object.keys(first),['@tool/shop',...Object.keys(files)].sort());
  for(const [path,content] of Object.entries(files)) assert.equal(first[path],digest(content));
  put('unused.ts','export type Options = string');
  assert.deepEqual(inspect(),first);
  put('data.json','{"unit":2}');
  assert.deepEqual(inspect(),{...first,'data.json':digest('{"unit":2}')});
});

test('local requires in package and CLI entry points resolve relative to each importer',t=>{
  const {put,inspect}=setup(t);
  const dir='node_modules/catalog/';
  put(dir+'package.json','{"name":"catalog","main":"entry.js"}');
  put(dir+'entry.js',"const row = require('./row')");
  put(dir+'row.js',"module.exports=require('./payload.json')");
  put(dir+'payload.json','{}');
  assert.equal(inspect({package:'catalog'})[dir+'payload.json'],digest('{}'));
  put('cmd/start.js',"import './row.js'");
  put('cmd/row.js','export const id=1');
  assert.equal(inspect({command:'node',args:['cmd/start.js']})['cmd/row.js'],digest('export const id=1'));
});

test('rejects unpinnable, missing and escaped imports without disclosing specifiers',t=>{
  const {root,put,inspect}=setup(t);
  put('../outside/private.js','module.exports=1');
  symlinkSync(join(root,'../outside'),join(root,'link'),'junction');
  for(const source of [
    "import '../outside/private.js'",
    "export * from './link/private.js'",
    "require('./link/private')",
    "import('./%2e%2e/outside/private.js')",
    "import('file:///private.js')",
    "import('https://example.test/private.js')",
    "require('./private.js')",
    "import(path)",
    "require('./' + name)"
  ]) {
    put('entry.ts',source);
    assert.throws(inspect,error=>/pin tool shop/i.test(error.message)&&!error.message.includes('private'),source);
  }
});

test('directory require pins the selected manifest and main, and ignores similarly named siblings',t=>{
  const {put,inspect}=setup(t);
  put('entry.ts',"require('./lib/')");
  put('lib.js','throw Error("wrong entry")');
  put('lib/package.json','{"main":"./src/start"}');
  put('lib/src/start.js',"module.require('./helper.js')");
  put('lib/src/helper.js','module.exports=2');
  const first=inspect();
  assert.equal(first['lib.js'],undefined);
  assert.equal(first['lib/src/helper.js'],digest('module.exports=2'));
  assert.equal(first['lib/package.json'],digest('{"main":"./src/start"}'));
  put('lib/package.json','{"main":"../lib.js"}');
  assert.equal(inspect()['lib.js'],digest('throw Error("wrong entry")'));
});

test('extensionless Node launch scripts and nested imports from local MCP are inspected',t=>{
  const {put,root}=setup(t);
  put('bin/server',"require('./adapter')");
  put('bin/adapter.js',"import('./mcp.mjs')");
  put('bin/mcp.mjs','export const version=1');
  const config={tools:{stock:{mcp:'local'}},mcp:{servers:{local:{command:process.execPath,args:['bin/server']}}}};
  const pins=toolPins(root,config,{},[{call:'stock.quantity'}]);
  assert.equal(pins['bin/mcp.mjs'],digest('export const version=1'));
});

test('resolves dependencies from the real location and type of a workspace symlink',t=>{
  const {root,put,inspect}=setup(t);
  put('entry.ts',"require('./alias.json')");
  put('lib/real.js',"require('./helper.js')");
  put('lib/helper.js','module.exports=1');
  symlinkSync(join(root,'lib/real.js'),join(root,'alias.json'),'file');
  assert.equal(inspect()['lib/helper.js'],digest('module.exports=1'));
});
