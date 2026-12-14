import {parsePublishAction, type PublishAction} from './selenium-publisher.js';
import { durationMs, isObject } from '../../plan.js';

type Locator = {by: string; selector: string};
const elementCommands = ['click','submit','doubleclick','contextclick','mousedown','mouseup','mousemove','mouseover','mouseout'] as const;
type ElementCommand = typeof elementCommands[number];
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
  | {kind: 'pauseFor'; seconds:number}
  | {kind: 'type' | 'keys' | 'assertText' | 'assertValue' | 'select'; locators: Locator[]; value: string}
  | {kind: 'waitFor'; locators: Locator[]; condition: string; timeout: number};

const locatorTypes = new Set(['id', 'css', 'xpath', 'name', 'linktext', 'shadow']);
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
  const locatorAction = isElementCommand(kind) || ['type','keys','asserttext','assertvalue','select','storetext','storevalue','waitfor'].includes(kind);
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

function parseAction(raw: unknown, hostAction?: string): BrowserAction {
  if (isObject(raw) && Object.hasOwn(raw, 'type')) return fromFields(raw, hostAction);
  const pair = typeof raw === 'string' ? [raw, undefined] : isObject(raw) && Object.keys(raw).length === 1 ? Object.entries(raw)[0] : [];
  if (typeof pair[0] !== 'string') return unsupported();
  const match = /^(go|screenshot|assertTitle|storeTitle|storeString|click|submit|doubleClick|contextClick|mouseDown|mouseUp|mouseMove|mouseOver|mouseOut|pauseFor|keys|type|assertText|assertValue|storeText|storeValue|select|waitFor)(?:By(ID|Name|CSS|XPath|LinkText|Shadow))?(?:\(([\s\S]*)\))?$/i.exec(pair[0]);
  if (!match) return unsupported();
  const [, type, by, inner = ''] = match;
  if (type.toLowerCase() === 'screenshot' && (by || (inner && pair[1] != null))) return unsupported();
  const argument = unquote(inner);
  if (by) {
    if (!argument) return unsupported();
    if (type.toLowerCase() === 'waitfor') {
      const split = argument.lastIndexOf(',');
      if (split < 0) throw new Error('Selenium waitFor requires a selector and condition');
      return fromFields({type, locators: [{[by.toLowerCase()]: unquote(argument.slice(0, split).trim())}], param: argument.slice(split + 1).trim(), value: pair[1]});
    }
    return fromFields({type, locators: [{[by.toLowerCase()]: argument}], ...(pair[1] !== undefined && !isElementCommand(type.toLowerCase()) && {param: pair[1]})});
  }
  if (type.toLowerCase() === 'storestring') return fromFields({type, param: pair[1], value: argument});
  return fromFields({type, param: pair[1] ?? argument}, hostAction);
}

export function seleniumScenario(scenario: Record<string, unknown>, hostAction?: string, moduleMarkers?: unknown, moduleSkip?: unknown) {
  const unknown = Object.keys(scenario).filter(key => !['browser', 'timeout', 'variables', 'requests', 'data-sources', 'skip-on-failure', 'generate-flow-markers','maxoperf-start-variable-names','maxoperf-variables-lifetime','maxoperf-sensitive-variables','maxoperf-auto-wait'].includes(key));
  if (unknown.length) throw new Error(`Unsupported generated scenario option: ${unknown.join(', ')}`);
  if (scenario.browser !== undefined && String(scenario.browser).toLowerCase() !== 'chrome') {
    throw new Error('Generated Selenium journeys require Chrome');
  }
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
  const transactions = (scenario.requests as unknown[]).map((request, index) => {
    if (typeof request === 'string') return {label: request, actions: [navigation(request)]};
    const actions: BrowserAction[] = [];
    if (!isObject(request)) throw new Error(`Unsupported Selenium navigation at ${index}`);
    if (Object.keys(request).some(key => !['url','actions','label'].includes(key))) throw new Error(`Unsupported Selenium request option at ${index}`);
    if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Invalid Selenium request label');
    if (request.url !== undefined) actions.push(navigation(request.url));
    if (request.actions !== undefined) {
      if (!Array.isArray(request.actions)) throw new Error('Selenium actions must be a list');
      for (const raw of request.actions) {
        const action = parseAction(raw, hostAction);
        if (action.kind === 'screenshot' && action.name) {
          const key = action.name.toLowerCase();
          if (screenshots.has(key)) throw new Error('Duplicate Selenium screenshot name');
          screenshots.add(key);
        }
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
  const privateValues = !!sensitive?.length || transactions.some(tx=>tx.actions.some(action=>
    ['storeStorage','storeCookie','setCookie','storeAttribute'].includes(action.kind)));
  return {variables, startNames:names, timeout, stopAfterFailure, transactions, markers,
    ...(privateValues && {privateValues}), ...(autoWait !== undefined && {autoWait})};
}
