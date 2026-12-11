#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [command, argument] = process.argv.slice(2);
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
async function check(file) {
  const plugin = (await import(pathToFileURL(resolve(file)).href)).default;
  if (!plugin || !plugin.manifest || !plugin.contributions || typeof plugin.manifest.id !== 'string') throw new Error('Expected a plugin with manifest and contributions');
  const executors = Object.values(plugin.contributions.executors ?? {});
  if (!executors.length) throw new Error('Conformance check requires an executor');
  const events = [];
  const context = {signal:new AbortController().signal, emit:async event => { if (!event || typeof event.kind !== 'string' || typeof event.timestamp !== 'number') throw new Error('Invalid sample'); events.push(event); }, reportFailure:error => { throw error; }};
  for (const module of executors) {
    if (typeof module.create !== 'function') throw new Error('Executor requires create()');
    const instance = await module.create({}, context);
    try {
      await instance.prepare?.(context);
      await instance.startup?.(context);
      if (typeof instance.check !== 'function' || typeof await instance.check(context) !== 'boolean') throw new Error('check() must return a boolean');
    } finally {
      try { await instance.shutdown?.(context); } finally { await instance.postProcess?.(context); }
    }
  }
  for (const reporter of Object.values(plugin.contributions.reporters ?? {})) for (const event of events) await reporter.onSample?.(event, context);
  for (const panel of Object.values(plugin.contributions.panels ?? {})) if (panel.render && typeof await panel.render(context) !== 'string') throw new Error('Panel render() must return a string');
  console.log('Conformance passed');
}
try {
  if (!argument || !['scaffold','check'].includes(command)) throw new Error('Usage: miniperf-sdk scaffold <new-directory> | check <plugin-entry.js>');
  if (command === 'scaffold') await scaffold(argument); else await check(argument);
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
