// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync,existsSync,readdirSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
const paths=Object.keys(manifest.exports).map(path=>manifest.name+path.slice(1));

test('the packed package loads with require and import, and CommonJS finds its types',t=>{
  const folder=mkdtempSync(join(tmpdir(),'miniperf-require-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const run=(command,args,cwd=folder)=>execFileSync(command,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],shell:process.platform==='win32'});
  run('npm',['pack','--ignore-scripts','--pack-destination',folder],root);
  const archive=readdirSync(folder).find(name=>name.endsWith('.tgz'));
  run('tar',['-xzf',archive]);
  // The dependencies are the ones of this checkout; the package itself is the packed one.
  const scope=join(folder,'node_modules','@maxoperf');
  mkdirSync(scope,{recursive:true});
  renameSync(join(folder,'package'),join(scope,'miniperf'));
  const installed=join(root,'node_modules');
  for(const name of readdirSync(installed))if(name!=='@maxoperf'&&!name.startsWith('.'))symlinkSync(join(installed,name),join(folder,'node_modules',name),'junction');
  symlinkSync(join(root,'packages','sdk'),join(scope,'miniperf-sdk'),'junction');
  assert.ok(existsSync(join(scope,'miniperf','dist','steps','index.js')));

  writeFileSync(join(folder,'require.cjs'),`const names={};for(const path of ${JSON.stringify(paths)})names[path]=Object.keys(require(path)).filter(name=>name!=='__esModule').sort();console.log(JSON.stringify(names));`);
  writeFileSync(join(folder,'import.mjs'),`const names={};for(const path of ${JSON.stringify(paths)})names[path]=Object.keys(await import(path)).sort();console.log(JSON.stringify(names));`);
  const required=JSON.parse(run(process.execPath,['require.cjs']));
  assert.deepEqual(required,JSON.parse(run(process.execPath,['import.mjs'])));
  assert.ok(required[manifest.name+'/steps'].includes('stepCatalog'));

  writeFileSync(join(folder,'types.ts'),paths.map((path,i)=>`import * as part${i} from '${path}';`).join('\n')+'\n'+
    paths.map((_,i)=>`export const names${i}:string[]=Object.keys(part${i});`).join('\n')+
    `\nimport {stepEntry,type StepEntry} from '${manifest.name}/steps';\nexport const entry:StepEntry|undefined=stepEntry('click');\n`);
  writeFileSync(join(folder,'tsconfig.json'),JSON.stringify({compilerOptions:{module:'commonjs',moduleResolution:'node10',target:'es2022',
    noEmit:true,strict:true,skipLibCheck:true,types:['node']},files:['types.ts']}));
  run(process.execPath,[join(installed,'typescript','bin','tsc'),'-p','.']);
});
