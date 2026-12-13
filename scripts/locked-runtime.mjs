#!/usr/bin/env node
// Build one production installation from the checkout lock and the actual npm tarballs.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

const root=fileURLToPath(new URL('../',import.meta.url));
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=async file=>JSON.parse(await readFile(file,'utf8'));

function npm(cwd,args) {
  const windows=process.platform==='win32';
  const cli=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
  return execFileSync(windows?process.execPath:'npm',[
    ...(windows?[cli]:[]),...args,'--offline','--ignore-scripts','--no-audit','--no-fund',
  ],{cwd,encoding:'utf8',maxBuffer:10*1024*1024});
}

async function install(target) {
  const bytes=await readFile(join(root,'package-lock.json'));
  const {packages,lockfileVersion}=JSON.parse(bytes);
  if(lockfileVersion!==3) throw Error('Expected npm lockfile version 3');
  const project={name:'miniperf-runtime',version:'1.0.0',private:true,dependencies:{}};
  const locked={'':project};
  const receipt={sourceLockSha256:sha256(bytes),packages:{}};
  for(const [path,pkg] of Object.entries(packages)){
    if(path==='' || path==='packages/sdk' || path==='node_modules/@maxoperf/miniperf-sdk' || pkg.dev) continue;
    if(!path.startsWith('node_modules/') || !pkg.integrity?.startsWith('sha512-') ||
        !pkg.resolved?.startsWith('https://registry.npmjs.org/')) throw Error('Unpinned package '+path);
    locked[path]=pkg;
  }
  for(const [path,entry] of [['packages/sdk','dist/index.js'],['','dist/cli.js']]){
    const source=join(root,path);
    await access(join(source,entry));
    const {name,version,dependencies}=await read(join(source,'package.json'));
    const spec=packages[path];
    if(spec.name!==name || spec.version!==version || !isDeepStrictEqual(spec.dependencies,dependencies))
      throw Error('Package differs from lock for '+name);
    const [pack]=JSON.parse(npm(source,['pack','--json','--pack-destination',target]));
    const resolved='file:'+pack.filename;
    project.dependencies[name]=resolved;
    const {workspaces,devDependencies,...production}=spec;
    locked['node_modules/'+name]={...production,resolved,integrity:pack.integrity};
    receipt.packages[name]={version,file:pack.filename,integrity:pack.integrity};
  }
  const lock=JSON.stringify({...project,lockfileVersion,requires:true,packages:locked},null,2)+'\n';
  await writeFile(join(target,'package.json'),JSON.stringify(project)+'\n');
  await writeFile(join(target,'package-lock.json'),lock);
  npm(target,['ci','--omit=dev']);
  const installed=(await read(join(target,'node_modules','.package-lock.json'))).packages;
  for(const [path,pkg] of Object.entries(installed)){
    if(!pkg.integrity || pkg.integrity!==locked[path]?.integrity || pkg.version!==locked[path].version)
      throw Error('Installed package differs from lock for '+path);
  }
  for(const path of Object.keys(locked)){
    if(path && !locked[path].optional && !installed[path]) throw Error('Missing production package '+path);
  }
  receipt.runtimeLockSha256=sha256(lock);
  await writeFile(join(target,'runtime.json'),JSON.stringify(receipt,null,2)+'\n');
}

if(process.argv.length!==3 || !process.argv[2]) throw Error('Usage: locked-runtime.mjs <new directory>');
// Match the root-owned container installation even on group-writable build hosts.
if(process.platform!=='win32') process.umask(process.umask() | 0o022);
const target=resolve(process.argv[2]);
await mkdir(target);
try { await install(target); }
catch(error) { await rm(target,{recursive:true,force:true}); throw error; }
