import {execFile} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {functionalCommand} from '../../prerequisites/functional.js';
import type {FunctionalCase} from './readers.js';

export interface MochaCase {id:string; title:string; fingerprint:string}
const reporter = fileURLToPath(new URL('./mocha-isolation-reporter.cjs',import.meta.url));
const flags = ['--no-config','--no-package','--no-parallel','--forbid-only','--retries','0','--reporter',reporter];
const execute = promisify(execFile);

export async function requireIndependentConfig(cwd:string) {
  if (process.env.MOCHA_OPTIONS?.trim()) throw new Error('MOCHA_OPTIONS requires whole-suite execution without repetition');
  // Mocha searches upwards for rc files and for the nearest package configuration.
  let foundPackage = false;
  for (let dir=cwd;; dir=dirname(dir)) {
    const names = await readdir(dir);
    if (names.some(name => /^\.mocharc\.(?:c?js|ya?ml|jsonc?)$/.test(name))) throw new Error('Mocha config files require whole-suite execution without repetition');
    if (!foundPackage && names.includes('package.json')) {
      foundPackage = true;
      if (Object.hasOwn(JSON.parse(await readFile(join(dir,'package.json'),'utf8')), 'mocha')) throw new Error('Mocha package configuration requires whole-suite execution without repetition');
    }
    if (dir === dirname(dir)) return;
  }
}

export async function discoverMocha(command:string, cwd:string, script:string, signal:AbortSignal):Promise<MochaCase[]> {
  await requireIndependentConfig(cwd);
  if (!(await stat(script)).isFile()) throw new Error('Isolated Mocha requires one test file');
  const dir = await mkdtemp(join(tmpdir(),'miniperf-mocha-'));
  try {
    const manifest = join(dir,'cases.json');
    const invocation = functionalCommand('mocha', command, [...flags,'--dry-run','--reporter-option','manifest='+Buffer.from(manifest).toString('base64url'),'--',script]);
    await execute(invocation.file,invocation.args,{cwd,signal,timeout:30000,maxBuffer:1024*1024});
    if ((await stat(manifest)).size > 16*1024*1024) throw new Error('Mocha discovery exceeds 16 MiB');
    const {cases,fingerprint} = JSON.parse(await readFile(manifest,'utf8'));
    if (!Array.isArray(cases) || !cases.length || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Mocha returned no independent cases');
    if (cases.some(item => !item || !/^[a-f0-9]{64}$/.test(item.id) || typeof item.title !== 'string' || !item.title) ||
        new Set(cases.map(item => item.id)).size !== cases.length) throw new Error('Mocha returned invalid or duplicate case IDs');
    return cases.map(({id,title}) => ({id,title,fingerprint}));
  } finally { await rm(dir,{recursive:true,force:true}); }
}

export function selectedMochaArgs(script:string, dir:string, selection:MochaCase) {
  const pattern = '^'+selection.title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\s\\S])';
  return [...flags,'--grep',pattern,'--reporter-option','caseId='+selection.id,'--reporter-option','fingerprint='+selection.fingerprint,
    '--reporter-option','output='+Buffer.from(join(dir,'native.json')).toString('base64url'),'--',script];
}

export function selectedMochaResult(report:{caseId:string;failures:number;sample:FunctionalCase}, selection:MochaCase, code:number|null):FunctionalCase {
  const {sample} = report;
  if (report.caseId !== selection.id || sample?.label !== selection.title ||
    !Number.isSafeInteger(report.failures) || report.failures < 0 || code !== Math.min(report.failures,255) ||
    !['passed','failed','skipped'].includes(sample.status) || (code === 0) !== (sample.status !== 'failed')) {
    throw new Error('Mocha result differs from the selected native case');
  }
  return sample;
}
