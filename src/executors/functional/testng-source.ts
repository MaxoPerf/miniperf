import {javaArchive, jdkTool, checkJavaHelper} from './java-archive.js';
import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {basename, delimiter, dirname, join, relative, resolve, sep} from 'node:path';
import {promisify} from 'node:util';
import {durationMs} from '../../plan.js';
import {ensureTestngClasspath} from '../../installers/runtimes.js';
import type {FunctionalCase} from './readers.js';

const compile = promisify(execFile);

// The native listener sees configuration failures as well as individual test invocations.
const runner = String.raw`package io.miniperf.testng;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.testng.*;

public class SuiteRunner implements ITestListener, IConfigurationListener {
    private final PrintWriter report;
    SuiteRunner(PrintWriter report) { this.report = report; }

    private static String encode(String value) {
        return Base64.getEncoder().encodeToString(value.getBytes(StandardCharsets.UTF_8));
    }
    private synchronized void record(ITestResult result, String status) {
        Throwable cause = result.getThrowable();
        String method = result.getMethod().getMethodName();
        String full = result.getTestClass().getRealClass().getName() + "." + method;
        StringWriter trace = new StringWriter();
        if (cause != null) cause.printStackTrace(new PrintWriter(trace));
        String message = cause == null ? "" : cause.getClass().getSimpleName() + ": " + cause.getMessage();
        report.println(String.join("\t", status, String.valueOf(result.getStartMillis()),
            String.valueOf(result.getEndMillis() - result.getStartMillis()), encode(method),
            encode(full), String.valueOf(cause instanceof AssertionError), encode(message),
            encode(trace.toString().substring(0, Math.min(trace.getBuffer().length(), 16384)))));
    }
    public void onTestFailure(ITestResult r) { record(r, "failed"); }
    public void onTestSuccess(ITestResult r) { record(r, "passed"); }
    public void onTestSkipped(ITestResult r) { record(r, "skipped"); }
    public void onConfigurationFailure(ITestResult r) { record(r, "failed"); }
    public static void main(String[] args) throws Exception {
        long count = Long.parseLong(args[1]), hold = Long.parseLong(args[2]);
        if (count == 0) count = hold == 0 ? 1 : Long.MAX_VALUE;
        List<Class<?>> classes = new ArrayList<>();
        if (args[3].isEmpty() && args[4].isEmpty())
            for (int i = 5; i < args.length; i++)
                classes.add(Class.forName(args[i], false, SuiteRunner.class.getClassLoader()));
        try (PrintWriter report = new PrintWriter(args[0], "UTF-8")) {
            SuiteRunner listener = new SuiteRunner(report);
            long start = System.nanoTime();
            for (long i = 0; i < count; i++) {
                TestNG suite = new TestNG();
                suite.setUseDefaultListeners(false);
                suite.setVerbose(0);
                suite.addListener((ITestNGListener)listener);
                if (!args[3].isEmpty()) suite.setTestSuites(Collections.singletonList(args[3]));
                else if (!args[4].isEmpty()) suite.setTestJar(args[4]);
                else suite.setTestClasses(classes.toArray(new Class<?>[0]));
                suite.run();
                if (hold > 0 && (System.nanoTime() - start) / 1000000 >= hold) break;
            }
            report.println("complete");
            if (report.checkError()) throw new IOException("Cannot write TestNG result");
        }
    }
}`;

async function listFiles(root:string, suffix:string, signal:AbortSignal):Promise<string[]> {
  signal.throwIfAborted();
  const result:string[] = [];
  for (const entry of await readdir(root,{withFileTypes:true})) {
    const path = join(root,entry.name);
    if (entry.isDirectory()) result.push(...await listFiles(path,suffix,signal));
    else if (entry.isFile() && entry.name.endsWith(suffix)) result.push(path);
  }
  return result.sort();
}

function additionalClasspath(value:unknown):string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(entry => typeof entry === 'string' && entry.length)) {
    throw new Error('TestNG additional-classpath must be a list of paths');
  }
  return value;
}

