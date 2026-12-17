import type {LifecycleContext,LifecycleInstance} from '@maxoperf/miniperf-sdk';
import {lstat, opendir} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';

const explicit = ['apiritif','junit','testng','mocha','nunit','xunit','pytest','robot'] as const;
export type SeleniumRunner = typeof explicit[number] | 'playwright';
export const seleniumRunnerSettings = Symbol('Selenium delegate module settings');

async function scriptTypes(script: string, signal?: AbortSignal): Promise<Set<string>> {
  // The host can materialize Python suites between create() and prepare().
  // Keep discovery for existing paths, including directories named *.py.
  const stat = await lstat(script).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' && extname(script) === '.py') return undefined;
    throw error;
  });
  if (!stat) return new Set(['.py']);
  if (stat.isFile()) return new Set([extname(script).toLowerCase()]);
  if (!stat.isDirectory()) throw Error('Selenium script must be a regular file or directory');

  const pending = [script];
  const types = new Set<string>();
  let entries = 0;
  while (pending.length) {
    signal?.throwIfAborted();
    const dir = pending.pop()!;
    for await (const entry of await opendir(dir)) {
      signal?.throwIfAborted();
      if (++entries > 10000) throw Error('Selenium discovery exceeds 10000 entries. Select a smaller suite or specify runner.');
      // Never traverse directory symlinks or infer a delegate from a linked file.
      if (entry.isDirectory()) pending.push(join(dir,entry.name));
      else if (entry.isFile()) types.add(extname(entry.name).toLowerCase());
    }
  }
  return types;
}

/** Local Selenium runner selection. An explicit runner bypasses extension discovery. */
export async function seleniumRunner(script:unknown, load:Record<string,unknown>, cwd:string, signal?:AbortSignal):Promise<SeleniumRunner> {
  signal?.throwIfAborted();
  if (script != null && typeof script !== 'string') throw Error('Selenium script must be a path');
  if (load.runner !== undefined) {
    const runner = explicit.find(name => name === load.runner);
    if (!runner) throw Error('Unsupported Selenium runner. Choose ' + explicit.join(', ') + '.');
    if (!script && runner !== 'apiritif') throw Error(runner + ' requires scenario.script');
    return runner;
  }
  if (!script) return 'apiritif';
  const path = resolve(cwd,script);
  const types = await scriptTypes(path,signal);
  if (types.has('.java') || types.has('.jar')) {
    if (load['testng-xml']) return 'testng';
    try {
      const suite = await lstat(join(dirname(path),'testng.xml'));
      if (!suite.isFile()) throw Error('Selenium testng.xml must be a regular file');
      return 'testng';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return 'junit';
    }
  }
  if (types.has('.py')) return 'apiritif';
  if (types.has('.rb')) throw Error('Ruby Selenium suites require RSpec, which is unsupported');
  if (types.has('.js')) return 'mocha';
  if (types.has('.dll') || types.has('.exe')) return 'nunit';
  if (types.has('.ts')) return 'playwright';
  throw Error('Unsupported Selenium script type. Specify the runner for an existing native suite.');
}

/** Native readers, including isolated cohorts, must write to the declared Selenium result partition. */
export function withSeleniumIdentity(module:LifecycleInstance):LifecycleInstance {
  const scope = (ctx:LifecycleContext):LifecycleContext=>({
    ...ctx,
    emit(event) {
      const evidence = event.kind==='failed-exchange' ? event.evidence : undefined;
      if (evidence && typeof evidence==='object')
        return ctx.emit({...event,evidence:{...evidence,executor:'selenium'}});
      return ctx.emit(event.executor === undefined ? event : {...event,executor:'selenium'});
    },
  });
  return {
    prepare:ctx=>module.prepare?.(scope(ctx)),
    startup:ctx=>module.startup?.(scope(ctx)),
    check:ctx=>module.check(scope(ctx)),
    shutdown:ctx=>module.shutdown?.(scope(ctx)),
    postProcess:ctx=>module.postProcess?.(scope(ctx)),
  };
}
