import {execFile} from 'node:child_process';
import {mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises';
import {basename, delimiter, dirname, join, relative, resolve, sep} from 'node:path';
import {promisify} from 'node:util';
import {durationMs} from '../../plan.js';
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
        if (args[3].isEmpty())
            for (int i = 4; i < args.length; i++)
                classes.add(Class.forName(args[i], false, SuiteRunner.class.getClassLoader()));
        try (PrintWriter report = new PrintWriter(args[0], "UTF-8")) {
            SuiteRunner listener = new SuiteRunner(report);
            long start = System.nanoTime();
            for (long i = 0; i < count; i++) {
                TestNG suite = new TestNG();
                suite.setUseDefaultListeners(false);
                suite.setVerbose(0);
                suite.addListener((ITestNGListener)listener);
                if (args[3].isEmpty()) suite.setTestClasses(classes.toArray(new Class<?>[0]));
                else suite.setTestSuites(Collections.singletonList(args[3]));
                suite.run();
                if (hold > 0 && (System.nanoTime() - start) / 1000000 >= hold) break;
            }
            report.println("complete");
            if (report.checkError()) throw new IOException("Cannot write TestNG result");
        }
    }
}`;

async function listFiles(root:string, suffix:string):Promise<string[]> {
  const result:string[] = [];
  for (const entry of await readdir(root,{withFileTypes:true})) {
    const path = join(root,entry.name);
    if (entry.isDirectory()) result.push(...await listFiles(path,suffix));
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

async function nativeCases(report:string):Promise<FunctionalCase[]> {
  if ((await stat(report)).size > 16 * 1024 * 1024) throw new Error('TestNG report exceeds 16 MiB processing budget');
  const lines = (await readFile(report,'utf8')).trimEnd().split(/\r?\n/);
  if (lines.pop() !== 'complete') throw new Error('Incomplete native TestNG suite');
  const decode = (value:string) => Buffer.from(value,'base64').toString('utf8');
  return lines.map(line => {
    const [status,start,elapsed,method,fullName,assertion,error,trace] = line.split('\t');
    if (!['passed','failed','skipped'].includes(status) || trace === undefined || !method ||
      !Number.isSafeInteger(Number(start)) || !Number.isSafeInteger(Number(elapsed)) || Number(elapsed) < 0) {
      throw new Error('Invalid native TestNG result');
    }
    return {status:status as FunctionalCase['status'],timestampMs:Number(start),elapsedMs:Number(elapsed),
      label:decode(method),caseName:decode(fullName),...(status === 'failed' && {
        failureKind:assertion === 'true' ? 'assertion' as const : 'unknown' as const,
        message:decode(error),stacktrace:decode(trace)})};
  });
}

export async function prepareTestng(dir:string, script:string, cwd:string, java:string,
  settings:Record<string,unknown>, scenario:Record<string,unknown>, load:Record<string,unknown>, signal:AbortSignal) {
  const iterations = load.iterations ?? 0;
  if (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 0) throw new Error('Invalid TestNG iteration count');
  const hold = Math.ceil(durationMs(load['hold-for']));
  if (!Number.isSafeInteger(hold)) throw new Error('Invalid TestNG hold duration');
  const entries = [settings.testngClasspath,settings.path,process.env.CLASSPATH].flatMap(value => {
    if (value === undefined) return [];
    if (typeof value !== 'string') throw new Error('TestNG classpath must be a string');
    return value.split(delimiter);
  });
  const deps = [...entries,...additionalClasspath(settings['additional-classpath']),...additionalClasspath(scenario['additional-classpath'])];
  if (!deps.length) throw new Error('Provide TestNG and its dependencies on CLASSPATH or in additional-classpath');
  const isDir = (await stat(script)).isDirectory();
  const sources = isDir ? await listFiles(script,'.java') : script.endsWith('.java') ? [script] : [];
  const classes = join(dir,'classes'), support = join(dir,'runner');
  const root = sources.length ? classes : script;
  if (!sources.length && typeof settings.testClass !== 'string') throw new Error('TestNG requires Java sources or a prepared testClass');
  const cp = [root,...deps.map(path => resolve(cwd,path))].join(delimiter);
  const target = String(settings['compile-target-java'] ?? '1.8');
  const javac = dirname(java) === '.' ? 'javac' : join(dirname(java), process.platform === 'win32' ? 'javac.exe' : 'javac');
  const compiler = async (out:string, files:string[], version:string) => {
    await mkdir(out);
    try { await compile(javac,['-encoding','UTF-8','-source',version,'-target',version,'-cp',cp,'-d',out,...files],{cwd,signal,maxBuffer:1024*1024}); }
    catch (error) { signal.throwIfAborted(); throw new Error('TestNG compilation failed: ' + String((error as {stderr?:string}).stderr || (error as Error).message).slice(0,4096)); }
  };
  if (sources.length) await compiler(classes,sources,target);
  const helper = join(dir,'SuiteRunner.java');
  await writeFile(helper,runner);
  await compiler(support,[helper],'1.8');
  const xml = load['testng-xml'];
  if (xml !== undefined && typeof xml !== 'string') throw new Error('TestNG testng-xml must be a path');
  let suite = xml ? resolve(cwd,xml) : '';
  if (!suite && settings['autodetect-xml'] !== false) {
    const adjacent = join(dirname(script),'testng.xml');
    try { await stat(adjacent); suite = adjacent; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  if (suite) await stat(suite);
  const names = typeof settings.testClass === 'string' ? [settings.testClass] : suite ? [] :
    (await listFiles(classes,'.class')).filter(path => !['package-info.class','module-info.class'].includes(basename(path)))
      .map(path => relative(classes,path).slice(0,-6).split(sep).join('.'));
  const report = join(dir,'testng-results.tsv');
  return {args:['-cp',[support,cp].join(delimiter),'io.miniperf.testng.SuiteRunner',report,String(iterations),String(hold),suite,...names],
    readCases:() => nativeCases(report)};
}