/** Managed runner images ship TestNG and its dependencies here. */
export const bundledTestngDir = '/opt/maxoperf/testng';
export async function bundledTestngClasspath(dir = bundledTestngDir):Promise<string[]> {
  try { return (await stat(dir)).isDirectory() ? [join(dir,'*')] : []; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

const maxReportBytes = 16 * 1024 * 1024;
const invalid = () => new Error('Invalid native TestNG result');
const utf8 = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});

// Buffer accepts truncated, URL-safe and unpadded encodings. Java's listener
// writes only the canonical padded representation, including empty fields.
function field(value:string) {
  const bytes = Buffer.from(value,'base64');
  if (bytes.toString('base64') !== value) throw invalid();
  try { return utf8.decode(bytes); } catch { throw invalid(); }
}

function millis(text:string) {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0 || String(value) !== text) throw invalid();
  return value;
}

function readCase(line:string):FunctionalCase {
  const fields = line.split('\t',9);
  const [status,start,elapsed,method,fullName,assertion,error,trace] = fields;
  if (fields.length !== 8 || (status !== 'passed' && status !== 'failed' && status !== 'skipped') ||
      (assertion !== 'true' && assertion !== 'false')) throw invalid();
  const timestampMs = millis(start), elapsedMs = millis(elapsed);
  const label = field(method), caseName = field(fullName);
  const message = field(error), stacktrace = field(trace);
  if (timestampMs > 8640000000000000 || !label.trim() || !caseName.endsWith('.'+label) ||
      !caseName.slice(0,-label.length-1).trim()) throw invalid();
  return {status,timestampMs,elapsedMs,label,caseName,...(status === 'failed' && {
    failureKind:assertion === 'true' ? 'assertion' as const : 'unknown' as const,
    message,stacktrace})};
}

/** Decode the complete listener output before publishing any invocation. */
export function readTestngCases(data:Buffer):FunctionalCase[] {
  if (data.length > maxReportBytes) throw new Error('TestNG report exceeds 16 MiB processing budget');
  const cases:FunctionalCase[] = [];
  for (let offset=0; offset<data.length;) {
    const end = data.indexOf(10,offset);
    if (end < 0) break;
    const bytes = data.subarray(offset, data[end-1] === 13 ? end-1 : end);
    let line:string;
    try { line = utf8.decode(bytes); } catch { throw invalid(); }
    offset = end+1;
    if (offset === data.length && line === 'complete') return cases;
    cases.push(readCase(line));
  }
  throw new Error('Incomplete native TestNG suite');
}

// Keep timings and assertion classification for offline replay. Original exception
// text and traces belong to the temporary listener output only.
export async function saveTestngReport(root:string,cases:readonly FunctionalCase[]){
  if(!cases.length)return;
  const encode=(text:string)=>Buffer.from(text).toString('base64');
  const rows=cases.map(item=>[
    item.status,item.timestampMs,item.elapsedMs,encode(item.label),encode(item.caseName!),
    item.failureKind==='assertion','','',
  ].join('\t'));
  const dir=await mkdtemp(join(root,'testng-'));
  const temporary=join(dir,'.writing');
  try{
    await writeFile(temporary,rows.join('\n')+'\ncomplete\n',{flag:'wx',mode:0o600});
    await rename(temporary,join(dir,'testng-results.tsv'));
  }catch(error){
    await rm(dir,{recursive:true,force:true});
    throw error;
  }
}

async function nativeCases(report:string):Promise<FunctionalCase[]> {
  if ((await stat(report)).size > maxReportBytes) throw new Error('TestNG report exceeds 16 MiB processing budget');
  return readTestngCases(await readFile(report));
}

/** The `testng.xml` next to the script, unless `autodetect-xml` is off. */
export async function adjacentSuite(script:string, settings:Record<string,unknown>) {
  if (settings['autodetect-xml'] === false) return '';
  const adjacent = join(dirname(script),'testng.xml');
  try { await stat(adjacent); return adjacent; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return ''; }
}

