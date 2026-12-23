import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { satisfies, valid, gte } from 'semver';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bounded, checkEngine, engineKinds } from './engine-checks.mjs';

async function scaffold(destination, typescript, bundled, monitor) {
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
    await writeFile(join(dir, 'tsconfig.json'), `${JSON.stringify(tsconfig, null, 2)}\n`, {flag:'wx'});
  }
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, {flag:'wx'});
  if (monitor || typescript) {
    const path = monitor ? './templates/monitor.template' : './templates/executor.ts.template';
    const template = await readFile(new URL(path, import.meta.url), 'utf8');
    const declaration = typescript ? `import type { Plugin } from '${sdkImport}';\n\nconst plugin: Plugin`
      : `\n/** @type {import('${sdkImport}').Plugin} */\nconst plugin`;
    const source = template.replace('__PLUGIN_ID__', JSON.stringify(name))
      .replace('__PLUGIN_DECLARATION__', declaration).replace('@maxoperf/miniperf-sdk', sdkImport);
    await writeFile(join(dir, typescript ? 'src/index.ts' : 'index.js'), source, { flag: 'wx' });
  } else await writeFile(join(dir, 'index.js'), `/** @type {import('${sdkImport}').Plugin} */\nexport default {\n  manifest: { id: ${JSON.stringify(name)}, packageVersion: '0.1.0', sdkVersion: '^0.1.0', configSchema: { type: 'object' }, hooks: ['check'], sampleKinds: ['request'], controls: [], capabilities: [] },\n  contributions: {\n    executors: { hello: { create() { return { async check(context) { await context.emit({ kind: 'request', timestamp: Date.now() }); return true; } }; } } },\n    reporters: { output: { onSample(sample) { console.log(sample.kind); } } },\n    panels: { overview: { renderView() { return 'Hello from the extension'; } } }\n  }\n};\n`, {flag:'wx'});
  console.log(`Created ${dir}`);
}
// Part name in each one-file template, which is what a journey writes after the file name.
const partNames = {scheduler:'waves', transport:'node', 'request-hook':'header', step:'echo', extractor:'field', check:'status', 'data-source':'users', output:'csv'};
async function scaffoldFile(destination, kind, bundled) {
  if (!Object.hasOwn(partNames, kind ?? '')) throw new Error(`--kind takes one of: ${Object.keys(partNames).join(', ')}`);
  const file = resolve(destination);
  const id = /^([a-z0-9][a-z0-9._-]*)\.m?ts$/.exec(basename(file))?.[1];
  if (!id) throw new Error('--kind writes one TypeScript file. Name it like plugins/burst.ts, with lowercase letters, digits, dots, dashes and underscores.');
  const {esModuleName} = await import('../dist/file-plugin.js');
  const renamed = esModuleName(file);
  if (renamed) throw new Error(`The nearest package.json says "type": "commonjs", so Node.js cannot load ${destination} as an ES module. Use ${destination.slice(0, -2)}mts instead.`);
  const template = await readFile(new URL(`./templates/${kind}.ts.template`, import.meta.url), 'utf8');
  await mkdir(dirname(file), {recursive:true});
  await writeFile(file, bundled ? template.replace('@maxoperf/miniperf-sdk', '@maxoperf/miniperf/sdk') : template, {flag:'wx'}); // Refuse to overwrite.
  console.log(`Created ${file}\nList the file under plugins in your journey and name the part ${id}:${partNames[kind]}.`);
}
const json = async file => JSON.parse(await readFile(resolve(file), 'utf8'));
function flags(args) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--allow-monitor', '--check-reader', '--data-file', '--valid', '--invalid', '--capabilities', '--previous-lock', '--lock'].includes(args[i]) || !args[i + 1] || result[args[i]] !== undefined) throw new Error(`Invalid option ${args[i]}`);
    result[args[i]] = args[i + 1];
  }
  return result;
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
// Mirrors the host's observations(): a plugin that passes here must not be rejected at run time.
const monitorUnits = new Set(['count', 'seconds', 'milliseconds', 'percent', 'ratio', 'bytes/s', 'unspecified']);
function validObservations(raw, intervalMs, timeoutMs) {
  if (typeof raw === 'number') return Number.isFinite(raw);
  const list = Array.isArray(raw) ? raw : [raw];
  if (!list.length || list.length > 100) return false;
  const now = Date.now() / 1000, series = new Set();
  for (const o of list) {
    if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.value !== 'number' || !Number.isFinite(o.value)) return false;
    if (o.quality !== undefined && o.quality !== 'ok') return false;
    if (o.unit !== undefined && !monitorUnits.has(o.unit)) return false;
    if (o.ts !== undefined && (typeof o.ts !== 'number' || !Number.isFinite(o.ts) || o.ts <= 0 || o.ts > now + 5 || o.ts < now - (2 * intervalMs + timeoutMs) / 1000)) return false;
    let key = '';
    if (o.labels !== undefined) {
      if (!o.labels || typeof o.labels !== 'object' || Array.isArray(o.labels)) return false;
      const pairs = Object.entries(o.labels);
      if (pairs.length > 8 || pairs.some(([k, v]) => !/^[A-Za-z0-9_.-]{1,32}$/.test(k) || typeof v !== 'string' || !/^[A-Za-z0-9_.:/@-]{1,64}$/.test(v))) return false;
      key = pairs.sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => k + '=' + v).join(';');
    }
    if (series.has(key)) return false;
    series.add(key);
  }
  return true;
}
async function checkMonitor(name, factory, config) {
  const timeoutMs = 2000;
  let poll;
  try {
    poll = factory.create(config, { timeoutMs });
    if (poll instanceof Promise) poll.catch(() => {});
    if (typeof poll !== 'function' || (poll.close !== undefined && typeof poll.close !== 'function')) throw Error();
  } catch {
    throw Error(`${name} create() must return a poll function with optional close()`);
  }
  const controller = new AbortController();
  try {
    const value = await bounded(name, async () => {
      try { return await poll(controller.signal); }
      catch { throw Error('monitor poll failed'); }
    }, timeoutMs);
    if (!validObservations(value, 5000, timeoutMs)) {
      throw Error(`${name} must return a finite number or valid observations (finite value, ok quality, known unit, fresh ts, up to 8 labels, unique series)`);
    }
    controller.abort();
    await bounded(name, async () => {
      try { await poll(controller.signal); }
      catch { return; }
      throw Error('monitor must reject a cancelled poll');
    }, timeoutMs);
  } finally {
    controller.abort();
    if (poll.close) await bounded(name, async () => {
      try { await poll.close(); }
      catch { throw Error('monitor close failed'); }
    }, timeoutMs);
  }
  console.log(`Monitor: ${name} (measurement and cancellation passed)`);
}

