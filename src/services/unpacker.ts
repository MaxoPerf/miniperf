import { createWriteStream, existsSync } from 'node:fs';
import {fetch} from '../fetch.js';
import { link, lstat, mkdir, mkdtemp, readdir, realpath, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { LifecycleInstance } from '@maxoperf/miniperf-sdk';
import { extractArchive } from '../tools.js';
import { downloadsDisabled } from '../native-tools.js';

const maxInput = 2 * 1024 ** 3;
interface Options {
  projectDir:string; artifactsDir:string; provisioning?:string; fileSearchPaths?:readonly string[];
  onUnpacked?:(names:Map<string,string>, roots:string[])=>void;
}

async function archivePath(name:string, options:Options, temporary:string, budget:{bytes:number}, signal:AbortSignal) {
  if (/^https?:\/\//i.test(name)) {
    if (downloadsDisabled(process.env)) throw new Error('MINIPERF_DISABLE_DOWNLOADS is set; refusing to download a ZIP');
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const response = await fetch(name, {signal:fetchSignal});
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`ZIP download returned HTTP ${response.status}`);
    }
    const limit = new Transform({transform(chunk, _, next) {
      budget.bytes += chunk.length;
      next(budget.bytes > maxInput ? new Error('ZIP input size limit exceeded') : null, chunk);
    }});
    const reader = response.body.getReader();
    async function* chunks() {
      try {
        for (;;) { const {done, value} = await reader.read(); if (done) return; yield value; }
      } finally { await reader.cancel(); reader.releaseLock(); }
    }
    await pipeline(chunks(), limit, createWriteStream(temporary, {flags:'wx', mode:0o600}), {signal:fetchSignal});
    const url = new URL(name);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = /(?:^|;)\s*filename=(?:"([^"]+)"|([^;]+))/i.exec(disposition);
    const filename = match?.[1] ?? match?.[2]?.trim() ?? (basename(url.pathname) || url.hostname.replaceAll('.','_'));
    if (!filename || /[\\/:<>|?*"\x00-\x1f]|[. ]$/.test(filename) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)) throw new Error('Invalid ZIP download filename');
    return {path:temporary, filename};
  }
  const expanded = name.startsWith('~/') ? join(homedir(), name.slice(2)) : name;
  const paths = isAbsolute(expanded) ? [expanded] :
    [process.cwd(), options.projectDir, ...(options.fileSearchPaths ?? []), options.artifactsDir].map(dir => resolve(dir,expanded));
  for (const path of paths) {
    const info = await stat(path).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    if (info) {
      if (!info.isFile()) throw new Error(`Expected a ZIP file at ${path}`);
      if ((budget.bytes += info.size) > maxInput) throw new Error('ZIP input size limit exceeded');
      return {path};
    }
  }
  throw new Error(`ZIP file not found: ${name}`);
}

/** Publish regular files exclusively, merging directories and refusing pre-existing symlinks. */
async function publish(source:string, target:string, files:string[], dirs:string[], signal:AbortSignal) {
  for (const item of await readdir(source, {withFileTypes:true})) {
    signal.throwIfAborted();
    const from = join(source,item.name), to = join(target,item.name);
    if (item.isDirectory()) {
      try { await mkdir(to,{mode:0o700}); dirs.push(to); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(to)).isDirectory()) throw new Error(`ZIP directory conflicts with ${to}`, {cause:error});
      }
      await publish(from,to,files,dirs,signal);
    } else {
      await link(from,to);
      files.push(to);
    }
  }
}

export function createUnpackerService(spec:Record<string,unknown>, options:Options):LifecycleInstance {
  return {async prepare({signal}) {
    if ((spec['run-at'] ?? 'local') !== (options.provisioning ?? 'local')) return;
    const names = spec.files === undefined ? [] : spec.files;
    if (!Array.isArray(names) || names.length > 256 || !names.every(name => typeof name === 'string' && name.length)) throw new TypeError('unpacker files must be a list of up to 256 ZIP paths');
    if (!names.length) return;
    signal.throwIfAborted();
    const root = await realpath(options.artifactsDir), stage = await mkdtemp(join(root,'.unpacker-'));
    const tree = join(stage,'files'), files:string[] = [], dirs:string[] = [];
    const downloads:{path:string; filename:string}[] = [];
    const readBudget = {bytes:0}, expanded = {count:0, size:0}, replacements = new Map<string,string>();
    try {
      for (const [i,name] of names.entries()) {
        const archive = await archivePath(name,options,join(stage,`archive-${i}`),readBudget,signal);
        await extractArchive(archive.path,tree,'zip',signal,expanded,false);
        if (archive.filename) downloads.push({path:archive.path,filename:archive.filename});
        replacements.set(name,basename(name).slice(0,-4));
      }
      const roots = await readdir(tree);
      for (const {path,filename} of downloads) {
        const ext = extname(filename), stem = basename(filename,ext);
        let target = filename, n = 0;
        while (existsSync(join(tree,target)) || existsSync(join(root,target))) {
          if (++n > 10000) throw new Error('Too many ZIP download filename collisions');
          target = `${stem}-${n}${ext}`;
        }
        await link(path,join(tree,target));
      }
      await publish(tree,root,files,dirs,signal);
      signal.throwIfAborted();
      options.onUnpacked?.(replacements,roots);
    } catch (error) {
      for (const path of files.reverse()) await unlink(path);
      for (const path of dirs.reverse()) await rmdir(path);
      throw new Error(`Could not unpack ZIP resources: ${error instanceof Error ? error.message : String(error)}`,{cause:error});
    } finally { await rm(stage,{recursive:true,force:true}); }
  }, check:() => false};
}

/** Rewrite complete scalar values across the effective config and its compiled plan. */
export function replaceArchiveReferences(roots:object[], replacements:Map<string,string>) {
  const seen = new Set<object>();
  function visit(value:object) {
    if (seen.has(value)) return;
    seen.add(value);
    for (const [key,item] of Object.entries(value)) {
      if (typeof item === 'string' && replacements.has(item)) (value as Record<string,unknown>)[key] = replacements.get(item);
      else if (item && typeof item === 'object') visit(item);
    }
  }
  for (const root of roots) visit(root);
}

/** Relocate first-party file arguments while keeping authored scalar values in the effective config. */
export function unpackedInputs(config:Record<string,unknown>, roots:ReadonlySet<string>, projectDir:string, artifactsDir:string) {
  if (!roots.size) return config;
  function locate(value:unknown) {
    if (typeof value !== 'string' || isAbsolute(value) || value.split(/[\\/]/).includes('..')) return value;
    const candidate = resolve(artifactsDir,value);
    const top = relative(artifactsDir,candidate).split(sep)[0];
    return roots.has(top) && !existsSync(resolve(projectDir,value)) && existsSync(candidate) ? candidate : value;
  }
  const inputs = {...config};
  for (const key of ['script','data-file','errors-file']) if (Object.hasOwn(inputs,key)) inputs[key]=locate(inputs[key]);
  if (Array.isArray(inputs.files)) inputs.files=inputs.files.map(locate);
  if (Array.isArray(inputs['data-sources'])) inputs['data-sources']=inputs['data-sources'].map(source =>
    typeof source === 'string' ? locate(source) : source && typeof source === 'object' && typeof source.path === 'string' ? {...source,path:locate(source.path)} : source);
  return inputs;
}
