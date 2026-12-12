import {createHash, randomUUID} from 'node:crypto';
import {constants, closeSync, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, parse as parsePath} from 'node:path';
import {parse, stringify} from 'yaml';
import {z} from 'zod';

const compiler = '1.0.0';
const modes = ['auto','compiled','compile-on-run','runtime'] as const;
export interface CompileOptions {
  file: string;
  scenario: string;
  frozen: boolean;
  signal: AbortSignal;
  provider?: (instruction:string) => Promise<unknown[]>;
  providerId?: string;
  onProviderActions?: (id:string,provider:string)=>void;
  mode?: typeof modes[number];
  /** Hash only. Includes resolved flow pins, page map and compiler settings. */
  dependencies?: unknown;
}

const text = z.string().min(1).max(8192);
const selector = z.union([
  z.strictObject({css:text}), z.strictObject({role:text,name:text}),
  z.strictObject({label:text}), z.strictObject({testId:text}), z.strictObject({text})
]);
const action = z.union([
  z.strictObject({go:text}),
  z.strictObject({click:selector}),
  z.strictObject({wait:selector}),
  z.strictObject({type:z.strictObject({css:text,value:text})}),
  z.strictObject({assertText:z.strictObject({css:text,expected:text})}),
  z.strictObject({press:z.strictObject({css:text,key:text})}),
]);
export const actions = z.array(action).min(1).max(40);
const entry = z.strictObject({
  id:text, sourceHash:text, outputHash:text, provider:text, actions
});
const scenario = z.strictObject({sourceHash:text, steps:z.array(entry)});
const lockSchema = z.strictObject({
  version:z.literal(1), compiler:text, scenarios:z.record(z.string(),scenario)
});
type Lock = z.infer<typeof lockSchema>;
type Entry = z.infer<typeof entry>;
const hash = (value:unknown) => 'sha256:'+createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isMap = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function lockPath(file:string): string {
  const {dir,name} = parsePath(file);
  return join(dir,name+'.lock.yaml');
}

function readLock(path:string): Lock {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4_194_304) throw Error();
    return lockSchema.parse(parse(readFileSync(fd,'utf8'),{maxAliasCount:0}));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {version:1,compiler,scenarios:{}};
    throw Error('Invalid compilation lock. Restore a reviewed version or remove it and recompile.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// A concurrent scenario can finish while the provider runs. Merge only the current
// scenario and reject a superseded compile instead of overwriting newer output.
function publish(path:string, name:string, before:Lock, next:z.infer<typeof scenario>) {
  const latest = readLock(path);
  const old = latest.scenarios[name];
  if (latest.compiler !== compiler) throw Error('Incompatible compilation lock version');
  if (old && hash(old) === hash(next)) return;
  if (JSON.stringify(old) !== JSON.stringify(before.scenarios[name])) throw Error('Compilation superseded by a newer lock');
  latest.scenarios[name] = next;
  const content = stringify(latest,{lineWidth:0});
  if (Buffer.byteLength(content) > 4_194_304) throw Error('Compilation lock exceeds 4 MiB');
  const temp = path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temp,content,{flag:'wx',mode:0o600});
    renameSync(temp,path);
  } finally { rmSync(temp,{force:true}); }
}

function deterministic(line:string): unknown[] | undefined {
  const navigation = /^(?:open|visit|go to|navigate to)\s+(https?:\/\/\S+)$/i.exec(line);
  if (navigation) return [{go:navigation[1]}];
  const click = /^click\s+(?:css\s+(.+)|([#.][\w-]+))$/i.exec(line);
  if (click) return [{click:{css:click[1] ?? click[2]}}];
  const button = /^click (?:the )?button "([^"]+)"$/i.exec(line);
  if (button) return [{click:{role:'button',name:button[1]}}];
  const type = /^type "([^"]+)" into (?:css )?([#.][\w-]+)$/i.exec(line);
  if (type) return [{type:{css:type[2],value:type[1]}}];
  return undefined;
}