// Mirrors the host's pluginObservation(): a reader that passes here must not be rejected at run time.
function validReaderEvent(event) {
  const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 8192;
  return !!event && event.kind === 'observation' && count(event.timestamp) && event.timestamp <= 8640000000000000
    && text(event.label) && (event.elapsedMs === null || count(event.elapsedMs))
    && ['passed', 'failed_assertion', 'failed_error_code'].includes(event.outcome)
    && (event.sampleKind === undefined || ['transaction', 'request', 'step'].includes(event.sampleKind))
    && ['bytes', 'latencyMs', 'connectMs', 'concurrency'].every(key => event[key] === undefined || count(event[key]));
}
async function checkReader(name, factory, dataFile, signal) {
  const events = [];
  let pending = 0;
  const context = {
    signal,
    emit(event) {
      if (!validReaderEvent(event)) return Promise.reject(new Error('Reader emitted an invalid observation'));
      if (++pending > 8) return Promise.reject(new Error('Reader emitted more than 8 unawaited events; await emit()'));
      events.push(event);
      return new Promise(resolve => setTimeout(resolve, 1)).finally(() => { pending--; });
    },
    reportFailure(error) { throw error; },
  };
  const instance = await bounded(name, () => factory.create({ 'data-file': resolve(dataFile) }, context));
  let primary;
  try {
    if (typeof instance?.check !== 'function') throw new Error('check() is required');
    for (let checks = 0, done = false; !done; checks++) {
      if (checks >= 100) throw new Error('Reader did not finish after 100 checks');
      done = await bounded(name, () => instance.check(context), 10000);
      if (typeof done !== 'boolean') throw new Error('check() must return a boolean');
    }
    if (!events.length) throw new Error('Reader produced no measurements');
  } catch (error) { primary = error; }
  finally {
    for (const phase of ['shutdown', 'postProcess']) if (instance?.[phase]) {
      try { await bounded(name + ' ' + phase, () => instance[phase](context)); } catch (error) { primary ??= error; }
    }
  }
  if (primary) throw primary;
  console.log(`Reader: ${name} (${events.length} valid observations)`);
}

