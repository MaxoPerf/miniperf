// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {toolPins} from '../dist/journey/tool-pins.js';

function setup(t) {
  const parent=mkdtempSync(join(process.cwd(),'.tool-pins-'));
  t.after(()=>rmSync(parent,{force:true,recursive:true}));
  const root=join(parent,'project');
  mkdirSync(root);
  return {root,put(name,body) {
    const file=join(root,name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,body);
  }};
}
const hash=data=>createHash('sha256').update(data).digest('hex');

test('only reachable direct, hook and AI tool declarations and project programs are pinned',t=>{
  const {root,put}=setup(t);
  const files=['tools/shop.ts','db.py','bin/run','util.js','stock.mjs','shared.ts'];
  for(const path of files) put(path,'throw Error("must never load '+path+'")');
  const project={
    tools:{shop:'./tools/shop.ts',sql:{python:'db.py'},cli:{command:'./bin/run'},
      util:{command:'node',args:['util.js']},inventory:{mcp:'stock'},shared:'./shared.ts',unused:'missing.js'},
    hooks:{beforeUser:[{call:'shared.setup'}]},
    mcp:{servers:{stock:{command:'node',args:['./stock.mjs'],env:{KEY:'private'}}}},
    scenarios:{other:{steps:[{call:'unused.run'}]}}
  };
  const scenario={hooks:{after:[{call:'sql.cleanup'}]}};
  const steps=[{transaction:'Shop',steps:[{repeat:2,steps:[
    {if:true,then:[{call:'shop.add',with:{call:'unused.run'}}],else:[{'for-each':[1],do:[{call:'cli.run'}]}]},
    {ai:{instruction:'Check stock',tools:['inventory.count']},hooks:{onFailure:[{call:'util.log'}]}}
  ]}]}];
  const pins=toolPins(root,project,scenario,steps);
  assert.deepEqual(Object.keys(pins).filter(k=>!k.startsWith('@tool/')),files.sort());
  for(const name of files) assert.equal(pins[name],hash('throw Error("must never load '+name+'")'));
  assert.ok(Object.values(pins).every(pin=>/^[a-f0-9]{64}$/.test(pin)));
  assert.doesNotMatch(JSON.stringify(pins),/private|unused|missing/);
  project.mcp.servers.stock={env:{KEY:'private'},args:['./stock.mjs'],command:'node'};
  assert.deepEqual(toolPins(root,project,scenario,steps),pins);
  project.mcp.servers.stock.env.KEY='changed';
  const after=toolPins(root,project,scenario,steps);
  assert.notEqual(after['@tool/inventory'],pins['@tool/inventory']);
  put('db.py','updated');
  assert.equal(toolPins(root,project,scenario,steps)['db.py'],hash('updated'));
});

// feature: toolKeys/package
test('package metadata and entry bytes are pinned without running the module',t=>{
  const {root,put}=setup(t);
  const dir='node_modules/@shop/catalog/';
  const manifest=JSON.stringify({name:'@shop/catalog',version:'1.0.0',exports:'./bin/read.cjs'});
  const code='throw Error("must not execute")';
  put(dir+'package.json',manifest);
  put(dir+'bin/read.cjs',code);
  const pins=toolPins(root,{tools:{catalog:{package:'@shop/catalog'}}},{},[{call:'catalog.read'}]);
  assert.equal(pins[dir+'package.json'],hash(manifest));
  assert.equal(pins[dir+'bin/read.cjs'],hash(code));
});

// feature: toolKeys/command
test('rejects missing declarations, missing dependencies and symlink escapes, including command scripts',t=>{
  const {root,put}=setup(t);
  put('../outside/entry.js','secret');
  symlinkSync(join(root,'../outside'),join(root,'link'),'junction');
  const inspect=spec=>toolPins(root,{tools:{app:spec}},{},[{call:'app.run'}]);
  for(const spec of [undefined,'missing.js','../outside/entry.js','link/entry.js',
    {python:'link/entry.js'},{command:'./link/entry.js'},{command:'node',args:['link/entry.js']},
    {package:'node:fs'},{package:'@missing/catalog'}]) {
    assert.throws(()=>inspect(spec),/tool|workspace/i);
  }
  assert.deepEqual(toolPins(root,{tools:{app:'missing.js'}},{},[]),{});
  assert.deepEqual(Object.keys(inspect({command:process.execPath,args:['-e','console.log(1)']})),['@tool/app']);
});

test('pins interpreter scripts without extensions and ignores URL arguments',t=>{
  const {root,put}=setup(t);
  put('bin/check','exit 0');
  put('bin/python','interpreter');
  put('check.py','pass');
  const tools={
    check:{command:'sh',args:['bin/check','https://example.test/script.js']},
    python:{python:'check.py',interpreter:' ./bin/python '}
  };
  const pins=toolPins(root,{tools},{},[{call:'check.run'},{call:'python.run'}]);
  assert.equal(pins['bin/check'],hash('exit 0'));
  assert.equal(pins['bin/python'],hash('interpreter'));
});
