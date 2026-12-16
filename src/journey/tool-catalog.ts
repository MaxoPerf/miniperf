import {resourceDeclaration} from './resource-review.js';
import {cliTunnels} from './tunnels.js';
import {normalizeServerKeys,normalizeToolKeys} from './yaml-keys.js';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {parseArgs} from '../cli-options.js';
import { parseDocument } from 'yaml';
import { isObject } from '../plan.js';
import { aiPhases, collectCredentials, createTools, serverSchema, toolSchema } from './tools.js';

const transportEffect = {
  module: 'load-module',
  package: 'load-module',
  command: 'start-process',
  python: 'start-process',
  'mcp-stdio': 'start-process',
  http: 'http-request',
  'mcp-http': 'http-request',
  'mcp-tunnel': 'http-request',
} as const;
type Effect = (typeof transportEffect)[keyof typeof transportEffect]
  | 'page-access' | 'configured-headers' | 'configured-env' | 'tunnel-binding';

const help = 'miniperf project tools [project.yaml] [--json] [--descriptions] [--connect NAMESPACE --trust-tools [--tunnel NAME=ENV]]';
const invalid = () =>
  Error('Cannot inspect tools. Check the project, identifiers and server declarations.');
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function id(name: string) {
  if (
    !/^[\w-]+(?:\.[\w-]+)*$/.test(name) ||
    name.length > 128 ||
    ['constructor', 'prototype', '__proto__'].includes(name)
  )
    throw invalid();
  return name;
}
function bounded<T>(result: T) {
  if (Buffer.byteLength(JSON.stringify(result)) > 256 * 1024)
    throw Error('Tool inventory exceeds the response limit.');
  return result;
}

// Never expand a flow, resolve a binding, load a module or contact a server to list declarations.
function parse(text: string, descriptions = false) {
  try {
    if (Buffer.byteLength(text) > 1048576) throw invalid();
    const doc = parseDocument(text, { prettyErrors: false });
    if (doc.errors.length || doc.warnings.length) throw invalid();
    const project: unknown = doc.toJS({ maxAliasCount: 50 });
    if (
      !isObject(project) ||
      !isObject(project.scenarios) ||
      (project.version !== undefined && project.version !== 1)
    )
      throw invalid();
    const definitions = project.tools ?? {};
    if (!isObject(definitions) || Object.keys(definitions).length > 256) throw invalid();
    const servers =
      isObject(project.mcp) && isObject(project.mcp.servers) ? project.mcp.servers : {};
    const secrets = new Set<string>();
    const tools = Object.keys(definitions)
      .sort()
      .map((namespace) => {
        if (id(namespace).includes('.')) throw invalid();
        const config = definitions[namespace];
        const tool = toolSchema.parse(typeof config === 'string' ? { module: config } : normalizeToolKeys(config));
        const server = tool.mcp
          ? serverSchema.parse(Object.hasOwn(servers, tool.mcp) ? normalizeServerKeys(servers[tool.mcp]) : undefined)
          : undefined;
        const headers = server && 'headers' in server ? server.headers : tool.headers;
        const env = server && 'command' in server ? server.env : undefined;
        collectCredentials(secrets, headers, env);
        const source = server
          ? 'command' in server
            ? 'mcp-stdio'
            : 'tunnel' in server ? 'mcp-tunnel' : 'mcp-http'
          : tool.module
            ? 'module'
            : tool.package
              ? 'package'
              : tool.command
                ? 'command'
                : tool.python
                  ? 'python'
                  : 'http';
        const effects: Effect[] = [transportEffect[source]];
        if (tool.inject) effects.push('page-access');
        if (headers && Object.keys(headers).length) effects.push('configured-headers');
        if (env && Object.keys(env).length) effects.push('configured-env');
        if (source === 'mcp-tunnel') effects.push('tunnel-binding');
        const methods = Object.entries(tool.functions ?? {})
          .map(([name, spec]) => ({
            name: id(namespace + '.' + id(name)),
            parameters: spec.resource ? [] : spec.parameters?.map(id) ?? null,
            ...(spec.resource ? {resource:true} : {}),
            ai: spec.ai === true,
            aiPhases: aiPhases(tool, name),
            ...(descriptions && spec.description ? {description: spec.description} : {}),
          }))
          .sort((a, b) => compare(a.name, b.name));
        return {
          namespace,
          source,
          effects,
          ...(descriptions && tool.description ? {description: tool.description} : {}),
          permissions: {
            localExecution: 'trust-tools',
            connectedDiscovery: server ? 'trust-tools' : 'unsupported',
            managedExecution: resourceDeclaration(namespace, tool, server) ? 'resource-review-required' : 'unsupported',
          } as const,
          ...(server?.expectedVersion ? { expectedVersion: server.expectedVersion } : {}),
          page: !!tool.inject,
          timeoutMs: tool.timeoutMs ?? 60000,
          dynamic: !tool.functions,
          methods,
        };
      });
    function check(value: string) {
      for (const secret of secrets) if (secret && value.includes(secret)) throw invalid();
      return value;
    }
    for (const tool of tools) {
      check(tool.namespace);
      if (tool.description) check(tool.description);
      if (tool.expectedVersion) check(tool.expectedVersion);
      for (const method of tool.methods) {
        check(method.name);
        if (method.description) check(method.description);
        method.parameters?.forEach(check);
      }
    }
    return { project, tools, check };
  } catch {
    throw invalid();
  }
}

