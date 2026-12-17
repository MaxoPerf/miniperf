import {closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, realpathSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';

/** Machine filename used by a package that contributes configuration documents. */
export const packageDefaultsIndex = 'miniperf-configs.json';
export const bundledDefaultsFilename = '10-base-config.yml';

function directories(root:string):string[] {
  try {
    return readdirSync(root,{withFileTypes:true})
      .filter(e=>!e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink()))
      .map(e=>e.name).sort();
  } catch (error) {
    if (['ENOENT','ENOTDIR','EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
}

function inside(root:string, file:string):boolean {
  const part=relative(root,file);
  return !!part && !isAbsolute(part) && part!=='..' && !part.startsWith('..'+sep);
}

function members(directory:string):string[] {
  let index:unknown;
  let root:string;
  try {
    const indexPath=join(directory,packageDefaultsIndex);
    // Nonblocking open prevents a special file from stalling startup.
    const fd=openSync(indexPath,constants.O_RDONLY|constants.O_NONBLOCK);
    try {
      root=realpathSync(directory);
      if (!fstatSync(fd).isFile() || !inside(root,realpathSync(indexPath)) || !statSync(join(root,'package.json')).isFile()) return [];
      index=JSON.parse(readFileSync(fd,'utf8'));
    } finally { closeSync(fd); }
  } catch { return []; }
  if (!Array.isArray(index)) return [];
  const files:string[]=[];
  for (const name of index) {
    // The index reader retains preceding entries and stops this package on a non-string member.
    if (typeof name!=='string') break;
    const file=resolve(root,name);
    if (isAbsolute(name) || !inside(root,file)) throw new Error('Package configuration member must stay within its package');
    let target:string;
    try { target=realpathSync(file); }
    catch (error) { throw new Error(`Error reading package configuration ${name}`,{cause:error}); }
    if (!inside(root,target) || !statSync(target).isFile()) throw new Error('Package configuration member must be a regular file within its package');
    files.push(file);
  }
  return files;
}

/** Discover visible installed npm packages in Node resolution order without importing entrypoints. */
export function installedPackageDefaults(projectDir:string):string[] {
  const roots=new Set([
    ...(createRequire(resolve(projectDir,'package.json')).resolve.paths('miniperf') ?? []),
    ...(createRequire(import.meta.url).resolve.paths('miniperf') ?? []),
  ]);
  const seen=new Set<string>(), files:string[]=[];
  for (const root of roots) {
    if (basename(root)!=='node_modules') continue;
    for (const entry of directories(root)) {
      const names=entry.startsWith('@') ? directories(join(root,entry)).map(child=>join(entry,child)) : [entry];
      for (const name of names) {
        if (seen.has(name)) continue;
        seen.add(name);
        files.push(...members(join(root,name)));
      }
    }
  }
  return files;
}
