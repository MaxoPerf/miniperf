import { constants } from 'node:fs';
import { copyFile, mkdir, open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { gatlingPom } from './gatling-generated.js';

type Obj = Record<string,unknown>;

export function selectedSimulation(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value))
    throw new Error('Gatling simulation must be a fully qualified Java class name');
  return value;
}

async function existsDirectory(path: string) {
  try { return (await stat(path)).isDirectory(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

async function dependencyJars(project: string, value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(path=>typeof path === 'string' && path.length > 0))
    throw new Error('Gatling additional-classpath must be a list of JAR files or directories of JARs');
  const jars: string[] = [];
  for (const name of value) {
    const path = resolve(project, name);
    const info = await stat(path);
    if (info.isFile() && extname(path).toLowerCase() === '.jar') jars.push(path);
    else if (info.isDirectory()) {
      const entries = (await readdir(path,{withFileTypes:true})).filter(entry=>entry.isFile() && entry.name.toLowerCase().endsWith('.jar'));
      if (!entries.length) throw new Error(`Gatling classpath directory contains no JARs: ${name}`);
      jars.push(...entries.map(entry=>join(path,entry.name)).sort());
    } else throw new Error(`Gatling classpath entry must be a JAR or a directory of JARs: ${name}`);
  }
  return jars;
}

const scalaPlugin = `<plugin>
  <groupId>net.alchim31.maven</groupId><artifactId>scala-maven-plugin</artifactId><version>4.8.1</version>
  <configuration><scalaVersion>2.13.16</scalaVersion><recompileMode>all</recompileMode></configuration>
  <executions><execution><goals><goal>testCompile</goal></goals></execution></executions>
</plugin>`;

async function copySources(input: string, stage: string, signal: AbortSignal) {
  const conventional = join(input,'src/test');
  const roots: string[] = [];
  for (const language of ['java','scala']) {
    const source = join(conventional,language);
    if (await existsDirectory(source)) roots.push(source);
  }
  const adjacent = ['java','scala'].includes(basename(input)) && basename(dirname(input)) === 'test';
  const resources = join(roots.length ? conventional : adjacent ? dirname(input) : input,'resources');
  if (!roots.length) roots.push(input);
  let sources = 0, scala = 0, visited = 0;
  async function copyFiles(from: string, subdir: string, resource: boolean) {
    signal.throwIfAborted();
    for (const entry of await readdir(from,{withFileTypes:true})) {
      signal.throwIfAborted();
      const path = join(from,entry.name);
      if (path === stage || (!resource && (path === resources || entry.name.startsWith('.') || ['target','node_modules'].includes(entry.name)))) continue;
      if (++visited > 50_000) throw new Error('Gatling source and resource tree exceeds 50000 entries');
      const name = join(subdir,entry.name);
      if (entry.isDirectory()) await copyFiles(path,name,resource);
      else if (entry.isSymbolicLink()) throw new Error(`Gatling input tree contains a symbolic link: ${relative(input,path)}`);
      else if (!entry.isFile()) throw new Error(`Gatling input contains a special file: ${relative(input,path)}`);
      else {
        const ext = extname(entry.name);
        if (!resource && ext !== '.java' && ext !== '.scala') continue;
        const language = ext === '.scala' ? 'scala' : 'java';
        const target = join(stage,'src/test',resource ? 'resources' : language,name);
        await mkdir(dirname(target),{recursive:true});
        await copyFile(path,target,constants.COPYFILE_EXCL);
        if (!resource) { sources++; if (language === 'scala') scala++; }
      }
    }
  }
  for (const root of roots) {
    if (await realpath(root) !== root) throw new Error('Gatling source subtree must not contain a symbolic link');
    await copyFiles(root,'',false);
  }
  if (!sources) throw new Error('Gatling source directory contains no Java or Scala sources');
  if (scala && scala !== sources) throw new Error('Mixed Java and Scala source trees need a native build');
  if (await existsDirectory(resources)) {
    if (await realpath(resources) !== resources) throw new Error('Gatling resource subtree must not contain a symbolic link');
    await copyFiles(resources,'',true);
  }
  return scala > 0;
}

// Classpath entries use generated names so authored path text cannot become Maven XML or properties.
export async function nativeInputPom(input: string, project: string, stage: string, scenario: Obj, module: Obj, signal: AbortSignal) {
  const jars: string[] = [];
  let scala = false;
  if ((await stat(input)).isDirectory()) scala = await copySources(await realpath(input),await realpath(stage),signal);
  else if (extname(input) === '.scala') {
    scala = true;
    const directory = join(stage,'src/test/scala');
    await mkdir(directory,{recursive:true});
    await copyFile(input,join(directory,basename(input)));
  }
  else if (extname(input).toLowerCase() === '.jar') jars.push(input);
  else throw new Error('Gatling standalone input requires a compiled JAR, Scala source or source directory');

  const staged=await stageJars(jars,project,stage,scenario,module,signal);
  const dependencies = staged.map((path,i)=>`<dependency><groupId>local.miniperf.inputs</groupId><artifactId>input-${i}</artifactId><version>1</version><scope>system</scope><systemPath>\${project.basedir}/${path}</systemPath></dependency>`);
  const pom = gatlingPom.replace('</dependencies>',dependencies.join('\n') + '</dependencies>');
  return scala ? pom.replace('</plugins>',scalaPlugin+'</plugins>') : pom;
}

export async function stageJars(jars:string[],project:string,stage:string,scenario:Obj,module:Obj,signal:AbortSignal){
  jars.push(...await dependencyJars(project,scenario['additional-classpath']), ...await dependencyJars(project,module['additional-classpath']));
  const unique = new Set<string>();
  const staged: string[] = [];
  await mkdir(join(stage,'lib'));
  for (const jar of jars) {
    signal.throwIfAborted();
    const path = await realpath(jar);
    if (unique.has(path)) continue;
    const id = 'input-' + unique.size;
    unique.add(path);
    await copyFile(path,join(stage,'lib',id+'.jar'));
    staged.push('lib/'+id+'.jar');
  }
  return staged;
}

export async function nativeInputFailure(directory: string, selected: string, generated = false) {
  // Native compiler output can be very large. Only expose recognized error categories.
  let tail = '';
  for (const name of ['stdout.log','stderr.log']) {
    const handle = await open(join(directory,name),'r');
    try {
      const {size} = await handle.stat();
      const last = Buffer.alloc(Math.min(size,32 * 1024));
      const {bytesRead} = await handle.read(last,0,last.length,size - last.length);
      tail += last.toString('utf8',0,bytesRead);
    } finally { await handle.close(); }
  }
  if (generated) {
    const missing = /Gatling row missing session variable ([A-Za-z_][A-Za-z0-9_]*)/.exec(tail);
    if (missing) return `Gatling row missing session variable ${missing[1]}`;
    const source = /Feeder csv\(miniperf-data-(\d+)\.csv\) is now empty, stopping engine/.exec(tail);
    return source ? `Gatling data source ${Number(source[1]) + 1} exhausted its queue` : undefined;
  }
  if (/NoSuchMethodError: .*io\.gatling\./.test(tail)) return 'Gatling simulation API mismatch. Check the JAR build version and modules.gatling.version';
  if (tail.includes('more than 1 simulation is available')) return 'Ambiguous Gatling simulations. Set scenario.simulation to the fully qualified class name';
  if (tail.includes('No simulations to run')) return 'No Gatling simulation found on the staged classpath';
  if (selected && (tail.includes('ClassNotFoundException: ' + selected) || tail.includes('Class ' + selected + ' not found')))
    return `Gatling simulation class not found: ${selected}`;
  if (/scala-maven-plugin:4\.8\.1[^\n]*could not be resolved/i.test(tail))
    return 'Offline Gatling Scala build requires scala-maven-plugin 4.8.1 and scala-compiler 2.13.16 in the local Maven repository';
  if (tail.includes('scala-maven-plugin:4.8.1:testCompile')) return 'Gatling Scala compilation failed';
}