function checkPackage(version, manifest, sdk, options) {
  if (manifest.packageVersion !== version) throw new Error('Installed plugin version differs from manifest');
  if (!valid(sdk.version) || !satisfies(sdk.version, manifest.sdkVersion)) throw new Error(`Incompatible SDK ${sdk.version} for ${manifest.sdkVersion}`);
  const missing = manifest.capabilities.filter(cap => !(options['--capabilities']?.split(',') ?? []).includes(cap));
  if (missing.length) throw new Error(`Unavailable capabilities: ${missing.join(', ')}`);
}
async function checkLock(installed, manifest, options) {
  const sdk = await json(fileURLToPath(new URL('../package.json', import.meta.url)));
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
}
async function check(file, options) {
  if (/\.[cm]?ts$/.test(file) && !process.features.typescript)
    throw new Error('TypeScript plugin files need Node.js 22.18 or later. Upgrade Node.js or point plugins at compiled JavaScript.');
  const {isProjectFile, esModuleHint, importPluginFile} = await import('../dist/file-plugin.js');
  const module = await importPluginFile(pathToFileURL(resolve(file)).href)
    .catch(error => { if (error instanceof Error) error.message += esModuleHint(resolve(file), error, file); throw error; });
  const projectFile = isProjectFile(module);
  let plugin = module.default;
  if (projectFile) {
    const {filePlugin, SDK_VERSION} = await import('../dist/index.js');
    plugin = filePlugin(module, file, SDK_VERSION);
  }
  const manifest = plugin?.manifest;
  if (!manifest || !plugin.contributions || typeof manifest.id !== 'string' || !Array.isArray(manifest.capabilities) || !Array.isArray(manifest.sampleKinds)) throw new Error('Expected a plugin with a valid manifest and contributions');
  const sources = plugin.contributions.monitorSources;
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]*$/.test(value);
  if (sources !== undefined) {
    if (!object(sources)) throw Error('Invalid monitor source registry');
    if (!identifier(manifest.id) || !object(manifest.configSchema) ||
        !['hooks', 'sampleKinds', 'controls', 'capabilities'].every(key => Array.isArray(manifest[key])
          && manifest[key].every(value => typeof value === 'string' && value.length)))
      throw Error('Invalid monitor plugin manifest');
  }
  // A project file is not a package: no version, capability grant, signature or lock file.
  const installed = projectFile ? undefined : await packageForEntry(resolve(file));
  if (installed) checkPackage(installed.version, manifest, await json(fileURLToPath(new URL('../package.json', import.meta.url))), options);
  const validate = new Ajv2020({allErrors:true, strict:false}).compile(manifest.configSchema);
  let config = options['--valid'] ? await json(options['--valid']) : {};
  if (!options['--valid'] && !validate(config) && Array.isArray(manifest.configSchema.examples) && manifest.configSchema.examples.length) {
    config = manifest.configSchema.examples[0];
  }
  if (!validate(config)) throw new Error(`Valid config rejected: ${JSON.stringify(validate.errors)}`);
  if (options['--invalid'] && validate(await json(options['--invalid']))) throw new Error('Invalid config was accepted by manifest schema');
  if (installed) await checkLock(installed, manifest, options);
  const executors = Object.values(plugin.contributions.executors ?? {});
  const tools = Object.entries(plugin.contributions.mcpTools ?? {});
  const installers = Object.entries(plugin.contributions.installers ?? {});
  const commands = Object.entries(plugin.contributions.tools ?? {});
  const inference = Object.entries(plugin.contributions.inferenceProviders ?? {});
  const monitors = Object.entries(sources ?? {});
  const grant = options['--allow-monitor'];
  const readers = Object.entries(plugin.contributions.readers ?? {});
  const parts = Object.keys(engineKinds).some(kind => Object.keys(plugin.contributions[kind] ?? {}).length);
  const hasOther = parts || executors.length || tools.length || installers.length || commands.length || inference.length;
  for (const [id, source] of monitors) {
    if (!identifier(id) || !object(source) || typeof source.create !== 'function')
      throw Error('Invalid monitor contribution ID or create()');
  }
  if (grant) {
    const selected = monitors.find(([id]) => grant === manifest.id + ':' + id);
    if (!selected) throw Error('Unknown monitor grant. Use --allow-monitor manifest-id:source-id');
    if (!object(config)) throw Error('Expected monitor configuration object');
    await checkMonitor(grant, selected[1], config);
  } else if (monitors.length) {
    const message = 'Check one trusted source with --allow-monitor ' + manifest.id + ':' + monitors[0][0];
    if (!hasOther) throw Error(message);
    console.log('Monitor sources skipped. ' + message);
  } else if (!hasOther && !readers.length) throw Error('Conformance check requires an engine part, output, executor, reader, installer, command, monitor source, inference provider or MCP read tool');
  const readerGrant = options['--check-reader'];
  if (readerGrant || options['--data-file']) {
    if (!readerGrant || !options['--data-file']) throw Error('Use --check-reader manifest-id:reader-id with --data-file');
    const selected = readers.find(([id]) => readerGrant === manifest.id + ':' + id);
    if (!selected || typeof selected[1]?.create !== 'function') throw Error('Unknown reader. Use --check-reader manifest-id:reader-id');
    const reading = new AbortController();
    try { await checkReader(readerGrant, selected[1], options['--data-file'], reading.signal); } finally { reading.abort(); }
  } else if (readers.length) {
    const message = 'Check one reader with --check-reader ' + manifest.id + ':' + readers[0][0] + ' --data-file FILE';
    if (!hasOther && !monitors.length) throw Error(message);
    console.log('Readers skipped. ' + message);
  }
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
  if (parts) {
    // Packaged listeners that predate this check may need options. Without sample options they are
    // skipped, as readers are, when the package has something else to check.
    const {listeners, ...rest} = plugin.contributions;
    // An output with its own `schema` has its own sample options.
    const own = Object.fromEntries(Object.entries(listeners ?? {}).filter(([, part]) => part?.schema !== undefined));
    const skip = listeners && Object.keys(own).length < Object.keys(listeners).length
      && !projectFile && !options['--valid'] && !manifest.configSchema.examples?.length
      && (Object.keys(engineKinds).some(kind => kind !== 'listeners' && Object.keys(rest[kind] ?? {}).length)
        || executors.length || tools.length || installers.length || commands.length || inference.length || monitors.length || readers.length);
    if (skip) console.log('Outputs skipped. Add configSchema.examples or pass --valid FILE to check them.');
    try { await checkEngine(manifest.id, skip ? {...rest, listeners: own} : plugin.contributions, config); }
    // A timer or socket the plugin forgot must not keep the check open. Nothing fires if it left none.
    finally { setTimeout(() => { console.error('A plugin left work running. Closing.'); process.exit(); }, 2000).unref(); }
  }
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
  const stride = command === 'scaffold' ? 1 : 2;
  for (let i = 0; i < rest.length; i += stride) rest[i] = rest[i].replace(/^-(?=[a-z][a-z-]+)/, '--');
  if (command === '--help' || command === '-help' || command === '-h') {
    console.log('miniperf sdk scaffold <directory> [--typescript] [--monitor]\nminiperf sdk scaffold <file.ts> --kind scheduler|transport|request-hook|step|extractor|check|data-source|output\nminiperf sdk check <plugin-entry.js> [--allow-monitor ID] [--check-reader ID --data-file file] [--valid file] [--invalid file] [--capabilities names] [--previous-lock file] [--lock file]\nsdk check runs the plugin code. Check only code you trust.');
    return;
  }
  if (!argument || !['scaffold','check'].includes(command)) throw new Error('Usage: miniperf sdk scaffold <new-directory> [--typescript] [--monitor] | scaffold <file.ts> --kind KIND | check <plugin-entry.js> [--allow-monitor ID] [--check-reader ID --data-file file] [--valid file] [--invalid file] [--capabilities names] [--previous-lock file] [--lock file]');
  if (command === 'scaffold' && rest.includes('--kind')) {
    if (rest.length !== 2 || rest[0] !== '--kind') throw new Error('Scaffold with --kind takes a new .ts file and one kind, and no other flags');
    await scaffoldFile(argument, rest[1], bundled);
  } else if (command === 'scaffold') {
    if (new Set(rest).size !== rest.length || rest.some(flag => !['--typescript', '--monitor'].includes(flag)))
      throw new Error('Scaffold takes a new directory and optional --typescript and --monitor flags');
    await scaffold(argument, rest.includes('--typescript'), bundled, rest.includes('--monitor'));
  } else await check(argument, flags(rest));
}
