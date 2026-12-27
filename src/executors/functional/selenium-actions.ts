import {parsePublishAction, type PublishAction} from './selenium-publisher.js';
import { durationMs, isObject } from '../../plan.js';

type Locator = {by: string; selector: string};
const elementCommands = ['click','submit','doubleclick','contextclick','mousedown','mouseup','mousemove','mouseover','mouseout'] as const;
type ElementCommand = typeof elementCommands[number];
// Native browser action each compiled Selenium kind corresponds to (lowercase kind -> browserActions entry).
export const seleniumNativeAction: Readonly<Record<string,string>> = {
  click:'click',submit:'submit',doubleclick:'doubleClick',contextclick:'contextClick',mousedown:'mouseDown',mouseup:'mouseUp',
  mousemove:'hover',mouseover:'mouseOver',mouseout:'mouseOut',go:'go',openwindow:'openWindow',asserttitle:'assertTitle',
  storetitle:'storeTitle',storestring:'storeString',storetext:'storeText',storevalue:'storeValue',pausefor:'pauseFor',type:'type',
  keys:'keys',select:'select',asserttext:'assertText',assertvalue:'assertValue',waitfor:'waitFor',scripteval:'scriptEval',
  asserteval:'assertEval',storeeval:'storeEval',editcontent:'editContent',drag:'drag',switchframe:'switchFrame',
  switchwindow:'switchWindow',closewindow:'closeWindow',maximizewindow:'maximizeWindow',resizewindow:'resizeWindow',
  clearcookies:'clearCookies',echostring:'echoString',screenshot:'screenshot',storecookie:'storeCookie',setcookie:'setCookie',
  storestorage:'storeStorage',storeurl:'storeUrl',storeattribute:'storeAttribute',
  assertdialog:'dialog',answerdialog:'dialog',alert:'dialog'
};
function isElementCommand(value:string): value is ElementCommand {
  return elementCommands.some(command => command === value);
}
type BrowserAction =
  | PublishAction
  | {kind:'screenshot'; name?:string}
  | {kind: 'go' | 'openWindow' | 'assertTitle' | 'hostAssertion' | 'scriptEval' | 'assertEval'; value: string}
  | {kind:'storeEval'; value:string;variable:string}
  | {kind:'editContent'; value:string;locators:Locator[]}
  | {kind:'storeUrl'; variable:string;queryParam?:string}
  | {kind:'storeStorage'; area:'local'|'session'; key:string; variable:string}
  | {kind:'storeCookie'; cookie:string; variable:string}
  | {kind:'setCookie'; cookie:string; value:string}
  | {kind:'storeAttribute'; locators:Locator[]; attribute:string; variable:string}
  | {kind:'reset'; names:string[]}
  | {kind: 'storeTitle'; variable: string}
  | {kind: 'storeString'; variable: string; value: string}
  | {kind: 'storeText' | 'storeValue'; locators: Locator[]; variable: string}
  | {kind: ElementCommand; locators: Locator[]}
  | {kind:'if'; value:string; then:BrowserAction[]; else:BrowserAction[]}
  | {kind:'loop'; variable:string; start:string; end:string; step:string; do:BrowserAction[]}
  | {kind:'foreach'; variable:string; locators:Locator[]; do:BrowserAction[]}
  | {kind:'drag'; source:Locator[]; target:Locator[]}
  | {kind:'switchFrame'|'resizeWindow'|'echoString'; value:string}
  | {kind:'switchWindow'|'closeWindow'; value?:string}
  | {kind:'maximizeWindow'|'clearCookies'}
  | {kind:'assertDialog'|'answerDialog'; dialog:'alert'|'confirm'|'prompt'; value:string}
  | {kind:'alert'; accept:boolean}
  | {kind: 'pauseFor'; seconds:number}
  | {kind: 'type' | 'keys' | 'assertText' | 'assertValue' | 'select'; locators: Locator[]; value: string; secret?: boolean}
  | {kind: 'waitFor'; locators: Locator[]; condition: string; timeout: number};

const locatorTypes = new Set(['id', 'css', 'xpath', 'name', 'linktext', 'shadow', 'byelement']);
const conditions = new Set(['present', 'visible', 'clickable', 'notpresent', 'notvisible', 'notclickable']);
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;

