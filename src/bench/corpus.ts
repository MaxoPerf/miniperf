import {createHash} from 'node:crypto';
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const allSuites=['browser','api','load','runtime-ai'] as const;
export type Suite=typeof allSuites[number];
export interface BenchCase{suite:Suite;caseId:string;dir:string}
export interface Expected{compileSuccess:boolean;deterministicReplay:boolean;planted?:string;aiDecisions:Array<{instruction:string;expected:unknown[]}>}

/** Repo root holding scripts/ and examples/bench-corpus/. MINIPERF_BENCH_ROOT overrides it (tests, odd layouts). */
export const packageRoot=()=>process.env.MINIPERF_BENCH_ROOT?resolve(process.env.MINIPERF_BENCH_ROOT):fileURLToPath(new URL('../../',import.meta.url));
export const corpusRoot=(root=packageRoot())=>join(root,'examples','bench-corpus');

export function parseSuites(text:string):Suite[]{
  const suites=text.split(',').map(s=>s.trim()).filter(Boolean);
  const bad=suites.find(s=>!(allSuites as readonly string[]).includes(s));
  if(bad||!suites.length)throw new Error('Unknown suite "'+(bad??text)+'". Use '+allSuites.join(', ')+'.');
  return [...new Set(suites)] as Suite[];
}

export function listCases(suites:readonly Suite[],root=corpusRoot()):BenchCase[]{
  return suites.flatMap(suite=>{
    const dir=join(root,suite);
    if(!existsSync(dir))throw new Error('Corpus suite directory is missing: '+dir);
    return readdirSync(dir).filter(id=>statSync(join(dir,id)).isDirectory()).sort().map(caseId=>({suite,caseId,dir:join(dir,caseId)}));
  });
}

function files(dir:string):string[]{
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(join(dir,e.name)):[join(dir,e.name)]);
}

/** sha256 over sorted (relativePath, sha256(contents)) pairs of every file under the selected suites. */
export function corpusHash(suites:readonly Suite[],root=corpusRoot()):string{
  const pairs=suites.flatMap(s=>files(join(root,s))).map(f=>[relative(root,f).split('\\').join('/'),createHash('sha256').update(readFileSync(f)).digest('hex')]).sort((a,b)=>a[0]<b[0]?-1:1);
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

export const readExpected=(caseDir:string):Expected=>JSON.parse(readFileSync(join(caseDir,'expected.json'),'utf8'));
