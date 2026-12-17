import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  statSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, basename, resolve } from 'node:path';
import {parseArgs} from '../cli-options.js';
import {isDeepStrictEqual} from 'node:util';
import { parseDocument, isMap } from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { localFile } from './dependencies.js';
import { toolCatalog } from './tool-catalog.js';
import { serverSchema } from './tools.js';
import { isObject } from '../plan.js';

const help =
  'miniperf project import-mcp [project.yaml] [--from .mcp.json|config.toml] [--server NAME [--as NAMESPACE] --method NAME ... [--apply --revision SHA256]] [--json]';
const changed = () =>
  Error('Project, configuration or selection changed. Review the import again.');
const invalid = () =>
  Error('Check the workspace file, JSON or TOML server configuration and project YAML.');
function read(root: string, file: string) {
  try {
    const path = localFile(root, file);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1048576 || stat.nlink !== 1) throw invalid();
      const bytes = readFileSync(fd);
      if (bytes.length !== stat.size || fstatSync(fd).ctimeMs !== stat.ctimeMs) throw invalid();
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } finally {
      closeSync(fd);
    }
  } catch {
    throw invalid();
  }
}
function safe(name: string) {
  return (
    /^[a-zA-Z0-9_][\w-]{0,62}$/.test(name) &&
    !Object.hasOwn(Object.prototype, name) &&
    name !== 'prototype'
  );
}
// JSON.parse keeps the last duplicate key, so the YAML parser rejects duplicates.
function jsonServers(text: string) {
  const json: unknown = JSON.parse(text);
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: true });
  if (doc.errors.length || doc.warnings.length || !isObject(json)) throw invalid();
  // Never choose between conflicting editor and agent configurations.
  if (Object.hasOwn(json, 'servers') === Object.hasOwn(json, 'mcpServers')) throw invalid();
  return Object.hasOwn(json, 'servers') ? json.servers : json.mcpServers;
}
function servers(text: string, toml: boolean) {
  try {
    // Codex keeps servers in [mcp_servers.NAME] tables beside unrelated settings.
    const entries = toml ? parseToml(text).mcp_servers : jsonServers(text);
    if (!isObject(entries)) throw invalid();
    if (Object.keys(entries).length > 256 || Object.keys(entries).some((name) => !safe(name)))
      throw invalid();
    return entries;
  } catch {
    throw invalid();
  }
}
// Import only declarations that need no credential substitution, shell or installer.
function supported(value: unknown, root: string) {
  if (!isObject(value)) return;
  const { type, httpUrl, ...options } = value;
  if (httpUrl !== undefined && Object.hasOwn(options, 'url')) return;
  const parsed = serverSchema.safeParse(
    httpUrl === undefined ? options : { ...options, url: httpUrl },
  );
  if (!parsed.success || 'tunnel' in parsed.data) return;
  const server = parsed.data;
  if ('command' in server) {
    if (
      (type !== undefined && type !== 'stdio') ||
      server.env ||
      !['node', 'python', 'python3'].includes(server.command)
    )
      return;
    if (server.args?.length !== 1) return;
    // Resolve only the project-root prefix. Never interpolate editor or environment inputs.
    const script = server.args[0].replace(/^\$\{workspaceFolder\}\//, '');
    if (
      !/^(?:\.\/)?[a-zA-Z0-9_][\w./-]*\.(?:[mc]?js|py)$/.test(script) ||
      script.split('/').includes('..')
    )
      return;
    try {
      localFile(root, script);
    } catch {
      return;
    }
    return { ...server, args: [script] };
  }
  if ((type !== undefined && type !== 'http') || server.headers) return;
  const url = new URL(server.url);
  if (
    url.username ||
    url.password ||
    /[?#$\\\s]/.test(server.url) ||
    (url.protocol !== 'https:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
  )
    return;
  return server;
}

export async function importMcp(args: string[]) {
  const flag = { type: 'boolean' } as const;
  const str = { type: 'string' } as const;
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: flag,
      help: { ...flag, short: 'h' },
      apply: flag,
      revision: str,
      server: str,
      as: str,
      from: str,
      method: { ...str, multiple: true },
    },
  });
  if (v.help) {
    console.log(
      help +
        '\nChoose a workspace JSON file containing either mcpServers or servers,' +
        '\nor a Codex config.toml containing [mcp_servers.NAME] tables.' +
        '\nLocal script paths may start with ${workspaceFolder}/. HTTP endpoints accept url or httpUrl.' +
        '\nPreview first. Applying requires the same selection and revision. AI stays disabled.',
    );
    return 0;
  }
  const file = resolve(positionals[0] ?? 'miniperf.yaml');
  const root = dirname(file);
  const from = v.from ?? '.mcp.json';
  if (
    positionals.length > 1 ||
    !/\.yaml$|\.yml$/i.test(file) ||
    !/\.(json|toml)$/.test(from) ||
    from.split('/').includes('..') ||
    realpathSync(root) !== root ||
    !!v.apply !== (v.revision !== undefined)
  )
    throw Error(help);
  const source = read(root, from);
  const entries = servers(source, from.endsWith('.toml'));
  const list = Object.keys(entries)
    .sort()
    .map((name) => {
      const target = supported(entries[name], root);
      return {
        name,
        supported: !!target,
        source: target ? ('command' in target ? 'mcp-stdio' : 'mcp-http') : null,
      };
    });
  const name = v.server;
  if (name === undefined) {
    if (v.method || v.as !== undefined || v.apply) throw Error(help);
    if (v.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('mcp-import',{ servers: list })));
    else
      for (const entry of list)
        console.log(entry.name + ' · ' + (entry.source ?? 'manual review required'));
    return 0;
  }
  const namespace = v.as ?? name;
  const methods = v.method?.sort() ?? [];
  if (
    !safe(namespace) ||
    !safe(name) ||
    !methods.length ||
    methods.length > 128 ||
    new Set(methods).size !== methods.length ||
    methods.some((m) => !m.split('.').every(safe))
  )
    throw Error(help);
  const target = Object.hasOwn(entries, name) ? supported(entries[name], root) : undefined;
  if (!target)
    throw Error(
      'Choose a supported workspace server. Review credentials and custom launchers manually.',
    );
  const before = read(root, basename(file));
  // The trusted interpreter is selected from PATH only during execution.
  // Bind the primary script to the review even when the JSON did not change.
  const script = 'command' in target ? target.args![0] : undefined;
  const code = script ? read(root, script) : undefined;
  const revision = createHash('sha256')
    .update(JSON.stringify([file, before, from, source, name, namespace, methods, code]))
    .digest('hex');
  if (v.apply && revision !== v.revision) throw changed();
  const doc = parseDocument(before, { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) throw invalid();
  for (const path of [['mcp'], ['mcp', 'servers'], ['tools']]) {
    const node = doc.getIn(path, true);
    if (node !== undefined && (!isMap(node) || node.anchor || node.tag)) throw invalid();
  }
  const serverPath = ['mcp', 'servers', name];
  const toolPath = ['tools', namespace];
  if (doc.hasIn(serverPath) || doc.hasIn(toolPath))
    throw Error('Server or namespace already exists. Review the existing declaration.');
  const tool = { mcp: name, functions: Object.fromEntries(methods.map((m) => [m, { ai: false }])) };
  let updated: string;
  try {
    const expected = doc.toJS({ maxAliasCount: 0 });
    expected.mcp ??= {};
    expected.mcp.servers ??= {};
    expected.tools ??= {};
    expected.mcp.servers[name] = target;
    expected.tools[namespace] = tool;
    doc.setIn(serverPath, doc.createNode(target));
    doc.setIn(toolPath, doc.createNode(tool));
    updated = doc.toString({ lineWidth: 0 });
    if (!isDeepStrictEqual(parseDocument(updated).toJS({ maxAliasCount: 0 }), expected))
      throw invalid();
    toolCatalog(updated);
  } catch {
    throw invalid();
  }
  if (v.apply) {
    const temp = file + '.' + randomUUID() + '.tmp';
    let created = false;
    try {
      writeFileSync(temp, updated, { flag: 'wx', mode: statSync(file).mode & 0o666 });
      created = true;
      if (
        read(root, from) !== source ||
        read(root, basename(file)) !== before ||
        (script && read(root, script) !== code)
      )
        throw changed();
      renameSync(temp, file);
      created = false;
    } finally {
      if (created) unlinkSync(temp);
    }
  }
  const result = {
    server: name,
    source: 'command' in target ? 'mcp-stdio' : 'mcp-http',
    namespace,
    methods,
    ai: false,
    revision,
    applied: !!v.apply,
  };
  if (v.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('mcp-import',result)));
  else
    console.log(
      [
        v.apply ? 'Imported' : 'Preview',
        name,
        result.source,
        '→',
        namespace,
        methods.join(', '),
        '· AI disabled',
        '\nRevision',
        revision,
      ].join(' '),
    );
  return 0;
}
