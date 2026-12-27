// Compile only the named Apiritif operations. Every piece of user text becomes a Python string literal.
import { durationMs } from '../../plan.js';

const literal = (text: string) => JSON.stringify(text);
const mapping = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function call(expression: string, runtimeNames: Set<string>): string {
  if (expression.startsWith('MAXOPERF_RUNTIME__')) {
    runtimeNames.add(expression);
    return `runtime_value(${literal(expression)})`;
  }
  const match = /^(\w+)\((.*?)\)/.exec(expression);
  if (!match) {
    if (/[()]/.test(expression)) throw new Error('Unsupported nested or malformed Apiritif expression');
    return 'variables' + expression.split('.').map(key => `[${literal(key)}]`).join('');
  }
  const [, name, raw] = match;
  const args = raw ? raw.split(/(?<!\\),/).map(arg => arg.trim()) : [];
  function stringArg(index: number) {
    if (args[index] === undefined) throw new Error(`Missing argument for ${name}`);
    return literal(args[index]);
  }
  function integer(index: number) {
    if (!/^[+-]?\d+$/.test(args[index] ?? '')) throw new Error(`Expected an integer argument for ${name}`);
    return BigInt(args[index]).toString();
  }
  switch (name) {
    case '__Random': return `apiritif.random_uniform(${integer(0)}, ${integer(1)})`;
    case '__RandomString': return `apiritif.random_string(${integer(0)}${args.length > 1 ? ', ' + stringArg(1) : ''})`;
    case '__base64Encode': return `apiritif.base64_encode(${stringArg(0)})`;
    case '__base64Decode': return `apiritif.base64_decode(${stringArg(0)})`;
    case '__urlencode': return `apiritif.encode_url(${stringArg(0)})`;
    case '__time': return `apiritif.format_date(${args.length ? stringArg(0) : ''})`;
    case '__UUID': return 'apiritif.uuid()';
    default: throw new Error(`Unsupported Apiritif function ${name}`);
  }
}

function compile(value: unknown, runtimeNames: Set<string>): string {
  const child = (item: unknown) => compile(item, runtimeNames);
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return '[' + value.map(child).join(', ') + ']';
  if (mapping(value)) return '{' + Object.keys(value).sort().map(key => child(key) + ': ' + child(value[key])).join(', ') + '}';
  if (typeof value !== 'string') throw new Error('Unsupported Apiritif value');
  const pieces = value.split(/(\$\{.*?\})/);
  if (pieces.length === 1) return literal(value);
  if (pieces.length === 3 && !pieces[0] && !pieces[2]) return call(pieces[1].slice(2, -1), runtimeNames);
  return '(' + pieces.map((piece, index) => {
    if (index % 2) return `str(${call(piece.slice(2, -1), runtimeNames)})`;
    if (/[{}]/.test(piece.replace(/\{\{|\}\}/g, ''))) throw new Error('Unescaped braces in interpolated Apiritif string');
    return literal(piece.replaceAll('{{', '{').replaceAll('}}', '}'));
  }).join(' + ') + ')';
}

