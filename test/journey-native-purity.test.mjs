// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// The native journey engine must reach no legacy runner, generated Python or Selenium driver. Walk its relative import closure (static and dynamic) in the built output.
const dist=fileURLToPath(new URL('../dist/',import.meta.url));
const legacy=['b','zt'].join('');
const forbidden=new RegExp(`(?:^|[\\/'"\\s_.-])(?:${legacy}|selenium|webdriver|python|pytest)(?:[\\/'"\\s_.-]|$)`,'i');
// The table of pinned downloads also lists the wheels of Python engines. It is data, and the engine takes only its browser and video rows.
const data='installers/python-lock.json';
// Line-anchored so generated-code templates inside strings are not mistaken for imports.
const edge=/^(?:import|export)\b[^;'"\n]*?['"](\.{1,2}\/[^'"]+)['"]|(?:await\s+|\()import\(\s*['"](\.{1,2}\/[^'"]+)['"]/gm;

export function closure(entry,read=file=>readFileSync(file,'utf8')){
  const seen=new Map(),queue=[resolve(entry)];
  while(queue.length){
    const file=queue.pop();
    if(seen.has(file))continue;
    const source=read(file);
    seen.set(file,source);
    for(const m of source.matchAll(edge))queue.push(resolve(dirname(file),m[1]??m[2]));
  }
  return seen;
}

test('native journey engine closure has no legacy runner, Python or Selenium reference',()=>{
  const files=closure(dist+'journey/engine.js');
  assert.ok(files.size>10,'closure follows the engine imports: '+files.size);
  const hits=[];
  for(const [file,source] of files){
    const name=relative(dist,file);
    if(name===data)continue;
    if(forbidden.test(name))hits.push(name);
    for(const m of source.matchAll(edge))if(forbidden.test(m[1]??m[2])&&relative(dist,resolve(dirname(file),m[1]??m[2]))!==data)hits.push(name+' -> '+(m[1]??m[2]));
  }
  assert.deepEqual(hits,[]);
});

test('the detector flags a planted legacy-runner import so the check cannot pass vacuously',()=>{
  const files=closure('/virtual/engine.js',file=>file.endsWith('engine.js')
    ?"import {x} from './adapters/"+legacy+"-runner.js';":'');
  assert.ok([...files.keys()].some(name=>forbidden.test(name)));
});