export async function prepareTestng(dir:string, script:string, cwd:string, java:string,
  settings:Record<string,unknown>, scenario:Record<string,unknown>, load:Record<string,unknown>, signal:AbortSignal, allowDirectClass=false) {
  const iterations = load.iterations ?? 0;
  if (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 0) throw new Error('Invalid TestNG iteration count');
  const hold = Math.ceil(durationMs(load['hold-for']));
  if (!Number.isSafeInteger(hold)) throw new Error('Invalid TestNG hold duration');
  const entries = [settings.testngClasspath,settings.path,process.env.CLASSPATH].flatMap(value => {
    if (value === undefined) return [];
    if (typeof value !== 'string') throw new Error('TestNG classpath must be a string');
    return value.split(delimiter);
  });
  const deps = [...entries,...additionalClasspath(settings['additional-classpath']),...additionalClasspath(scenario['additional-classpath']),...await bundledTestngClasspath()];
  // Without a classpath of the user's, MiniPerf brings TestNG and its libraries.
  if (!deps.length) deps.push(...await ensureTestngClasspath({signal}));
  const isDir = (await stat(script)).isDirectory();
  const sources = isDir ? await listFiles(script,'.java',signal) : script.endsWith('.java') ? [script] : [];
  const archive = sources.length ? javaArchive(dir,settings) : undefined;
  const support = join(dir,'runner');
  const root = archive?.classes ?? script;
  const selected = typeof settings.testClass === 'string' ? [settings.testClass] : undefined;
  const jar = !isDir && script.endsWith('.jar') && !selected ? script : '';
  const prepared = !sources.length && isDir && !selected ? await listFiles(script,'.class',signal) : undefined;
  if (!sources.length && !jar && !selected && !prepared?.length)
    throw new Error('TestNG requires Java sources, compiled classes or a JAR');
  const dependencies = deps.map(path => resolve(cwd,path));
  let cp = [root,...dependencies].join(delimiter);
  const target = String(settings['compile-target-java'] ?? '1.8');
  const javac = jdkTool(java,cwd,'javac');
  const compiler = async (out:string, files:string[], version:string) => {
    await mkdir(out);
    try { await compile(javac,['-encoding','UTF-8','-source',version,'-target',version,'-cp',cp,'-d',out,...files],{cwd,signal,maxBuffer:1024*1024}); }
    catch (error) { signal.throwIfAborted(); throw new Error('TestNG compilation failed: ' + String((error as {stderr?:string}).stderr || (error as Error).message).slice(0,4096)); }
  };
  if (archive) {
    await compiler(root,sources,target);
    cp = [...await archive.pack(java,cwd,signal),...dependencies].join(delimiter);
  }
  // Single selected classes retain TestNG's native exit status and XML
  // reports. In a source directory always load the fresh archive first.
  if (allowDirectClass && selected) {
    const classpath = archive ? cp : settings.testngClasspath + delimiter + script;
    return {args:['-cp',classpath,'org.testng.TestNG','-d',join(dir,'testng'),'-testclass',selected[0]!],
      readCases:undefined};
  }
  await checkJavaHelper(root,'io.miniperf.testng.SuiteRunner',signal);
  const helper = join(dir,'SuiteRunner.java');
  await writeFile(helper,runner);
  await compiler(support,[helper],'1.8');
  const xml = load['testng-xml'];
  if (xml !== undefined && typeof xml !== 'string') throw new Error('TestNG testng-xml must be a path');
  const suite = xml ? resolve(cwd,xml) : await adjacentSuite(script,settings);
  if (suite) await stat(suite);
  // Let TestNG apply suite selectors or discover a JAR without loading unrelated classes first.
  const names = suite || jar ? [] : selected ??
    (prepared ?? await listFiles(root,'.class',signal)).filter(path => !['package-info.class','module-info.class'].includes(basename(path)))
      .map(path => relative(root,path).slice(0,-6).split(sep).join('.'));
  const report = join(dir,'testng-results.tsv');
  return {args:['-cp',[support,cp].join(delimiter),'io.miniperf.testng.SuiteRunner',report,String(iterations),String(hold),suite,jar,...names],
    readCases:() => nativeCases(report)};
}