function assertions(input: unknown, request: number, expr: (value: unknown) => string, setup: string[], autoAssert: boolean | undefined) {
  const invalid = () => new Error(`Invalid Apiritif assertion at request ${request}`);
  if (!Array.isArray(input) || !input.length) throw invalid();
  const checks: string[] = [];
  let expectsStatus = false;
  for (const item of input) {
    if (Array.isArray(item)) throw invalid();
    const row: Record<string, unknown> = mapping(item) ? item : {contains:item};
    const {subject = 'body', regexp = true, not = false, contains} = row;
    if (Object.keys(row).some(key => !['subject','contains','regexp','not'].includes(key)) ||
        (subject !== 'body' && subject !== 'http-code') ||
        typeof regexp !== 'boolean' || typeof not !== 'boolean') throw invalid();
    const patterns = Array.isArray(contains) ? contains : [contains];
    if (!patterns.length) throw invalid();
    for (const pattern of patterns) {
      if (!(typeof pattern === 'string' && pattern.length) && !Number.isFinite(pattern)) throw invalid();
      const status = subject === 'http-code';
      const text = String(pattern);
      if (status && (!regexp || typeof pattern === 'number') && !text.includes('${') && !/^[1-5]\d\d$/.test(text))
        throw invalid();
      const expected = `expected_${request}_${checks.length}`;
      // Use the worker's Python regex dialect. Validate before any HTTP request and
      // resolve a dynamic value exactly once per iteration, inside the redaction guard.
      setup.push(`        ${expected} = str(${expr(text)})`);
      if (text.includes('${')) {
        const valid = status && !regexp ? `re.fullmatch("[1-5][0-9]{2}", ${expected})` : expected;
        setup.push(`        if not ${valid}: raise ValueError("Invalid Apiritif assertion at request ${request}")`);
      }
      if (regexp) setup.push(`        re.compile(${expected})`);
      if (status) {
        if (!not) expectsStatus = true;
        checks.push(regexp
          ? `        self.assert${not ? 'Not' : ''}Regex(str(response.status_code), ${expected})`
          : `        response.assert_${not ? 'not_' : ''}status_code(${expected})`);
      } else {
        checks.push(`        response.assert_${regexp ? 'regex_' : ''}${not ? 'not_' : ''}in_body(${expected})`);
      }
    }
  }
  if (autoAssert ?? !expectsStatus) checks.unshift('        response.assert_ok()');
  return checks;
}

const pyNumber = (value: number) => Number.isInteger(value) ? value + '.0' : String(Number(value.toPrecision(12)));
const csvKeys = ['path', 'delimiter', 'quoted', 'loop', 'recycle', 'stop-thread-at-eof'];

function seconds(value: unknown, message: string, positive: boolean): number {
  let ms: number;
  try { ms = durationMs(value); } catch { throw new Error(message); }
  if (!Number.isFinite(ms) || (positive && ms <= 0)) throw new Error(message);
  return ms / 1000;
}

function dataSources(input: unknown, setup: string[]): boolean {
  if (!Array.isArray(input)) throw new Error('Invalid Apiritif CSV source');
  const invalid = () => new Error('Invalid Apiritif CSV source');
  const flag = (value: unknown) => {
    if (value === undefined || typeof value === 'boolean') return value;
    if (value === 'True' || value === 'False') return value === 'True';
    throw invalid();
  };
  let finite = false;
  input.forEach((item, index) => {
    const csv: Record<string, unknown> = typeof item === 'string' ? {path: item} : mapping(item) ? item : (() => { throw invalid(); })();
    if (Object.keys(csv).some(key => !csvKeys.includes(key)) || typeof csv.path !== 'string' || !csv.path) throw invalid();
    if (csv.delimiter !== undefined && (typeof csv.delimiter !== 'string' || csv.delimiter.length !== 1)) throw new Error('Invalid CSV delimiter');
    if (csv.quoted !== undefined && typeof csv.quoted !== 'boolean') throw invalid();
    const recycle = flag(csv.recycle), stop = flag(csv['stop-thread-at-eof']);
    const loop = flag(csv.loop) ?? recycle ?? !stop;
    if ((recycle !== undefined && recycle !== loop) || (stop && loop)) throw new Error('Conflicting Apiritif CSV loop settings');
    finite ||= !loop;
    const key = literal('maxoperf_csv_' + index);
    setup.push(`        reader = apiritif.get_from_thread_store(${key})`,
      '        if reader is None:',
      `            filename = os.path.realpath(${literal(csv.path)})`,
      '            root = os.path.realpath(os.getcwd())',
      '            if os.path.commonpath([root, filename]) != root:',
      '                raise ValueError("Expected CSV file in the run bundle")',
      `            reader = apiritif.CSVReaderPerThread(filename, delimiter=${literal(String(csv.delimiter ?? ','))}, quoted=${csv.quoted === false ? 'False' : 'True'}, loop=${loop ? 'True' : 'False'})`,
      `            apiritif.put_into_thread_store(**{${key}: reader})`,
      '        reader.read_vars()',
      '        variables.update(reader.get_vars())');
  });
  return finite;
}

