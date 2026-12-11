#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { satisfies, valid, gte } from 'semver';
import { basename, dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function scaffold(destination) {
  const dir = resolve(destination);
  const name = basename(dir);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error('Directory name must be a lowercase npm package name');
  await mkdir(dir); // Refuse to overwrite an existing project.
  const pkg = {name, version:'0.1.0', type:'module', exports:'./index.js', files:['index.js'], peerDependencies:{'@maxoperf/miniperf-sdk':'^0.1.0'}};
  await writeFile(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, {flag:'wx'});
  await writeFile(join(dir, 'index.js'), `/** @type {import('@maxoperf/miniperf-sdk').Plugin} */\nexport default {\n  manifest: { id: ${JSON.stringify(name)}, packageVersion: '0.1.0', sdkVersion: '^0.1.0', configSchema: { type: 'object' }, hooks: ['check'], sampleKinds: ['request'], controls: [], capabilities: [] },\n  contributions: {\n    executors: { hello: { create() { return { async check(context) { await context.emit({ kind: 'request', timestamp: Date.now() }); return true; } }; } } },\n    reporters: { output: { onSample(sample) { console.log(sample.kind); } } },\n    panels: { overview: { render() { return 'Hello from the extension'; } } }\n  }\n};\n`, {flag:'wx'});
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
  const config = options['--valid'] ? await json(options['--valid']) : {};
  if (!validate(config)) throw new Error(`Valid config rejected: ${JSON.stringify(validate.errors)}`);
  if (options['--invalid'] && validate(await json(options['--invalid']))) throw new Error('Invalid config was accepted by manifest schema');
  const lock = await json(options['--lock'] ?? 'package-lock.json');
  const sdkKey = 'node_modules/@maxoperf/miniperf-sdk';
  const pluginKey = `node_modules/${installed.name}`;
  if (lock.packages?.[sdkKey]?.version !== sdk.version || lock.packages?.[pluginKey]?.version !== installed.version) throw new Error('Lockfile versions differ from installed packages');
  if (options['--previous-lock']) {
    const previous = await json(options['--previous-lock']);
    const old = previous.packages?.[sdkKey]?.version;
    if (!valid(old) || !satisfies(old, manifest.sdkVersion) || !gte(sdk.version, old)) throw new Error(`Incompatible SDK upgrade from ${old} to ${sdk.version}`);
    console.log(`SDK upgrade: ${old} -> ${sdk.version}; plugin ${installed.name}@${installed.version}`);
  } else console.log(`Locked: SDK ${sdk.version}; plugin ${installed.name}@${installed.version}`);
  const executors = Object.values(plugin.contributions.executors ?? {});
  const tools = Object.entries(plugin.contributions.mcpTools ?? {});
  const installers = Object.entries(plugin.contributions.installers ?? {});
  const commands = Object.entries(plugin.contributions.tools ?? {});
  if (!executors.length && !tools.length && !installers.length && !commands.length) throw new Error('Conformance check requires an executor, installer, command or MCP read tool');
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
  const reporters = Object.values(plugin.contributions.reporters ?? {});
  let pending = 0, queue = Promise.resolve(), failure;
  const controller = new AbortController();
  const context = {
    signal: controller.signal,
    emit(event) {
      if (!event || !manifest.sampleKinds.includes(event.kind) || typeof event.timestamp !== 'number' || !Number.isFinite(event.timestamp)) return Promise.reject(new Error('Invalid sample'));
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
  for (const panel of Object.values(plugin.contributions.panels ?? {})) if (panel.render && typeof await bounded('panel render', () => panel.render(context)) !== 'string') throw new Error('Panel render() must return a string');
  if (failure) throw failure;
  console.log('Conformance passed');
}
async function packageForEntry(file) {
  let dir = dirname(file);
  while (true) {
    try { return await json(join(dir, 'package.json')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Cannot find package.json for plugin');
    dir = parent;
  }
}
try {
  const [command, argument, ...rest] = process.argv.slice(2);
  if (!argument || !['scaffold','check'].includes(command)) throw new Error('Usage: miniperf-sdk scaffold <new-directory> | check <plugin-entry.js> [--valid file] [--invalid file] [--capabilities names] [--previous-lock file] [--lock file]');
  if (command === 'scaffold') { if (rest.length) throw new Error('Scaffold takes one directory'); await scaffold(argument); } else await check(argument, flags(rest));
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
