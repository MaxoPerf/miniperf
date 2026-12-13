#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The Windows npm shim is a batch file. Invoke its Node entrypoint with an argument
// vector so spaces and shell metacharacters in offline project paths remain literal.
const windowsNpm=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
const self=fileURLToPath(import.meta.url);
const root=resolve(dirname(self),'..');
function runNpm(args,cwd,env=process.env) {
  const windows=process.platform==='win32';
  const result=spawnSync(windows ? process.execPath : 'npm', windows ? [windowsNpm,...args] : args,{cwd,env,encoding:'utf8',maxBuffer:10*1024*1024});
  if(result.error || result.status!==0) throw new Error(`npm failed: ${(result.stderr || result.error?.message || '').slice(-3000)}`);
  return result.stdout;
}
async function digest(path) {const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
async function files(dir,prefix='') {
  const entries=await readdir(join(dir,prefix),{withFileTypes:true}), result=[];
  for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
    const path=prefix?`${prefix}/${entry.name}`:entry.name;const info=await lstat(join(dir,path));
    if(info.isSymbolicLink())throw new Error(`Links are not supported in bundles: ${path}`);
    if(info.isDirectory()) result.push(...await files(dir,path));
    else if(info.isFile()) result.push({path,sha256:await digest(join(dir,path)),mode:info.mode & 0o777});
    else throw new Error(`Unsupported bundle entry: ${path}`);
  }
  return result;
}
function toolArg(args) {
  if(args.length===0)return undefined;
  if(args.length!==2 || args[0]!=='--tool-cache' || !args[1])throw new Error('Expected --tool-cache <directory>');
  return resolve(args[1]);
}
async function create(destination,toolCache) {
  const dir=resolve(destination);await mkdir(dir);const temp=await mkdtemp(join(tmpdir(),'miniperf-offline-create-'));
  try {
    try { await access(join(root,'dist','cli.js')); await access(join(root,'packages/sdk/dist/index.js')); }
    catch { throw new Error('Build the CLI and SDK before creating a bundle'); }
    await mkdir(join(dir,'packages')); await mkdir(join(dir,'npm-cache'));
    function pack(path) {const output=JSON.parse(runNpm(['pack','--json','--ignore-scripts','--pack-destination',join(dir,'packages')],path));return join(dir,'packages',output[0].filename);}
    const sdk=pack(join(root,'packages/sdk')),cli=pack(root);
    await writeFile(join(temp,'package.json'),JSON.stringify({name:'offline-cache-preparation',version:'1.0.0',private:true}));
    const options=['--ignore-scripts','--no-audit','--no-fund','--cache',join(dir,'npm-cache')];
    const env={...process.env,npm_config_registry:'https://registry.npmjs.org/'};
    // Resolve the actual tarballs as a consumer, then populate npm's cache without unpacking
    // and deleting thousands of node_modules files on the connected preparation machine.
    runNpm(['install','--package-lock-only',...options,sdk,cli],temp,env);
    const lock=JSON.parse(await readFile(join(temp,'package-lock.json'),'utf8'));
    const bundled=new Set(['node_modules/@maxoperf/miniperf','node_modules/@maxoperf/miniperf-sdk']);
    const dependencies=Object.entries(lock.packages).filter(([path])=>path && !bundled.has(path));
    if(dependencies.every(([,entry])=>entry.resolved?.startsWith('https://registry.npmjs.org/') && entry.integrity)) {
      const specs=new Set(dependencies.map(([path,entry])=>(entry.name ?? path.split('node_modules/').at(-1))+'@'+entry.version));
      if(specs.size) runNpm(['cache','add','--prefer-offline',...options,...specs],temp,env);
    } else {
      // Preserve npm's normal resolver for any future non-registry dependency.
      runNpm(['ci',...options],temp,env);
    }
    // Only npm's content-addressed cache is needed; logs may contain private local data.
    for(const entry of await readdir(join(dir,'npm-cache'))) if(entry!=='_cacache') await rm(join(dir,'npm-cache',entry),{recursive:true,force:true});
    if(toolCache) {await files(toolCache);await cp(toolCache,join(dir,'tools'),{recursive:true,errorOnExist:true});}
    await cp(self,join(dir,'install.mjs'));
    const manifest={format:1,platform:process.platform,arch:process.arch,cli:`packages/${basename(cli)}`,sdk:`packages/${basename(sdk)}`,hasTools:!!toolCache,files:await files(dir)};
    await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
    console.log(`Created offline bundle ${dir}`);
  } catch(error) {await rm(dir,{recursive:true,force:true});throw error;} finally {await rm(temp,{recursive:true,force:true});}
}
async function install(bundle,project,toolCache) {
  const dir=resolve(bundle),destination=resolve(project); const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
  if(manifest.format!==1 || !Array.isArray(manifest.files) || manifest.platform!==process.platform || manifest.arch!==process.arch) throw new Error('Unsupported bundle format or platform');
  for(const name of [manifest.cli,manifest.sdk]) if(typeof name!=='string' || !/^packages\/[a-zA-Z0-9._-]+\.tgz$/.test(name))throw new Error('Invalid package path in bundle');
  const actual=(await files(dir)).filter(file=>file.path!=='manifest.json');
  if(JSON.stringify(actual)!==JSON.stringify(manifest.files)) throw new Error('Bundle integrity or digest mismatch');
  await lstat(join(destination,'package.json'));
  if(toolCache && !manifest.hasTools)throw new Error('Bundle has no tool cache');
  if(toolCache) {
    try {await lstat(toolCache);throw new Error('Tool cache destination already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
    await mkdir(dirname(toolCache),{recursive:true});
  }
  const scratch=await mkdtemp(join(tmpdir(),'miniperf-offline-install-'));
  let staging;
  try {
    // Publish only after npm succeeds. Keep the staging directory on the target
    // filesystem so moving the complete cache does not require another copy.
    if(toolCache) {
      staging=await mkdtemp(join(dirname(toolCache),'.miniperf-tools-'));
      await cp(join(dir,'tools'),join(staging,'tools'),{recursive:true,errorOnExist:true,force:false});
    }
    await cp(join(dir,'npm-cache'),join(scratch,'npm-cache'),{recursive:true});
    runNpm(['install','--offline','--ignore-scripts','--no-audit','--no-fund','--cache',join(scratch,'npm-cache'),join(dir,manifest.sdk),join(dir,manifest.cli)],destination,{...process.env,npm_config_registry:'https://registry.npmjs.org/'});
    if(staging) await rename(join(staging,'tools'),toolCache);
  } finally {
    await Promise.all([scratch,staging].filter(Boolean).map(path=>rm(path,{recursive:true,force:true})));
  }
  console.log(`Installed offline packages in ${destination}`);
}
try {
  const supported=process.platform==='win32' ? process.arch==='x64' : ['linux','darwin'].includes(process.platform) && ['x64','arm64'].includes(process.arch);
  if(!supported) throw new Error('Offline bundles require Linux or macOS x64/arm64, or Windows x64');
  const [action,destination,project,...rest]=process.argv.slice(2);
  if(action==='create' && destination) await create(destination,toolArg([...(project?[project]:[]),...rest]));
  else if(action==='install' && destination && project) await install(destination,project,toolArg(rest));
  else throw new Error('Usage: offline-bundle.mjs create <new-dir> [--tool-cache <dir>] | install <bundle> <project> [--tool-cache <new-dir>]');
} catch(error) {console.error(error instanceof Error?error.message:String(error));process.exitCode=1;}