export function compileApiritifScenario(scenario: Record<string, unknown>, options: {performance?: boolean; host?: boolean} = {}) {
  const performance = options.performance === true, host = options.host === true;
  const runtimeNames = new Set<string>();
  const expr = (value: unknown) => compile(value, runtimeNames);
  const unknown = Object.keys(scenario).filter(key => !['requests', 'variables', 'headers', 'store-cookie', 'auto-assert-ok', 'timeout', 'think-time', 'data-sources'].includes(key));
  if (unknown.length) throw new Error(`Unsupported generated scenario option: ${unknown.join(', ')}`);
  if (!Array.isArray(scenario.requests) || !scenario.requests.length) throw new Error('Expected generated Apiritif requests');
  if (scenario.variables !== undefined && !mapping(scenario.variables)) throw new Error('Apiritif variables must be a mapping');
  if (scenario.headers !== undefined && !mapping(scenario.headers)) throw new Error('Apiritif headers must be a mapping');
  for(const key of ['store-cookie','auto-assert-ok']) {
    if(scenario[key]!==undefined && typeof scenario[key]!=='boolean')throw new Error('Apiritif '+key+' must be a boolean');
  }
  const autoAssert=scenario['auto-assert-ok'] as boolean | undefined;
  const setup: string[] = [];
  const finite = scenario['data-sources'] === undefined ? false : dataSources(scenario['data-sources'], setup);
  const timeout = scenario.timeout !== undefined || host ? pyNumber(seconds(scenario.timeout ?? 30, 'Invalid Apiritif timeout', true)) : undefined;
  const thinkScenario = scenario['think-time'] === undefined ? undefined : seconds(scenario['think-time'], 'Invalid Apiritif think-time', false);
  let sleeps = false;
  const requests = scenario.requests.map((item, index) => {
    const req = typeof item === 'string' ? {url:item} : item;
    if (!mapping(req) || typeof req.url !== 'string' || !/^(?:https?:\/\/|\$\{)/i.test(req.url) ||
        (req.method !== undefined && typeof req.method !== 'string') || (req.headers !== undefined && !mapping(req.headers))) {
      throw new Error(`Invalid generated request ${index}`);
    }
    if (Object.keys(req).some(key => !['url','method','headers','body','assert','label','think-time','follow-redirects','params','assert-jsonpath','extract-jsonpath'].includes(key))) throw new Error(`Unsupported generated request option at ${index}`);
    const headers = {...scenario.headers as Record<string, unknown>, ...req.headers};
    if (Object.values(headers).some(value => typeof value !== 'string')) throw new Error(`Invalid generated request headers at ${index}`);
    const method = (req.method ?? 'GET').toUpperCase();
    const contentType = Object.entries(headers).findLast(([key]) => key.toLowerCase() === 'content-type')?.[1];
    let argument = 'data';
    if (mapping(req.body) || Array.isArray(req.body)) {
      if (contentType === 'application/json') argument = 'json';
      else if (Array.isArray(req.body)) throw new Error(`Unsupported Apiritif list body at ${index}`);
      else if (method === 'GET') argument = 'params';
    } else if (req.body != null && typeof req.body !== 'string') throw new Error(`Invalid generated request body at ${index}`);
    if (req.label !== undefined && typeof req.label !== 'string') throw new Error('Invalid Apiritif label');
    if (req['follow-redirects'] !== undefined && typeof req['follow-redirects'] !== 'boolean') throw new Error('Invalid Apiritif redirect policy');
    if (req.params !== undefined && (!mapping(req.params) || argument === 'params')) throw new Error('Invalid or conflicting Apiritif query parameters');
    // Form fields retain their authored order on the wire.
    const payload = mapping(req.body) && argument === 'data'
      ? '[' + Object.entries(req.body).map(([key,value]) => `(${expr(key)}, ${expr(value)})`).join(', ') + ']'
      : expr(req.body ?? null);
    const url = expr(req.url), headerText = expr(headers);
    const extra = (req.params !== undefined ? `params=${expr(req.params)}, ` : '') +
      (req['follow-redirects'] !== undefined ? `allow_redirects=${expr(req['follow-redirects'])}, ` : '') +
      (timeout !== undefined ? `timeout=${timeout}, ` : '');
    const send = (asserts: boolean) => `apiritif.http.request(${literal(method)}, ${url}, session=vu_session(${host ? (asserts ? 'True' : 'False') : ''}), ${extra}headers=${headerText}, ${argument}=${payload})`;
    let text: string;
    if (req.assert === undefined && req['assert-jsonpath'] === undefined && req['extract-jsonpath'] === undefined) {
      text = `        ${send(autoAssert!==false)}${autoAssert===false?'':'.assert_ok()'}`;
    } else {
      const checks = req.assert === undefined ? (autoAssert === false ? [] : ['        response.assert_ok()']) : assertions(req.assert, index, expr, setup, autoAssert);
      const asserts = checks[0] === '        response.assert_ok()';
      const jsonpath = (value: unknown) => { if (typeof value !== 'string') throw new Error('Invalid Apiritif JSONPath assertion'); return expr(value); };
      if (req['assert-jsonpath'] !== undefined) {
        if (!Array.isArray(req['assert-jsonpath'])) throw new Error('Invalid Apiritif JSONPath assertion');
        for (const row of req['assert-jsonpath']) {
          if (!mapping(row) || Object.keys(row).some(key => !['jsonpath','validate','expected-value'].includes(key)) || (row.validate !== undefined && row.validate !== true))
            throw new Error('Invalid Apiritif JSONPath assertion');
          checks.push(`        response.assert_jsonpath(${jsonpath(row.jsonpath)}${row['expected-value'] !== undefined ? ', ' + expr(row['expected-value']) : ''})`);
        }
      }
      if (req['extract-jsonpath'] !== undefined) {
        const extract = req['extract-jsonpath'];
        if (!mapping(extract)) throw new Error('Invalid Apiritif JSONPath extractor');
        for (const [name, value] of Object.entries(extract)) {
          const row: Record<string, unknown> = typeof value === 'string' ? {jsonpath: value} : mapping(value) ? value : {};
          if (Object.keys(row).some(key => !['jsonpath','default'].includes(key)) || typeof row.jsonpath !== 'string') throw new Error('Invalid Apiritif JSONPath extractor');
          checks.push(`        variables[${literal(name)}] = response.extract_jsonpath(${expr(row.jsonpath)}, ${expr(row.default ?? 'NOT_FOUND')})`);
        }
      }
      text = [`        response = ${send(asserts)}`, ...checks].join('\n');
    }
    if (performance || req.label !== undefined) {
      const name = req.label !== undefined ? expr(req.label).replace(/^\((.*?)(?: \+ "")?\)$/s, '$1') : url;
      text = `        with apiritif.${performance ? 'smart_transaction' : 'transaction'}(${name}):\n` + text.replace(/^/gm, '    ');
    }
    const delay = req['think-time'] === undefined ? thinkScenario : seconds(req['think-time'], 'Invalid Apiritif think-time', false);
    if (delay) { sleeps = true; text += `\n        time.sleep(${pyNumber(delay)})`; }
    return text;
  });
  const body = [`        variables = ${expr(scenario.variables ?? {})}`, ...setup, ...requests].join('\n');
  const guarded = runtimeNames.size > 0 && !performance;
  const script = `import apiritif
${sleeps ? 'import time\n' : ''}import os
import re
import unittest

class MissingRuntimeValue(KeyError):
    pass

def runtime_value(name):
    if name not in os.environ:
        raise MissingRuntimeValue(name)
    return os.environ[name]

def vu_session(${host ? 'asserts_ok' : ''}):
${host ? '    apiritif.put_into_thread_store(miniperf_asserts_ok=asserts_ok)\n' : ''}    session = apiritif.get_from_thread_store("miniperf_session")
    if session is not None and not ${scenario['store-cookie']===true?'True':'False'}:
        session.cookies.clear()
    return session

class Journey(unittest.TestCase):
    def test_requests(self):
${guarded ? `        try:
${body.replace(/^/gm, '    ')}
        except MissingRuntimeValue:
            raise
        except AssertionError:
            raise AssertionError("Apiritif request assertion failed") from None
        except Exception as error:
            raise RuntimeError("Apiritif request failed (" + type(error).__name__ + ")") from None` : body}
`;
  return {script, runtimeNames:[...runtimeNames], transactions:performance, finite};
}
