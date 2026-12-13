import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { satisfies, valid, gte } from 'semver';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function scaffold(destination, typescript, bundled) {
  const sdkImport = bundled ? '@maxoperf/miniperf/sdk' : '@maxoperf/miniperf-sdk';
  const peerDependencies = bundled ? {'@maxoperf/miniperf':'^0.1.1'} : {'@maxoperf/miniperf-sdk':'^0.1.0'};
  const dir = resolve(destination);
  const name = basename(dir);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error('Directory name must be a lowercase npm package name');
  await mkdir(dir); // Refuse to overwrite an existing project.
  const pkg = {name, version:'0.1.0', type:'module', exports:'./index.js', files:['index.js'], peerDependencies};
  if (typescript) {
    pkg.exports = { '.': { types: './dist/index.d.ts', import: './dist/index.js', default: './dist/index.js' } };
    pkg.files = ['dist'];
    pkg.scripts = { build: 'tsc -p tsconfig.json', prepack: 'npm run build' };
    pkg.devDependencies = { '@types/node': '^22.15.0', typescript: '~5.9.3' };
    const tsconfig = { compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2022'], types: ['node'],
      strict: true, noEmitOnError: true, declaration: true, sourceMap: true, inlineSources: true,
      rootDir: 'src', outDir: 'dist',
    }, include: ['src/**/*.ts'] };
    await mkdir(join(dir, 'src'));
    const template = await readFile(new URL('./templates/executor.ts.template', import.meta.url), 'utf8');
    await writeFile(join(dir, 'src/index.ts'), template.replace('__PLUGIN_ID__', JSON.stringify(name)).replace('@maxoperf/miniperf-sdk',sdkImport), {flag:'wx'});
    await writeFile(join(dir, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`, {flag:'wx'});
  }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, {flag:'wx'});
  if (!typescript) await writeFile(join(dir, 'index.js'), `/** @type {import('${sdkImport}').Plugin} */\nexport default {\n  manifest: { id: ${JSON.stringify(name)}, packageVersion: '0.1.0', sdkVersion: '^0.1.0', configSchema: { type: 'object' }, hooks: ['check'], sampleKinds: ['request'], controls: [], capabilities: [] },\n  contributions: {\n    executors: { hello: { create() { return { async check(context) { await context.emit({ kind: 'request', timestamp: Date.now() }); return true; } }; } } },\n    reporters: { output: { onSample(sample) { console.log(sample.kind); } } },\n    panels: { overview: { renderView() { return 'Hello from the extension'; } } }\n  }\n};\n`, {flag:'wx'});
  console.log(`Created ${dir}`);
}
const json = async file => JSON.parse(await readFile(resolve(file), 'utf8'));
function flags(args) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--valid', '--invalid', '--capabilities', '--previous-lock', '--lock'].includes(args[i]) || !args[i + 1] || result[args[i]] !== undefined) throw new Error(`Invalid option ${args[i]}`);
    result[args[i]] = args[i + 1];
  }
  return result;
}
async function bounded(name, callback, timeout = 2000) {
  let timer;
  try { return await Promise.race([Promise.resolve().then(callback), new Promise((_, reject) => {timer = setTimeout(() => reject(new Error(`${name} timed out`)), timeout);})]); }
  catch (error) { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
  finally { clearTimeout(timer); }
}
function validSample(event, declared) {
  if (!event || !Number.isFinite(event.timestamp)) return false;
  if (event.kind !== 'observation') return declared.includes(event.kind);
  const nonnegative = value => Number.isFinite(value) && value >= 0;
  if (!declared.includes('observation') && !declared.includes(event.sampleKind)) return false;
  if (!['transaction', 'request', 'step'].includes(event.sampleKind) || !['passed', 'failed_assertion', 'failed_error_code'].includes(event.outcome)) return false;
  if (![event.scenarioId, event.executor, event.label].every(value => typeof value === 'string' && value.length)) return false;
  if (!Number.isSafeInteger(event.timestampMs) || event.timestampMs < 0 || (event.elapsedMs !== null && !nonnegative(event.elapsedMs))) return false;
  if ([event.scenarioRef, event.stepLabel, event.responseCode].some(value => value !== undefined && typeof value !== 'string')) return false;
  if ([event.bytes, event.latencyMs, event.connectMs, event.concurrency].some(value => value !== undefined && !nonnegative(value))) return false;
  if (event.concurrency !== undefined && (typeof event.partitionId !== 'string' || !event.partitionId)) return false;
  return !event.error || (typeof event.error.code === 'string' && typeof event.error.message === 'string' && event.outcome !== 'passed');
}
async function check(file, options) {
  const plugin = (await import(pathToFileURL(resolve(file)).href)).default;
  const manifest = plugin?.manifest;
  if (!manifest || !plugin.contributions || typeof manifest.id !== 'string' || !Array.isArray(manifest.capabilities) || !Array.isArray(manifest.sampleKinds)) throw new Error('Expected a plugin with a valid manifest and contributions');
  const installed = await packageForEntry(resolve(file));
  if (manifest.packageVersion !== installed.version) throw new Error('Installed plugin version differs from manifest');
  const sdk = await json(fileURLToPath(new URL('../package.json', import.meta.url)));
  if (!valid(sdk.version) || !satisfies(sdk.version, manifest.sdkVersion)) throw new Error(`Incompatible SDK ${sdk.version} for ${manifest.sdkVersion}`);
  const missing = manifest.capabilities.filter(cap => !(options['--capabilities']?.split(',') ?? []).includes(cap));
  if (missing.length) throw new Error(`Unavailable capabilities: ${missing.join(', ')}`);
  const validate = new Ajv2020({allErrors:true, strict:false}).compile(manifest.configSchema);
  let config = options['--valid'] ? await json(options['--valid']) : {};
  if (!options['--valid'] && !validate(config) && Array.isArray(manifest.configSchema.examples) && manifest.configSchema.examples.length) {
    config = manifest.configSchema.examples[0];
  }
  if (!validate(config)) throw new Error(`Valid config rejected: ${JSON.stringify(validate.errors)}`);
  if (options['--invalid'] && validate(await json(options['--invalid']))) throw new Error('Invalid config was accepted by manifest schema');
  const lockPath = resolve(options['--lock'] ?? 'package-lock.json');
  const lock = await json(lockPath);
  const sdkVersion = lock => lock.packages?.['node_modules/@maxoperf/miniperf/node_modules/@maxoperf/miniperf-sdk']?.version
    ?? lock.packages?.['node_modules/@maxoperf/miniperf-sdk']?.version;
  const pluginKey = dirname(lockPath) === installed.directory && lock.packages?.['']?.name === installed.name ? '' : `node_modules/${installed.name}`;
  if (sdkVersion(lock) !== sdk.version || lock.packages?.[pluginKey]?.version !== installed.version) throw new Error('Lockfile versions differ from installed packages');
  if (options['--previous-lock']) {
    const previous = await json(options['--previous-lock']);
    const old = sdkVersion(previous);
    if (!valid(old) || !satisfies(old, manifest.sdkVersion) || !gte(sdk.version, old)) throw new Error(`Incompatible SDK upgrade from ${old} to ${sdk.version}`);
    console.log(`SDK upgrade: ${old} -> ${sdk.version}; plugin ${installed.name}@${installed.version}`);
  } else console.log(`Locked: SDK ${sdk.version}; plugin ${installed.name}@${installed.version}`);
  const executors = Object.values(plugin.contributions.executors ?? {});
  const tools = Object.entries(plugin.contributions.mcpTools ?? {});
  const installers = Object.entries(plugin.contributions.installers ?? {});
  const commands = Object.entries(plugin.contributions.tools ?? {});
  const inference = Object.entries(plugin.contributions.inferenceProviders ?? {});
  if (!executors.length && !tools.length && !installers.length && !commands.length && !inference.length) throw new Error('Conformance check requires an executor, installer, command, inference provider or MCP read tool');
  for (const [entries, hook] of [[installers, 'install'], [commands, 'run']]) {
    for (const [id, contribution] of entries) {
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || typeof contribution?.[hook] !== 'function') throw new Error(`Invalid ${id} contribution for ${hook}()`);
      console.log(`${manifest.id}:${id} provides ${hook}()`);
    }
  }
  if (tools.length) {
    if (!manifest.capabilities.includes('mcp:read')) throw new Error('MCP tools require the mcp:read capability');
    const {describeMcpReadTool} = await import('../dist/index.js');
    for (const [id,tool] of tools) {
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new Error('Invalid MCP contribution ID');
      describeMcpReadTool(tool);
      console.log(`MCP read tool: ${manifest.id}:${id}`);
    }
  }
  for (const [id, provider] of inference) {
    if (!manifest.capabilities.includes('assistant:inference')) throw new Error('Inference providers require assistant:inference');
    const {validateInferenceProvider} = await import('../dist/index.js');
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new Error('Invalid inference contribution ID');
    validateInferenceProvider(provider);
    console.log(`Inference provider: ${manifest.id}:${id} (${provider.version})`);
  }
  const reporters = Object.values(plugin.contributions.reporters ?? {});
  let pending = 0, queue = Promise.resolve(), failure;
  const controller = new AbortController();
  const context = {
    signal: controller.signal,
    emit(event) {
      if (!validSample(event, manifest.sampleKinds)) return Promise.reject(new Error('Invalid sample'));
      if (pending >= 8) return Promise.reject(new Error('Observer queue exceeded 8 events; await emit()'));
      pending++;
      const work = queue.then(async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        for (const reporter of reporters) if (reporter.onSample) await bounded('reporter onSample', () => reporter.onSample(event, context));
      }).finally(() => { pending--; });
      queue = work.catch(error => { failure ??= error; });
      return work;
    },
    reportFailure(error) { failure ??= error instanceof Error ? error : new Error(String(error)); controller.abort(failure); },
  };
  for (const module of executors) {
    if (typeof module.create !== 'function') throw new Error('Executor requires create()');
    const instance = await bounded('create', () => module.create(config, context));
    let primary;
    try {
      if (instance.prepare) await bounded('prepare', () => instance.prepare(context));
      if (failure) throw failure;
      if (instance.startup) await bounded('startup', () => instance.startup(context));
      if (failure) throw failure;
      if (typeof instance.check !== 'function') throw new Error('check() is required');
      let done = false, checks = 0;
      while (!done && checks < 100) {
        const result = await bounded('check', () => instance.check(context));
        if (typeof result !== 'boolean') throw new Error('check() must return a boolean');
        done = result; checks++;
        await queue; if (failure) throw failure;
      }
      if (!done) throw new Error('Executor did not complete after 100 checks');
      console.log(`checks: ${checks}`);
    } catch (error) { primary = error; controller.abort(error); }
    finally {
      for (const phase of ['shutdown', 'postProcess']) if (instance[phase]) {
        try { await bounded(phase, () => instance[phase](context)); } catch (error) { primary ??= error; }
      }
      await queue;
    }
    if (primary || failure) throw primary ?? failure;
  }
  for (const reporter of reporters) if (reporter.flush) await bounded('reporter flush', () => reporter.flush(context));
  for (const panel of Object.values(plugin.contributions.panels ?? {})) {
    if (!panel.renderView) continue;
    const view = {schemaVersion:'1.0.0', sampleKind:'transaction', outcome:'all', window:'run', count:0, knownFailures:0, p95Ms:null, p99Ms:null};
    if (typeof await bounded('panel renderView', () => panel.renderView(view, controller.signal)) !== 'string') throw new Error('Panel renderView() must return a string');
  }
  for (const panel of Object.values(plugin.contributions.panels ?? {})) if (panel.render && typeof await bounded('panel render', () => panel.render(context)) !== 'string') throw new Error('Panel render() must return a string');
  if (failure) throw failure;
  console.log('Conformance passed');
}
async function packageForEntry(file) {
  let dir = dirname(file);
  while (true) {
    try { return { ...await json(join(dir, 'package.json')), directory: dir }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Cannot find package.json for plugin');
    dir = parent;
  }
}
export async function sdkCommand(args, bundled = false) {
  const [command, argument, ...rest] = args;
  // SDK check accepts option/value pairs. Leave paths and values untouched.
  for (let i=0; i<rest.length; i+=2) rest[i]=rest[i].replace(/^-(?=[a-z][a-z-]+)/,'--');
  if (command === '--help' || command === '-help' || command === '-h') {
    console.log('miniperf sdk scaffold <directory> [--typescript]\nminiperf sdk check <plugin-entry.js> [--valid file] [--invalid file] [--capabilities names] [--previous-lock file] [--lock file]');
    return;
  }
  if (!argument || !['scaffold','check'].includes(command)) throw new Error('Usage: miniperf sdk scaffold <new-directory> [--typescript] | check <plugin-entry.js> [--valid file] [--invalid file] [--capabilities names] [--previous-lock file] [--lock file]');
  if (command === 'scaffold') {
    if (rest.length > 1 || (rest.length === 1 && rest[0] !== '--typescript')) throw new Error('Scaffold takes a new directory and an optional --typescript flag');
    await scaffold(argument, rest[0] === '--typescript', bundled);
  } else await check(argument, flags(rest));
}