function unsupported(): never {
  throw new Error('Unsupported Selenium action');
}
function stringArgument(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid Selenium action argument');
  return value;
}
function destination(value: unknown): string {
  const name = stringArgument(value).trim();
  if (!variableName.test(name)) throw new Error('Invalid Selenium variable name');
  return name;
}
function unquote(value: string): string {
  if (value.length > 1 && (value[0] === '"' || value[0] === "'") && value[0] === value.at(-1)) return value.slice(1, -1);
  return value;
}
function parseLocators(value: unknown): Locator[] {
  if (!Array.isArray(value) || !value.length) throw new Error('Selenium action requires a locator');
  return value.map(locator => {
    if (!isObject(locator)) return unsupported();
    const entries = Object.entries(locator);
    const native = entries.length === 2 && Object.hasOwn(locator, 'by') && Object.hasOwn(locator, 'value');
    if (!native && entries.length !== 1) return unsupported();
    const [key, selector] = native ? [locator.by, locator.value] : entries[0];
    if (typeof key !== 'string' || !locatorTypes.has(key.toLowerCase()) ||
        typeof selector !== 'string' || !selector.trim()) return unsupported();
    return {by: key.toLowerCase(), selector};
  });
}
function navigation(value: unknown): {kind: 'go'; value: string} {
  const url = stringArgument(value);
  if (!/^https?:\/\//i.test(url) && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(url)) throw new Error('Invalid Selenium URL');
  return {kind: 'go', value: url};
}
function structuredVariable(action: Record<string, unknown>): BrowserAction {
  const param = action.param;
  if (Object.keys(action).length !== 3 || action.value !== null || !isObject(param)) return unsupported();
  const {op,cookie,area,key,attribute} = param;
  if ((op === 'storeCookie' || op === 'setCookie') && Object.keys(param).length === 3 &&
      typeof cookie === 'string' && cookie.length > 0 && cookie.length <= 256 && !/[\s;=,]|\$\{/.test(cookie)) {
    return op === 'setCookie'
      ? {kind:op,cookie,value:stringArgument(param.value)}
      : {kind:op,cookie,variable:destination(param.variable)};
  }
  if (op === 'storeStorage' && Object.keys(param).length === 4 && (area === 'local' || area === 'session') &&
      typeof key === 'string' && key.length > 0 && key.length <= 8192 && !key.includes('${')) {
    return {kind:op,area,key,variable:destination(param.variable)};
  }
  if (op === 'storeAttribute' && Object.keys(param).length === 4 &&
      typeof attribute === 'string' && /^[A-Za-z_:][-A-Za-z0-9_:.]*$/.test(attribute)) {
    const locators = parseLocators(param.locators);
    if (locators.length > 1 && locators.some(locator=>locator.by==='shadow')) return unsupported();
    return {kind:op,attribute,locators,variable:destination(param.variable)};
  }
  if (param.op === 'reset' && Object.keys(param).length === 2 && Array.isArray(param.names)
    && param.names.every(name => typeof name === 'string' && variableName.test(name))) {
    return {kind: 'reset', names: param.names};
  }
  if (param.op === 'storeUrl' && Object.keys(param).every(key => ['op', 'queryParam', 'variable'].includes(key))
    && (param.queryParam === undefined || typeof param.queryParam === 'string')) {
    return {kind: 'storeUrl', variable: destination(param.variable), ...(typeof param.queryParam === 'string' && {queryParam: param.queryParam})};
  }
  return unsupported();
}
function fromFields(action: Record<string, unknown>, hostAction?: string): BrowserAction {
  const {type, param, value} = action;
  if (typeof type !== 'string') return unsupported();
  if (type === 'maxoperfVar') return structuredVariable(action);
  if (type === (hostAction ?? 'maxoperfRuntimeAi')) {
    if (Object.keys(action).length !== 3 || value !== null || typeof param !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(param)) return unsupported();
    return {kind: 'hostAssertion', value: param};
  }
  const kind = type.toLowerCase();
  if (['scripteval', 'asserteval', 'storeeval', 'editcontent', 'openwindow'].includes(kind)) {
    if (hostAction || Object.keys(action).some(key => !['type', 'param', 'value'].includes(key) && !(kind === 'editcontent' && key === 'locators'))) return unsupported();
    if (kind === 'storeeval') return {kind: 'storeEval', variable: destination(param), value: stringArgument(value)};
    if (value != null) return unsupported();
    const text = stringArgument(param);
    if (kind === 'editcontent') return {kind: 'editContent', value: text, locators: parseLocators(action.locators)};
    if (kind === 'openwindow') return {kind: 'openWindow', value: navigation(text).value};
    return {kind: kind === 'scripteval' ? 'scriptEval' : 'assertEval', value: text};
  }
  if (kind === 'rawcode') {
    if (Object.keys(action).some(k => k!=='type' && k!=='param' && !(k==='value' && value==null))) return unsupported();
    return parsePublishAction(param);
  }
  if (['switchframe','switchwindow','closewindow','maximizewindow','resizewindow','clearcookies','echostring','drag'].includes(kind)) {
    const allowed = kind === 'drag' ? ['type','source','target'] : ['type','param','value'];
    if (Object.keys(action).some(key => !allowed.includes(key)) || (kind !== 'drag' && value != null)) return unsupported();
    const text = param == null || param === '' ? undefined : String(param);
    switch (kind) {
      case 'drag': return {kind, source: parseLocators(action.source), target: parseLocators(action.target)};
      case 'maximizewindow': return text ? unsupported() : {kind: 'maximizeWindow'};
      case 'clearcookies': return text ? unsupported() : {kind: 'clearCookies'};
      case 'switchwindow': return {kind: 'switchWindow', ...(text !== undefined && {value: text})};
      case 'closewindow': return {kind: 'closeWindow', ...(text !== undefined && {value: text})};
      case 'resizewindow':
        if (!/^\s*\d+\s*,\s*\d+\s*$/.test(text ?? '')) throw new Error('Selenium resizeWindow requires width,height');
        return {kind: 'resizeWindow', value: text!};
      case 'echostring': return {kind: 'echoString', value: stringArgument(param)};
      default: return text === undefined ? unsupported() : {kind: 'switchFrame', value: stringArgument(param)};
    }
  }
  if (['assertdialog', 'answerdialog', 'alert'].includes(kind)) {
    if (Object.keys(action).some(key => !['type', 'param', 'value'].includes(key))) return unsupported();
    if (kind === 'alert') {
      if (value != null || (param !== 'OK' && param !== 'Dismiss')) throw new Error('Selenium alert requires OK or Dismiss');
      return {kind, accept: param === 'OK'};
    }
    if (param !== 'alert' && param !== 'confirm' && param !== 'prompt') throw new Error('Selenium dialog type must be alert, confirm or prompt');
    const text = stringArgument(value);
    if (kind === 'assertdialog') return {kind: 'assertDialog', dialog: param, value: text};
    if (param === 'alert' && text.toLowerCase() !== '#ok') throw new Error("Selenium answerDialog of type alert must be '#Ok'");
    if (param === 'confirm' && !['#ok', '#cancel'].includes(text.toLowerCase())) throw new Error("Selenium answerDialog of type confirm must be '#Ok' or '#Cancel'");
    return {kind: 'answerDialog', dialog: param, value: text};
  }
  const locatorAction = isElementCommand(kind) || ['type','typesecret','keys','asserttext','assertvalue','select','storetext','storevalue','waitfor'].includes(kind);
  if (Object.keys(action).some(key => {
    if (key === 'type') return false;
    if (key === 'locators' || key === 'shadow') return !locatorAction;
    if (key === 'value' && value == null) return false;
    if (key === 'param') return isElementCommand(kind) && param != null;
    return !(key === 'value' && ['storestring', 'waitfor'].includes(kind));
  })) return unsupported();
  const locators = action.shadow ? [{shadow: action.shadow}] : action.locators;
  if (isElementCommand(kind)) return {kind, locators: parseLocators(locators)};
  switch (kind) {
    case 'screenshot': {
      if (hostAction) return unsupported();
      if (param == null || param === '') return {kind};
      if (typeof param !== 'string' || !/^[a-z0-9_-][a-z0-9_.-]{0,119}\.png$/i.test(param)
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(param))
        throw new Error('Expected a fixed Selenium screenshot PNG file name');
      return {kind, name:param};
    }
    case 'go': return navigation(param);
    case 'asserttitle': return {kind: 'assertTitle', value: stringArgument(param)};
    case 'storetitle': return {kind: 'storeTitle', variable: destination(param)};
    case 'storestring': return {kind: 'storeString', variable: destination(param), value: stringArgument(value).trim()};
    case 'storetext': case 'storevalue':
      return {kind: kind === 'storetext' ? 'storeText' : 'storeValue', locators: parseLocators(locators), variable: destination(param)};
    case 'pausefor': return {kind:'pauseFor', seconds:durationMs(param)/1000};
    case 'typesecret':
      return {kind: 'type', locators: parseLocators(locators), value: stringArgument(param), secret: true};
    case 'keys': case 'type': case 'select': case 'asserttext': case 'assertvalue': {
      const canonical = kind === 'asserttext' ? 'assertText' : kind === 'assertvalue' ? 'assertValue' : kind;
      return {kind: canonical, locators: parseLocators(locators), value: stringArgument(param)};
    }
    case 'waitfor': {
      const condition = stringArgument(param).toLowerCase();
      if (!conditions.has(condition)) throw new Error('Invalid Selenium wait condition');
      const timeout = value ? durationMs(value) / 1000 : 10;
      return {kind: 'waitFor', condition, timeout, locators: parseLocators(locators)};
    }
    default: return unsupported();
  }
}

function parseBlock(raw: Record<string, unknown>, hostAction: string | undefined): BrowserAction | undefined {
  const only = (...allowed: string[]) => { if (Object.keys(raw).some(key => !allowed.includes(key))) unsupported(); };
  const body = (value: unknown, required = true): BrowserAction[] => {
    if (value === undefined && !required) return [];
    if (!Array.isArray(value) || (required && !value.length)) throw new Error('Selenium block requires a list of actions');
    return value.map(item => parseAction(item, hostAction));
  };
  if (Object.hasOwn(raw, 'if')) {
    only('if', 'then', 'else');
    const condition = stringArgument(raw.if);
    if (!condition.trim()) throw new Error('Selenium if requires a condition');
    return {kind: 'if', value: condition, then: body(raw.then), else: body(raw.else, false)};
  }
  if (Object.hasOwn(raw, 'loop')) {
    only('loop', 'start', 'end', 'step', 'do');
    const bound = (value: unknown) => {
      const text = String(value);
      if ((typeof value !== 'number' && typeof value !== 'string') || !/^(-?\d+|\$\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(text))
        throw new Error('Selenium loop requires integer start, end and step');
      return text;
    };
    const step = bound(raw.step ?? 1);
    if (step === '0') throw new Error('Selenium loop step cannot be zero');
    return {kind: 'loop', variable: destination(raw.loop), start: bound(raw.start), end: bound(raw.end), step, do: body(raw.do)};
  }
  if (Object.hasOwn(raw, 'foreach')) {
    only('foreach', 'locators', 'do');
    return {kind: 'foreach', variable: destination(raw.foreach), locators: parseLocators(raw.locators), do: body(raw.do)};
  }
}

function parseAction(raw: unknown, hostAction?: string): BrowserAction {
  if (isObject(raw) && Object.hasOwn(raw, 'type')) return fromFields(raw, hostAction);
  if (isObject(raw)) {
    const block = parseBlock(raw, hostAction);
    if (block) return block;
  }
  const pair = typeof raw === 'string' ? [raw, undefined] : isObject(raw) && Object.keys(raw).length === 1 ? Object.entries(raw)[0] : [];
  if (typeof pair[0] !== 'string') return unsupported();
  const match = /^(go|screenshot|assertTitle|storeTitle|storeString|openWindow|switchFrame|switchWindow|closeWindow|maximizeWindow|resizeWindow|clearCookies|echoString|click|submit|doubleClick|contextClick|mouseDown|mouseUp|mouseMove|mouseOver|mouseOut|pauseFor|keys|typeSecret|type|assertText|assertValue|storeText|storeValue|select|waitFor|assertDialog|answerDialog|alert|scriptEval|assertEval|storeEval|editContent)(?:By(ID|Name|CSS|XPath|LinkText|Shadow|Element|Idx))?(?:\(([\s\S]*)\))?$/i.exec(pair[0]);
  if (!match) return unsupported();
  const [, type, by, inner = ''] = match;
  if (type.toLowerCase() === 'screenshot' && (by || (inner && pair[1] != null))) return unsupported();
  const argument = unquote(inner);
  if (type.toLowerCase() === 'switchframe' && by) {
    if (!argument || /^(element|shadow)$/i.test(by)) return unsupported();
    return fromFields({type, param: by.toLowerCase() === 'idx' ? 'index=' + argument : by.toLowerCase() + '=' + argument});
  }
  if (by?.toLowerCase() === 'idx') return unsupported();
  if (/^(scriptEval|assertEval|storeEval)$/i.test(type)) {
    if (by) return unsupported();
    if (type.toLowerCase() === 'storeeval') return fromFields({type, param: argument, value: pair[1]}, hostAction);
    const code = pair[1] ?? argument;
    if ((argument && pair[1] != null) || code === '') return unsupported();
    return fromFields({type, param: code}, hostAction);
  }
  if (type.toLowerCase() === 'editcontent' && !by) return unsupported();
  if (/^(assertDialog|answerDialog)$/i.test(type)) return by ? unsupported() : fromFields({type, param: argument, value: pair[1]}, hostAction);
  if (by) {
    if (!argument) return unsupported();
    const locatorType = by.toLowerCase() === 'element' ? 'byelement' : by.toLowerCase();
    if (type.toLowerCase() === 'waitfor') {
      const split = argument.lastIndexOf(',');
      if (split < 0) throw new Error('Selenium waitFor requires a selector and condition');
      return fromFields({type, locators: [{[locatorType]: unquote(argument.slice(0, split).trim())}], param: argument.slice(split + 1).trim(), value: pair[1]});
    }
    return fromFields({type, locators: [{[locatorType]: argument}], ...(pair[1] !== undefined && !isElementCommand(type.toLowerCase()) && {param: pair[1]})});
  }
  if (type.toLowerCase() === 'storestring') return fromFields({type, param: pair[1], value: argument});
  if (type.toLowerCase() === 'openwindow') return fromFields({type, param: pair[1] ?? argument});
  return fromFields({type, param: pair[1] ?? argument}, hostAction);
}

// Every accepted vendor option reaches the browser, so anything the driver binding cannot carry is refused here.
export function checkSafariCapabilities(capabilities: unknown) {
  if (!isObject(capabilities)) throw new Error('Selenium capabilities must be a mapping');
  for (const [name, value] of Object.entries(capabilities)) {
    if ((name === 'browserName' && value !== 'safari') || name.includes(':'))
      throw new Error(`Unsupported Safari capability: ${name}`);
  }
}

function checkBrowserOptions(browser: 'chrome' | 'edge' | 'firefox' | 'safari', capabilities: Record<string, unknown>) {
  if (browser === 'safari') return checkSafariCapabilities(capabilities);
  const key = browser === 'firefox' ? 'moz:firefoxOptions' : browser === 'edge' ? 'ms:edgeOptions' : 'goog:chromeOptions';
  const options = capabilities[key] ?? {};
  if (!isObject(options)) throw new Error(`Selenium ${key} must be a mapping`);
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
  for (const [name, value] of Object.entries(options)) {
    if (browser === 'firefox' && !['args', 'binary', 'prefs'].includes(name))
      throw new Error(`Unsupported Selenium ${key} option: ${name}`);
    const valid = name === 'args' || name === 'excludeSwitches' || name === 'extensions' ? strings(value)
      : name === 'binary' ? typeof value === 'string'
      : name === 'prefs' || name === 'mobileEmulation' ? isObject(value) : true;
    if (!valid) throw new Error(`Invalid Selenium ${key} option: ${name}`);
  }
}

export function seleniumScenario(scenario: Record<string, unknown>, hostAction?: string, moduleMarkers?: unknown, moduleSkip?: unknown) {
  const unknown = Object.keys(scenario).filter(key => !['browser', 'timeout', 'variables', 'requests', 'data-sources', 'skip-on-failure', 'generate-flow-markers','maxoperf-start-variable-names','maxoperf-variables-lifetime','maxoperf-sensitive-variables','maxoperf-auto-wait','default-address','think-time','capabilities'].includes(key));
  if (unknown.length) throw new Error(`Unsupported generated scenario option: ${unknown.join(', ')}`);
  const browser = String(scenario.browser ?? 'chrome').toLowerCase();
  if (browser !== 'chrome' && browser !== 'edge' && browser !== 'firefox' && browser !== 'safari') throw new Error('Generated Selenium journeys support Chrome, Firefox and Safari, and Edge');
  const capabilities = scenario.capabilities ?? {};
  if (!isObject(capabilities)) throw new Error('Selenium capabilities must be a mapping');
  checkBrowserOptions(browser, capabilities);
  const defaultAddress = scenario['default-address'];
  if (defaultAddress !== undefined && typeof defaultAddress !== 'string') throw new Error('Selenium default-address must be a string');
  const thinkTime = scenario['think-time'] === undefined ? 0 : durationMs(scenario['think-time']) / 1000;
  const variables = scenario.variables ?? {};
  if (!isObject(variables) || Object.entries(variables).some(([name, value]) =>
    !variableName.test(name) || typeof value !== 'string' || value.replace(/\$\{MAXOPERF_RUNTIME__[A-Za-z0-9_]+\}/g,'').includes('${'))) {
    throw new Error('Generated Selenium variables require names and literal strings');
  }
  const names = scenario['maxoperf-start-variable-names'] ?? [];
  if (!Array.isArray(names) || !names.every(name => typeof name === 'string' && variableName.test(name))) throw new Error('Invalid Selenium start variable names');
  if (scenario['maxoperf-variables-lifetime'] !== undefined && scenario['maxoperf-variables-lifetime'] !== 'iteration') throw new Error('Unsupported Selenium variable lifetime');
  const sensitive = scenario['maxoperf-sensitive-variables'];
  if (sensitive !== undefined && (!Array.isArray(sensitive) || !sensitive.every(name => typeof name === 'string' && variableName.test(name))))
    throw new Error('Invalid Selenium sensitive variable names');
  const autoWait = scenario['maxoperf-auto-wait'];
  if (autoWait !== undefined && (typeof autoWait !== 'number' || !Number.isFinite(autoWait) || autoWait < 0))
    throw new Error('Selenium auto-wait must be a non-negative number of seconds');
  const timeout = durationMs(scenario.timeout ?? 30) / 1000;
  const stop = Object.hasOwn(scenario, 'skip-on-failure') ? scenario['skip-on-failure'] : moduleSkip;
  if (stop !== undefined && typeof stop !== 'boolean' && typeof stop !== 'string') throw new Error('Invalid Selenium skip-on-failure option');
  const stopAfterFailure = stop === true || (typeof stop === 'string' && stop.trim().toLowerCase() === 'true');
  const screenshots = new Set<string>();
  const all: BrowserAction[] = [];
  const check = (action: BrowserAction, elements: ReadonlySet<string>) => {
    all.push(action);
    if (action.kind === 'screenshot' && action.name) {
      const key = action.name.toLowerCase();
      if (screenshots.has(key)) throw new Error('Duplicate Selenium screenshot name');
      screenshots.add(key);
    }
    const locators = action.kind === 'drag' ? [...action.source, ...action.target] : 'locators' in action ? action.locators : [];
    if (locators.some(locator => locator.by === 'byelement' && (!elements.has(locator.selector) || action.kind === 'foreach')))
      throw new Error('Selenium byElement requires an enclosing foreach variable');
    if (action.kind === 'foreach' && locators.some(locator => locator.by === 'shadow'))
      throw new Error('Selenium foreach does not accept shadow locators');
    if (action.kind === 'if') for (const child of [...action.then, ...action.else]) check(child, elements);
    if (action.kind === 'loop') for (const child of action.do) check(child, elements);
    if (action.kind === 'foreach') for (const child of action.do) check(child, new Set([...elements, action.variable]));
  };
  const transactions = (scenario.requests as unknown[]).map((request, index) => {
    if (typeof request === 'string') return {label: request, actions: [navigation(request)]};
    const actions: BrowserAction[] = [];
    if (!isObject(request)) throw new Error(`Unsupported Selenium navigation at ${index}`);
    if (Object.keys(request).some(key => !['url','actions','label'].includes(key))) throw new Error(`Unsupported Selenium request option at ${index}`);
    if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Invalid Selenium request label');
    if (request.url !== undefined) {
      const url = stringArgument(request.url);
      actions.push(navigation(defaultAddress && !/^[a-z][a-z0-9+.-]*:|^\$\{/i.test(url) ? defaultAddress + url : url));
    }
    if (request.actions !== undefined) {
      if (!Array.isArray(request.actions)) throw new Error('Selenium actions must be a list');
      for (const raw of request.actions) {
        const action = parseAction(raw, hostAction);
        check(action, new Set());
        actions.push(action);
      }
    }
    if (!request.url && !request.actions) throw new Error('Empty Selenium request');
    return {label: String(request.label ?? request.url ?? 'None'), actions};
  });
  const markers = scenario['generate-flow-markers'] ?? moduleMarkers ?? false;
  if (typeof markers !== 'boolean') throw new Error('Selenium generate-flow-markers must be a boolean');
  // Captured values may propagate through other variables. Keep every derived
  // label and failed exchange private, even after the original name is reset.
  const secret = all.some(action => 'secret' in action);
  const privateValues = !!sensitive?.length || secret || all.some(action =>
    ['storeStorage','storeCookie','setCookie','storeAttribute'].includes(action.kind));
  return {browser, capabilities, thinkTime, publishes: all.some(action => action.kind === 'testData'), variables, startNames:names, timeout, stopAfterFailure, transactions, markers,
    ...(privateValues && {privateValues}), ...(autoWait !== undefined && {autoWait})};
}
