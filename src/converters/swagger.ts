import { parse as parseYaml } from 'yaml';
import { list, type Obj } from './xml.js';

function object(v:unknown,what:string):Obj {if(!v||typeof v!=='object'||Array.isArray(v))throw new Error(`${what} must be an object`);return v as Obj;}
export function convertSwagger(source: string, mode: string, perPath: boolean, warnings: string[] = []): Obj {
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { parsed = parseYaml(source, {maxAliasCount: 50}); }
  const doc = object(parsed, 'Swagger document');
  if ((doc.swagger ?? doc.openapi) !== '2.0') throw new Error('Only Swagger 2.0 documents are supported');
  const paths = object(doc.paths, 'paths');
  const methods = ['get','put','post','delete','options','head','patch'];
  const title = String(doc.info?.title ?? 'Swagger').replaceAll(' ', '-');
  const scenarioMap = new Map<string, Obj>(), execution: Obj[] = [];
  if (!doc.host) warnings.push('Missing Swagger host. Replace the HOST placeholder before running.');
  const scheme = (doc.schemes ?? ['http'])[0];
  if (!scheme) throw new Error('At least one Swagger scheme is required');
  const env: Obj = {'default-address': `${scheme}://${doc.host || 'HOST'}`};
  if (doc.basePath) env['default-path'] = doc.basePath;

  function parameterMap(parameters: unknown): Map<string, Obj> {
    const params = new Map<string, Obj>();
    for (const raw of list(parameters)) {
      let param = object(raw, 'parameter');
      if (param.$ref) {
        if (typeof param.$ref !== 'string' || !param.$ref.startsWith('#/')) throw new Error('Only local parameter references are supported');
        let target: unknown = doc;
        for (const token of param.$ref.slice(2).split('/')) {
          const key = token.replace(/~1/g,'/').replace(/~0/g,'~');
          if (!Object.hasOwn(object(target,'reference'), key)) throw new Error('Missing local parameter reference');
          target = (target as Obj)[key];
        }
        param = object(target, 'parameter reference');
      }
      if (!param.name) throw new Error('Parameter name is required');
      params.set(param.name, param);
    }
    return params;
  }
  function value(param: Obj): any {
    if (mode === 'variables') return '${' + param.name + '}';
    if (mode !== 'values') return null;
    switch (param.type) {
      case 'number': case 'integer': return 1;
      case 'string': return 'some_string';
      case 'boolean': return true;
      case 'array': return [1,2,3];
      default: throw new Error(`Unsupported parameter type: ${param.type}`);
    }
  }
  function urlValue(val: any): string {
    if (val === null) return 'None';
    if (val === true) return 'True';
    if (Array.isArray(val)) return '[' + val.join(', ') + ']';
    return String(val);
  }
  function encodeQuery(val: string): string {
    return encodeURIComponent(val).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
  }
  const interpolated = new Map<string, {shared: Map<string, Obj>, operations: Map<string, {op: Obj, params: Map<string, Obj>}>}>();
  for (const [path, raw] of Object.entries(paths)) {
    const group = object(raw, 'path'), shared = parameterMap(group.parameters);
    const operations = new Map<string, {op: Obj, params: Map<string, Obj>}>();
    let url = path;
    for (const method of methods) {
      if (!Object.hasOwn(group, method)) continue;
      const op = object(group[method], 'operation');
      operations.set(method, {op, params: parameterMap(op.parameters)});
    }
    for (const params of [...Array.from(operations.values(), operation => operation.params), shared]) {
      for (const param of params.values()) if (param.in === 'path') {
        const val = value(param), token = '{' + param.name + '}';
        if (val !== null) url = url.replaceAll(token, (match, pos: number, original: string) =>
          original[pos - 1] === '$' ? match : urlValue(val));
      }
    }
    if (interpolated.has(url)) warnings.push(`Duplicate interpolated path "${url}" replaces earlier operations`);
    interpolated.set(url, {shared, operations});
  }
  function security(definitions: any, scope: 'scenario'|'request', item: Obj, vars: Obj, skipBasic = false) {
    for (const name of Object.keys(list(definitions)[0] ?? {})) {
      const def = Object.hasOwn(doc.securityDefinitions ?? {}, name) ? doc.securityDefinitions[name] : undefined;
      if (def?.type === 'basic') {
        if (skipBasic) continue;
        (item.headers ??= Object.create(null)).Authorization = 'Basic ${__base64Encode(${auth})}';
        vars.auth = 'USER:PASSWORD';
      } else if (def?.type === 'apiKey' && def.name) {
        const where = def.in ?? 'header', ref = '${' + name + '}';
        if (scope === 'scenario' && where === 'header') (item.headers ??= Object.create(null))[def.name] = ref;
        else if (scope === 'request' && where === 'query') {
          if (item.body !== undefined && typeof item.body !== 'object') throw new Error('A query API key requires a mapping body');
          (item.body ??= Object.create(null))[def.name] = ref;
        } else {
          if (scope === 'request' && where === 'header' && !skipBasic) warnings.push(`Omitted request-level API key "${name}" in header`);
          continue;
        }
        vars[name] = 'TOKEN';
      } else warnings.push(`Omitted unsupported Swagger security definition: ${name}`);
    }
  }
  function scenario(name: string): Obj {
    let entry = scenarioMap.get(name);
    if (!entry) {
      entry = {'default-address': '${default-address}', requests: [], variables: Object.create(null)};
      security(doc.security, 'scenario', entry, env);
      scenarioMap.set(name, entry);
      execution.push({concurrency: 1, scenario: name, 'hold-for': '1m'});
    }
    return entry;
  }
  if (!perPath) scenario(title);
  for (const [path, {shared, operations}] of interpolated) {
    for (const [method, {op, params}] of operations) {
      const entry = scenario(perPath ? path : title);
      const req: Obj = {url: (doc.basePath ? '${default-path}' : '') + path};
      if (method !== 'get') req.method = method.toUpperCase();
      if (op.operationId != null) req.label = op.operationId;
      const form: Obj = Object.create(null), query: string[] = [];
      for (const [name, param] of new Map([...shared, ...params])) {
        if (!param.required || param.in === 'path') continue;
        switch (param.in) {
          case 'header': (req.headers ??= Object.create(null))[name] = value(param); break;
          case 'formData': form[name] = value(param); break;
          case 'query': query.push(encodeQuery(name) + '=' + encodeQuery(urlValue(value(param)))); break;
          case 'body':
            if (mode === 'variables') req.body = '${body}';
            else warnings.push(`Omitted required Swagger body "${name}". Supply a payload before running.`);
            break;
          default: warnings.push(`Omitted Swagger parameter "${name}" in ${param.in}`);
        }
      }
      if (Object.keys(form).length) {
        if (req.body === undefined) req.body = form;
        else warnings.push('Omitted form fields because the request specifies a body');
      }
      if (query.length) {
        const [route, fragment] = req.url.split('#', 2);
        req.url = route.split('?')[0] + '?' + query.join('&') + (fragment === undefined ? '' : '#' + fragment);
      }
      const local = list(op.security).length > 0;
      security(local ? op.security : doc.security, 'request', req, entry.variables, !local && !perPath);
      entry.requests.push(req);
    }
  }
  for (const entry of scenarioMap.values()) if (!Object.keys(entry.variables).length) delete entry.variables;
  return {scenarios: Object.fromEntries(scenarioMap), execution, settings: {env}};
}
