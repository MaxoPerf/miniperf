import { list, text, xml, type Obj } from './xml.js';

function descendants(node: Obj, tag: string): Obj[] {
  const found: Obj[] = [];
  for (const [key, children] of Object.entries(node)) {
    if (key.startsWith('@_') || key === '#text') continue;
    for (const child of list(children)) {
      if (key === tag) found.push(child);
      if (child && typeof child === 'object') found.push(...descendants(child, tag));
    }
  }
  return found;
}

// The reference writes converted mappings sorted by key, which fixes the order of the query string it sends.
function byName(params: Obj): Obj { return Object.fromEntries(Object.entries(params).sort(([a], [b]) => a < b ? -1 : 1)); }

export function convertSoap(source: string, selector?: string, warnings: string[] = []): Obj {
  const root = xml(source, false, false)['soapui-project'];
  if (!root || typeof root !== 'object') throw new Error('Expected SoapUI project');
  const interfaces = list(root.interface);
  const interfaceRequests: Obj[] = [];
  const methodParams = new Map<string, Obj>();
  const byInterface = new Map<string, Obj>();
  for (const iface of interfaces) {
    byInterface.set(iface['@_name'], iface);
    const endpoint = text(descendants(iface, 'endpoint')[0]);
    if (!endpoint) { warnings.push('Omitted SoapUI interface without an endpoint'); continue; }
    const resources = descendants(iface, 'resource');
    if (!resources.length) interfaceRequests.push({url: endpoint});
    for (const resource of resources) {
      for (const method of descendants(resource, 'method')) {
        for (const req of list(method.request)) {
          if (req.request === undefined) throw new Error('Missing SoapUI interface request payload element');
          interfaceRequests.push({body: text(req.request) || null, method: method['@_method'] ?? null,
            url: endpoint + resource['@_path']});
        }
      }
    }
    function collectParams(resource: Obj, inherited: Obj) {
      const params: Obj = Object.create(null);
      for (const param of list(resource.parameters?.parameter)) {
        const value = text(param.value) || text(param.default);
        if (value) params[text(param.name)] = value;
      }
      Object.assign(params, inherited);
      for (const method of list(resource.method)) {
        if (!methodParams.has(method['@_name'])) methodParams.set(method['@_name'], params);
      }
      for (const child of list(resource.resource)) collectParams(child, params);
    }
    for (const resource of list(iface.resource)) collectParams(resource, {});
  }

  const name = String(root['@_name'] ?? 'project');
  const execution: Obj[] = [{concurrency: 1, iterations: 1, 'hold-for': '10s', scenario: name}];
  const scenarios: Obj = Object.assign(Object.create(null), {[name]: {requests: interfaceRequests}});
  const props = (node: Obj, prefix = '') => Object.fromEntries(list(node.properties?.property)
    .map(p => [prefix + text(p.name), p.value === undefined ? null : text(p.value)]));
  const allSteps = new Map<string, string>();
  for (const step of descendants(root, 'testStep')) {
    if (!allSteps.has(step['@_name'])) allSteps.set(step['@_name'], step['@_type']);
  }
  for (const suite of list(root.testSuite)) for (const tc of list(suite.testCase)) {
    const caseName = tc['@_name'], scenario = `${suite['@_name']}-${caseName}`;
    const requests: Obj[] = [], transfers: Obj[] = [];
    const variables = Object.assign(Object.create(null), props(root, '#Project#'), props(suite, '#TestSuite#'), props(tc, '#TestCase#'));
    for (const step of list(tc.testStep)) {
      const type = step['@_type'], label = step['@_name'], config = step.config ?? {};
      if (type === 'properties') { Object.assign(variables, props(config)); continue; }
      if (type === 'transfer') { transfers.push(...list(config.transfers)); continue; }
      if (type === 'groovy') {
        if (config.script === undefined) throw new Error('SoapUI Groovy step requires a script');
        const script = text(config.script).trim();
        if (script) requests.push({label: label ?? 'Script', action: 'pause', target: 'current-thread',
          'pause-duration': '0ms', jsr223: [{language: 'groovy', 'script-text': script}]});
        continue;
      }
      let request: Obj;
      if (type === 'request') {
        const iface = byInterface.get(text(config.interface));
        const op = list(iface?.operation).find(x => x['@_name'] === text(config.operation));
        const endpoint = op && (text(descendants(op, 'endpoint')[0]) || text(list(iface?.endpoints?.endpoint)[0]));
        if (!endpoint) { warnings.push(`Omitted SoapUI request "${label}" without an operation endpoint`); continue; }
        for (const assertion of descendants(config, 'assertion')) warnings.push(`Omitted SoapUI SOAP request assertion: ${assertion['@_type']}`);
        request = {url: endpoint, label, method: 'POST', headers: {'Content-Type': 'text/xml; charset=utf-8'}};
        if (text(config.request?.request)) request.body = text(config.request.request);
      } else if (type === 'httprequest' || type === 'restrequest') {
        if (type === 'httprequest') {
          if (config.endpoint === undefined) throw new Error('Missing SoapUI request endpoint');
          request = {label, url: text(config.endpoint) || null};
          if (config.request !== undefined) request.body = text(config.request);
          const params = list(config.parameters?.parameter);
          if (params.length) request.body = byName(Object.fromEntries(params.map(p => [text(p.name), text(p.value)])));
        } else {
          const service = config['@_service'], iface = byInterface.get(service);
          const base = text(list(iface?.endpoints?.endpoint)[0]) || service;
          if (!base || config['@_resourcePath'] === undefined) throw new Error('Missing SoapUI REST service or path');
          const params = {...methodParams.get(config['@_methodName']),
            ...Object.fromEntries(list(config.restRequest?.parameters?.entry).map(p => [p['@_key'], p['@_value']]))};
          request = {label, url: base + config['@_resourcePath']};
          for (const [key, value] of Object.entries(params)) {
            const template = `{${key}}`;
            if (request.url.includes(template)) { request.url = request.url.replaceAll(template, () => String(value)); delete params[key]; }
          }
          if (Object.keys(params).length) request.body = byName(params);
        }
        if (config['@_method'] && config['@_method'] !== 'GET') request.method = config['@_method'];
        for (const setting of descendants(config, 'setting')) {
          if (setting['@_id'] !== 'com.eviware.soapui.impl.wsdl.WsdlRequest@request-headers') continue;
          const entries = descendants(xml(text(setting)), 'entry');
          if (entries.length) request.headers = Object.fromEntries(entries.map(e => [e['@_key'], e['@_value']]));
          break;
        }
        for (const assertion of descendants(config, 'assertion')) {
          const kind = assertion['@_type'];
          if (!['Simple Contains', 'Simple NotContains'].includes(kind)) { warnings.push(`Omitted SoapUI assertion: ${kind}`); continue; }
          (request.assert ??= []).push({contains: [assertion.configuration?.token ?? null], subject: 'body',
            regexp: text(assertion.configuration?.useRegEx) === 'true', not: kind === 'Simple NotContains'});
        }
      } else { warnings.push(`Omitted SoapUI step: ${type}`); continue; }
      if (!request.url) { warnings.push(`Omitted SoapUI request without a URL: ${request.label}`); continue; }
      requests.push(request);
    }
    for (const transfer of transfers) {
      const sourceName = text(transfer.sourceStep).replace(/^#(.*)#$/, '$1');
      const kind = text(transfer.type).toLowerCase();
      if (text(transfer.sourceType) !== 'Response' || !['xpath','jsonpath'].includes(kind) ||
          !['httprequest','restrequest','request'].includes(allSteps.get(sourceName) ?? '') ||
          allSteps.get(text(transfer.targetStep)) !== 'properties') {
        warnings.push('Omitted unsupported SoapUI property transfer'); continue;
      }
      for (const req of requests.filter(r => r.label === sourceName)) {
        (req['extract-' + kind] ??= Object.create(null))[text(transfer.targetType)] = {
          [kind]: text(transfer.sourcePath), default: 'NOT_FOUND'};
      }
    }
    const load = list(tc.loadTest)[0], entry: Obj = {concurrency: 1, scenario};
    if (load) {
      for (const [key, field] of [['concurrency','threadCount'],['hold-for','testLimit']]) {
        const raw = text(load[field]);
        if (!/^[+-]?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error('Invalid SoapUI load test');
        entry[key] = Number(raw);
      }
    }
    if (!requests.length || (selector !== undefined && selector !== caseName)) continue;
    scenarios[scenario] = {requests, ...(Object.keys(variables).length ? {variables} : {})};
    execution.push(entry);
  }
  return {execution, scenarios};
}