/** Descriptions are project prose. Only an explicit --descriptions listing includes them. */
export function toolCatalog(text: string, descriptions = false) {
  return bounded({ connected: false as const, tools: parse(text, descriptions).tools });
}

async function discover(text: string, root: string, namespace: string, binding?: string, descriptions?: boolean) {
  const { project, tools, check } = parse(text, descriptions);
  const target = tools.find((t) => t.namespace === namespace);
  if (!target || target.permissions.connectedDiscovery === 'unsupported')
    throw Error('Select one declared MCP namespace.');
  const alias = (project.tools as Record<string, { mcp: string }>)[namespace].mcp;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  // The offline view parsed expected-version already. Pass only the normalized
  // selected server to discovery so the handshake checks the same declaration.
  const servers=(project.mcp as {servers:Record<string,unknown>}).servers;
  const selected=normalizeServerKeys(servers[alias]);
  const spec=serverSchema.parse(selected);
  const tunnels=cliTunnels(binding?[binding]:[]);
  if ('tunnel' in spec && !Object.hasOwn(tunnels,spec.tunnel)) throw Error('Missing tunnel '+spec.tunnel);
  if (!('tunnel' in spec) && binding) throw Error('Unused tunnel binding');
  const registry = createTools({mcp:{servers:{[alias]:selected}}}, root, controller.signal, tunnels as Record<string,string>);
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const declared=(project.tools as Record<string,{functions?:Record<string,{resource?:string}>}>)[namespace].functions;
    const resources=new Map<string,string>();
    for(const [key,spec] of Object.entries(declared??{}))
      if(spec.resource)resources.set(namespace+'.'+key,spec.resource);
    const remote = await registry.discover(alias, Math.min(target.timeoutMs, 30000), resources);
    const seen = new Set<string>();
    const methods = remote.methods
      .map((tool) => {
        const name = check(id(namespace + '.' + id(tool.name)));
        if (seen.has(name)) throw invalid();
        seen.add(name);
        const declaration = target.methods.find((m) => m.name === name && !m.resource);
        // Top-level names and types only. Peer descriptions and defaults stay out.
        const fieldsOf = (schema: { properties?: object; required?: string[] }) => Object.entries(schema.properties ?? {})
          .map(([key, value]) => {
            const type =
              isObject(value) &&
              typeof value.type === 'string' &&
              ['boolean', 'object', 'array', 'number', 'integer', 'string', 'null'].includes(
                value.type,
              )
                ? value.type
                : 'unknown';
            return {
              name: check(id(key)),
              type,
              required: schema.required?.includes(key) ?? false,
            };
          })
          .sort((a, b) => compare(a.name, b.name));
        const inputs = fieldsOf(tool.inputSchema);
        return {
          name,
          inputs,
          ...(tool.outputSchema ? { outputs: fieldsOf(tool.outputSchema) } : {}),
          allowed: target.dynamic || !!declaration,
          ai: declaration?.ai === true,
          aiPhases: declaration?.aiPhases ?? [],
        };
      })
      .sort((a, b) => compare(a.name, b.name));
    const missing = target.methods.filter(m=>m.resource?!remote.resources.includes(m.name):!seen.has(m.name)).map(m=>m.name);
    const version =
      remote.version && /^\d+(?:\.\d+){0,3}$/.test(remote.version) && remote.version.length <= 40
        ? check(remote.version)
        : null;
    return bounded({
      connected: true as const,
      tools: [target],
      server: { version, methods, missing, ...(resources.size?{resources:remote.resources}:{}) },
    });
  } finally {
    try {
      await registry.close();
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
  }
}

