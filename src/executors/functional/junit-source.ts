import {javaArchive, jdkTool, checkJavaHelper} from './java-archive.js';
import {execFile} from 'node:child_process';
import {lstat, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {basename, delimiter, join, resolve, sep} from 'node:path';
import {promisify} from 'node:util';
import {durationMs} from '../../plan.js';
import {readJUnitCases, type FunctionalCase} from './readers.js';

type Fields = Record<string,unknown>;
const compile = promisify(execFile);
const maxReport = 16 * 1024 * 1024;

// Keep one Java process under lifecycle control. ConsoleLauncher.main exits
// after one suite. The in-process entry point lets us retain every XML report.
const repeat = `import java.io.PrintWriter;
import java.nio.file.*;
import java.util.Arrays;
import org.junit.platform.console.ConsoleLauncher;

public class MiniPerfJUnit {
    public static void main(String[] args) throws Exception {
        Path dir = Paths.get(args[0]);
        long iterations = Long.parseLong(args[1]), hold = Long.parseLong(args[2]);
        String[] options = Arrays.copyOfRange(args, 3, args.length);
        long start = System.nanoTime(), done = 0;
        int exit = 0;
        do {
            options[options.length - 1] = "--reports-dir=" + dir.resolve(Long.toString(done));
            int code = ConsoleLauncher.run(new PrintWriter(System.out, true),
                new PrintWriter(System.err, true), options).getExitCode();
            if (code != 0 && code != 1) System.exit(code);
            Files.createFile(Files.createDirectories(dir.resolve(Long.toString(done))).resolve(".complete"));
            exit = Math.max(exit, code);
            done++;
        } while ((iterations == 0 || done < iterations)
            && (hold == 0 || (System.nanoTime() - start) / 1000000 < hold));
        Files.write(dir.resolve("complete"), Long.toString(done).getBytes("US-ASCII"));
        System.exit(exit);
    }
}`;

function options(settings:Fields, scenario:Fields, load:Fields) {
  const selectors:string[] = [];
  function items(key:string, fallback?:unknown) {
    const value = Object.hasOwn(load,key) ? load[key] : Object.hasOwn(scenario,key) ? scenario[key] : fallback;
    if (value === undefined) return [];
    const list = typeof value === 'string' ? value.split(',') : value;
    if (!Array.isArray(list) || !list.every(v=>typeof v==='string' && v.trim()))
      throw Error('Invalid JUnit '+key);
    return list.map((v:string)=>v.trim());
  }
  for (const item of items('run-items', settings.testClass)) {
    if (!/^[\w$]+(?:\.[\w$]+)*(?:#[\w$]+(?:\(\))?)?$/.test(item))
      throw Error('JUnit run-items requires class or class#method selectors');
    selectors.push((item.includes('#')?'--select-method=':'--select-class=')+item);
  }
  const filters:string[] = [];
  for (const mode of ['include','exclude']) {
    for (const tag of items(mode+'-categories')) {
      if (!/^[\w$.-]+$/.test(tag)) throw Error('Invalid JUnit category');
      filters.push('--'+mode+'-tag='+tag);
    }
  }
  if (settings['junit-version']!==undefined) {
    const version=String(settings['junit-version']);
    if (!['4','5'].includes(version)) throw Error('Invalid JUnit version');
    filters.push('--include-engine=junit-'+(version==='4'?'vintage':'jupiter'));
  }
  const properties = new Map<string,string>();
  for (const {properties:values} of [settings,scenario,load]) {
    if (values===undefined) continue;
    if (!values || typeof values!=='object' || Array.isArray(values)) throw Error('Invalid JUnit properties');
    for (const [key,value] of Object.entries(values)) {
      if (!/^[\w.-]+$/.test(key) || !['boolean','number','string'].includes(typeof value) || /[\0\r\n]/.test(String(value)))
        throw Error('Invalid JUnit property');
      properties.set(key,'-D'+key+'='+value);
    }
  }
  return {selectors,filters,properties:[...properties.values()]};
}

async function tree(root:string, signal:AbortSignal) {
  const sources:string[] = [], jars:string[] = [], dirs=[root];
  let compiled=false;
  while (dirs.length) {
    signal.throwIfAborted();
    const dir=dirs.pop()!;
    for (const entry of await readdir(dir,{withFileTypes:true})) {
      const file=join(dir,entry.name);
      if (entry.isDirectory()) dirs.push(file);
      if (!entry.isFile()) continue;
      if (file.endsWith('.class')) compiled=true;
      if (file.endsWith('.java')) sources.push(file);
      if (file.endsWith('.jar')) jars.push(file);
    }
  }
  return {compiled,sources:sources.sort(),jars:jars.sort()};
}

async function reports(dir:string, repeated:boolean, start=0) {
  const cases:FunctionalCase[]=[];
  const total=repeated ? Number(await readFile(join(dir,'complete'),'ascii')) : 1;
  if (!Number.isSafeInteger(total) || total < 1) throw Error('Incomplete JUnit run');
  for (let i=start;i<total+start;i++) {
    const root=join(dir,String(i));
    const before=cases.length;
    for (const file of (await readdir(root)).sort()) {
      if (!file.endsWith('.xml')) continue;
      const path=join(root,file), entry=await lstat(path);
      if (!entry.isFile() || entry.size>maxReport) throw Error('Invalid or oversized JUnit report');
      cases.push(...readJUnitCases(await readFile(path,'utf8')));
    }
    if (before===cases.length) throw Error('JUnit produced no native result report');
  }
  return cases;
}

export async function prepareJunit(dir:string, script:string, cwd:string, java:string,
  settings:Fields, scenario:Fields, load:Fields, signal:AbortSignal) {
  signal.throwIfAborted();
  const iterations=load.iterations??0, hold=Math.ceil(durationMs(load['hold-for']));
  if (typeof iterations!=='number'|| !Number.isSafeInteger(iterations)||iterations<0||!Number.isSafeInteger(hold)||hold<0)
    throw Error('Invalid JUnit iteration count or duration');
  const {selectors,filters,properties}=options(settings,scenario,load);
  const target=String(settings['compile-target-java']??'1.8');
  if (!/^(?:1\.8|[89]|[1-9]\d)$/.test(target)) throw Error('Invalid JUnit compile-target-java');
  function path(value:unknown) {
    if (typeof value!=='string' || !value.trim() || /[\0\r\n*]/.test(value) || resolve(cwd,value).includes(delimiter))
      throw Error('Invalid JUnit classpath entry');
    return resolve(cwd,value);
  }
  const jar=path(settings.consoleJar);
  const deps=[settings,scenario].flatMap(row=>{
    const list=row['additional-classpath'];
    if (list===undefined) return [];
    if (!Array.isArray(list)) throw Error('JUnit additional-classpath must be a list of paths');
    return list.map(path);
  });
  const entry=path(script);
  if (!(await lstat(jar)).isFile()) throw Error('JUnit requires a console JAR');
  for (const dep of deps) {
    const info=await lstat(dep);
    if (!info.isFile()&&!info.isDirectory()) throw Error('Invalid JUnit dependency');
  }
  const javac=jdkTool(java,cwd,'javac');
  async function build(files:string[], output:string, cp:string[], version:string) {
    await mkdir(output);
    try {
      await compile(javac,['-proc:none','-encoding','UTF-8','-source',version,'-target',version,
        '-classpath',cp.join(delimiter),'-d',output,...files],{cwd,signal,maxBuffer:1024*1024,timeout:120000});
    } catch (error) {
      signal.throwIfAborted();
      throw Error((error as NodeJS.ErrnoException).code==='ENOENT' ? 'JUnit compilation needs javac' : 'JUnit compilation failed. Check source, dependencies and Java target.');
    }
  }
  const input=await lstat(entry);
  const roots:string[]=[];
  let sources:string[]=[];
  if (input.isDirectory()) {
    const files=await tree(entry,signal);
    // Existing compiled projects may keep the original sources beside bytecode.
    // Selecting a source class or requesting an archive must never run stale sibling bytecode.
    const rebuild=files.sources.length && (settings.testClass!==undefined || settings['jar-name']!==undefined || settings['working-dir']!==undefined);
    if (files.compiled && !rebuild) roots.push(entry);
    else {
      sources=files.sources;
      roots.push(...files.jars.filter(file=>file!==jar).map(path));
    }
  } else if (input.isFile()) {
    if (entry.endsWith('.java')) sources=[entry];
    if (entry.endsWith('.jar')) roots.push(entry);
    if (entry.endsWith('.class')) {
      if (!selectors.length) selectors.push('--select-class='+basename(entry,'.class'));
      const owner=selectors[0]!.split('=')[1]!.split('#')[0]!;
      const suffix=owner.split('.').join(sep)+'.class';
      if (!entry.endsWith(sep+suffix)) throw Error('Select the fully qualified JUnit class');
      roots.push(entry.slice(0,-suffix.length));
    }
  }
  if (sources.length) {
    const suite=javaArchive(dir,settings);
    await build(sources,suite.classes,[jar,...roots,...deps],target);
    roots.unshift(...await suite.pack(java,cwd,signal));
  }
  if (!roots.length) throw Error('JUnit requires Java sources, compiled classes or a JAR');
  if (!selectors.length) {
    for (const root of roots) selectors.push('--scan-class-path='+root);
    if (sources.length) filters.push('--include-classname=.*');
  }
  const output=join(dir,'junit');
  await mkdir(output);
  const consoleArgs=['execute','--class-path',[...roots,...deps].join(delimiter),...selectors,...filters,
    '--disable-banner','--fail-if-no-tests','--reports-dir='+join(output,'0')];
  const repeated=iterations>1 || (iterations===0 && hold>0);
  let args=[...properties,'-jar',jar,...consoleArgs];
  if (repeated) {
    for (const root of roots) await checkJavaHelper(root,'MiniPerfJUnit',signal);
    const source=join(dir,'MiniPerfJUnit.java'), helper=join(dir,'runner');
    await writeFile(source,repeat);
    await build([source],helper,[jar],'1.8');
    args=[...properties,'-cp',[helper,jar].join(delimiter),'MiniPerfJUnit',output,String(iterations),String(hold),...consoleArgs];
  }
  return {args,next:0,sent:0,readCases:()=>reports(output,repeated),
    // The cases of every iteration that has finished, once.
    async drain():Promise<FunctionalCase[]> {
      const batch:FunctionalCase[]=[];
      while (repeated) {
        const marker=await lstat(join(output,String(this.next),'.complete')).catch(error=>{
          if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
        });
        if (!marker) break;
        if (!marker.isFile()) throw Error('Invalid JUnit completion marker');
        batch.push(...await reports(output,false,this.next));
        this.next++;
      }
      this.sent+=batch.length;
      return batch;
    }};
}