function assertSafePrompt(input:string, where:string) {
  const plain = input.replace(/\$\{secret\.[\w.-]+\}/gi,'');
  if (/\b(?:bearer|basic)\s+\S+|\b(?:authorization|token|password|passcode|secret|api[-_ ]?key|cookie)\s*[:=]\s*\S+|https?:\/\/[^\s/]*@|https?:\/\/\S*[?#]/i.test(plain) ||
      /\b(?:type|enter|fill)\b.*\b(?:password|passcode|secret|access token|api key)\b/i.test(plain) && plain === input) {
    throw Error(where+': use a secret reference for sensitive instructions');
  }
}

async function infer(provider:NonNullable<CompileOptions['provider']>, input:string, signal:AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<never>((_,reject)=>{
    stop = () => reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try { return await Promise.race([provider(input), aborted]); }
  finally { signal.removeEventListener('abort',stop); }
}

function validate(output:unknown, instruction:string, where:string): Entry['actions'] {
  const parsed = actions.safeParse(output);
  const invalid = () => Error(where+': invalid or unsafe compiled action');
  if (!parsed.success) throw invalid();
  for (const step of parsed.data) {
    if ('go' in step) {
      if (!URL.canParse(step.go) || !instruction.split(/\s+/).includes(step.go)) throw invalid();
      const url = new URL(step.go);
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw invalid();
    }
    const spec = Object.values(step)[0];
    const fields = typeof spec === 'string' ? [spec] : Object.values(spec) as string[];
    for (const field of fields) {
      for (const ref of field.match(/\$\{[^}]*\}/g) ?? []) {
        if (!instruction.includes(ref)) throw invalid();
      }
    }
    if ('type' in step && !instruction.includes(step.type.value)) throw invalid();
  }
  return parsed.data;
}

/** Compile before resolving any user, dataset or secret values. */
export async function compileSteps(steps:unknown[], options:CompileOptions): Promise<unknown[]> {
  const {file,scenario:name,frozen,signal,provider} = options;
  signal.throwIfAborted();
  if (!name || Object.hasOwn(Object.prototype,name)) throw Error('Invalid compile scenario name');
  const path = lockPath(file);
  const source = readFileSync(file);
  const lock = readLock(path);
  if (lock.compiler !== compiler) throw Error('Incompatible compilation lock version');
  const previous = lock.scenarios[name];
  const base = hash([compiler,name,options.mode ?? 'auto',options.dependencies]);
  const sourceHash = hash([base,steps]);
  const stale = (where:string) => Error(where+': frozen compilation lock is stale or missing. Recompile the project first.');
  if (frozen && previous && previous.sourceHash !== sourceHash) throw stale(name);
  const entries: Entry[] = [];
  const prior = new Map(previous?.steps.map(item => [item.id,item]));
  const ids = new Set<string>();
  let prefix = base;
  let hasAi = false;

  async function visit(list:unknown[], parent:string): Promise<unknown[]> {
    const result:unknown[] = [];
    for (const [index,step] of list.entries()) {
      signal.throwIfAborted();
      const pathId = parent+'['+index+']';
      const where = name+'.'+pathId;
      if (!isMap(step) || !Object.hasOwn(step,'ai')) {
        if (!isMap(step)) { result.push(step); continue; }
        const copy = {...step};
        const branches = ['steps','then','else','otherwise','do'].filter(k => Array.isArray(step[k]));
        prefix = hash([prefix,Object.fromEntries(Object.entries(step).filter(([k])=>!branches.includes(k)))]);
        for (const k of branches) {
          prefix = hash([prefix,k]);
          copy[k] = await visit(step[k] as unknown[],pathId+'.'+k);
        }
        result.push(copy);
        continue;
      }

      hasAi = true;
      if (Object.keys(step).some(k=>!['ai','id','mode','label','save','hooks','directives','instructions'].includes(k))) {
        throw Error(where+': unsupported field alongside AI instruction');
      }
      const ai = typeof step.ai === 'string' ? {instruction:step.ai} : step.ai;
      if (!isMap(ai) || typeof ai.instruction !== 'string' || !ai.instruction.trim()) throw Error(where+': missing AI instruction');
      const instruction = ai.instruction.trim();
      const mode = ai.mode ?? step.mode ?? options.mode ?? 'auto';
      if (!modes.some(value=>value === mode)) throw Error(where+': invalid AI mode');
      const id = step.id ?? pathId;
      if (typeof id !== 'string' || !id || ids.has(id)) throw Error(where+': invalid or duplicate AI step id');
      ids.add(id);
      const inputHash = hash([prefix,step]);
      prefix = inputHash;
      if (mode === 'runtime') {
        result.push({...step,ai:{...ai,mode}});
        continue;
      }
      assertSafePrompt(instruction,where);
      const cached = prior.get(id);
      let compiled:Entry;
      if (mode !== 'compile-on-run' && cached?.sourceHash === inputHash) {
        if (cached.outputHash !== hash(cached.actions)) throw Error(where+': modified compilation lock');
        validate(cached.actions,instruction,where);
        compiled = cached;
      } else {
        if (frozen) throw stale(where);
        let output = deterministic(instruction);
        let provenance = 'native';
        if (!output) {
          if (!provider) throw Error(where+': ambiguous instruction requires a compile provider or an explicit action');
          const directives = ai.directives ?? [];
          if (!Array.isArray(directives) || directives.some(d=>typeof d!=='string')) throw Error(where+': invalid directives');
          const prompt = [...directives,instruction].join('\n');
          assertSafePrompt(prompt,where);
          try {
            output = await infer(provider,prompt,signal);
          } catch {
            signal.throwIfAborted();
            throw Error(where+': compile provider failed');
          }
          signal.throwIfAborted();
          provenance = options.providerId ?? 'provider';
        }
        const resolved = validate(output,instruction,where);
        compiled = {id,sourceHash:inputHash,provider:provenance,outputHash:hash(resolved),actions:resolved};
      }
      if(compiled.provider!=='native') options.onProviderActions?.(id,compiled.provider);
      entries.push(compiled);
      prefix = hash([prefix,compiled.outputHash]);
      for (const [i,action] of compiled.actions.entries()) {
        const {ai:_,mode:__,...metadata} = step;
        if (i > 0) metadata.id = id+'.'+(i+1);
        result.push({...metadata,...action});
      }
    }
    return result;
  }

  const result = await visit(steps,'steps');
  signal.throwIfAborted();
  if (!source.equals(readFileSync(file))) throw Error('Project changed during compilation');
  if (frozen && hasAi && (!previous || previous.steps.length !== entries.length)) throw stale(name);
  if (!frozen && (hasAi || previous)) publish(path,name,lock,{sourceHash,steps:entries});
  return result;
}