export async function toolCommand(args: string[]) {
  if (args[0] === 'try' || args[0] === 'add')
    return (await import('./tool-workbench.js')).workbenchCommand(args[0], args.slice(1));
  const flag = { type: 'boolean' } as const;
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: flag,
      descriptions: flag,
      connect: { type: 'string' },
      tunnel: { type: 'string' },
      'trust-tools': flag,
      help: { ...flag, short: 'h' },
    },
  });
  if (v.help) {
    console.log(
      help +
        '\nTry one declared method, or add a declaration, with project tools try and project tools add.' +
        '\nLists declared methods and eligible AI phases offline. Use --json for transport effects, trust requirements and managed execution restrictions. Connecting can run a project command or send configured headers.',
    );
    return 0;
  }
  if (
    positionals.length > 1 ||
    v.connect === '' || (v.tunnel!==undefined&&(!v.connect||!v.tunnel)) ||
    Boolean(v.connect) !== Boolean(v['trust-tools'])
  )
    throw Error(help);
  const path = resolve(positionals[0] ?? 'miniperf.yaml');
  const text = await readFile(path, 'utf8');
  const result = v.connect ? await discover(text, dirname(path), v.connect, v.tunnel, v.descriptions) : toolCatalog(text, v.descriptions);
  const server = result.connected ? result.server : undefined;
  if (v.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('tool-catalog',result)));
  else {
    if (!result.tools.length) console.log('No project tools declared.');
    for (const t of result.tools) {
      console.log(
        t.namespace + ' · ' + t.source + ' · ' + t.timeoutMs + 'ms' + (t.page ? ' · page' : ''),
      );
      if (t.expectedVersion) console.log('  Requires MCP server ' + t.expectedVersion);
      if (t.description) console.log('  ' + JSON.stringify(t.description));
      if (t.dynamic) console.log('  Dynamic methods, AI disabled');
      for (const m of t.methods)
        console.log(
          '  ' +
            m.name +
            '(' +
            (m.parameters?.join(', ') ?? '…') +
            ')' +
            (m.resource ? ' · MCP resource' : '') + (m.ai ? ' · AI eligible' + (t.page ? ' (runtime)' : '') : '') +
            (m.description ? ' · ' + JSON.stringify(m.description) : ''),
        );
    }
    if (server) {
      console.log('Advertised by MCP ' + (server.version ?? ''));
      for (const m of server.methods)
        console.log(
          '  ' +
            m.name +
            '(' +
            m.inputs.map((i) => i.name + (i.required ? '' : '?') + ': ' + i.type).join(', ') +
            ')' +
            (m.outputs ? ' → ' + m.outputs.map((o) => o.name + ': ' + o.type).join(', ') : '') +
            (m.allowed ? '' : ' · blocked'),
        );
      for (const name of server.resources??[]) console.log('  Resource ' + name);
      for (const name of server.missing) console.log('  Missing ' + name);
    }
  }
  return server?.missing.length ? 1 : 0;
}
