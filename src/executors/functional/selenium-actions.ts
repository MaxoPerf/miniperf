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
  | {kind: 'go' | 'assertTitle' | 'hostAssertion'; value: string}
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
    if (!isObject(locator) || Object.keys(locator).length !== 1) return unsupported();
    const [key, selector] = Object.entries(locator)[0], by = key.toLowerCase();
    if (!locatorTypes.has(by) || typeof selector !== 'string' || !selector) return unsupported();
    return {by: by === 'shadow' ? key : by, selector};
  });
}
function navigation(value: unknown): BrowserAction {
  const url = stringArgument(value);
  if (!/^https?:\/\//i.test(url) && !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(url)) throw new Error('Invalid Selenium URL');
  return {kind: 'go', value: url};
}
function fromFields(action: Record<string, unknown>, hostAction?: string): BrowserAction {
  const {type, param, value} = action;
  if (typeof type !== 'string') return unsupported();
  if (hostAction && type === hostAction) {
    if (Object.keys(action).length !== 3 || value !== null || typeof param !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(param)) return unsupported();
    return {kind: 'hostAssertion', value: param};
  }
  const kind = type.toLowerCase();
  if (kind === 'rawcode') {
    if (Object.keys(action).some(k => k!=='type' && k!=='param' && !(k==='value' && value==null))) return unsupported();
    return parsePublishAction(param);
  }
  const locatorAction = isElementCommand(kind) || ['type','keys','asserttext','assertvalue','select','storetext','storevalue','waitfor'].includes(kind);
  if (Object.keys(action).some(key => {
    if (key === 'type') return false;
    if (key === 'locators' || key === 'shadow') return !locatorAction;
    if (key === 'value' && locatorAction && value == null) return false;
    if (key === 'param') return isElementCommand(kind) && param != null;
    return !(key === 'value' && ['storestring', 'waitfor'].includes(kind));
  })) return unsupported();
  const locators = action.shadow ? [{shadow: action.shadow}] : action.locators;
  if (isElementCommand(kind)) return {kind, locators: parseLocators(locators)};
  switch (kind) {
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
  const match = /^(go|assertTitle|storeTitle|storeString|click|submit|doubleClick|contextClick|mouseDown|mouseUp|mouseMove|mouseOver|mouseOut|pauseFor|keys|type|assertText|assertValue|storeText|storeValue|select|waitFor)(?:By(ID|Name|CSS|XPath|LinkText|Shadow))?(?:\(([\s\S]*)\))?$/i.exec(pair[0]);
  if (!match) return unsupported();
  const [, type, by, inner = ''] = match;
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
  return fromFields({type, param: pair[1] ?? argument});
}

export function seleniumScenario(scenario: Record<string, unknown>, hostAction?: string, moduleMarkers?: unknown) {
  const unknown = Object.keys(scenario).filter(key => !['browser', 'timeout', 'variables', 'requests', 'data-sources', 'skip-on-failure', 'generate-flow-markers'].includes(key));
  if (unknown.length) throw new Error(`Unsupported generated scenario option: ${unknown.join(', ')}`);
  if (scenario.browser !== undefined && String(scenario.browser).toLowerCase() !== 'chrome') {
    throw new Error('Generated Selenium journeys require Chrome');
  }
  const variables = scenario.variables ?? {};
  if (!isObject(variables) || Object.entries(variables).some(([name, value]) =>
    !variableName.test(name) || typeof value !== 'string' || value.includes('${'))) {
    throw new Error('Generated Selenium variables require names and literal strings');
  }
  const timeout = durationMs(scenario.timeout ?? 30) / 1000;
  const stop = scenario['skip-on-failure'];
  if (stop !== undefined && typeof stop !== 'boolean' && typeof stop !== 'string') throw new Error('Invalid Selenium skip-on-failure option');
  const stopAfterFailure = stop === true || (typeof stop === 'string' && stop.trim().toLowerCase() === 'true');
  const transactions = (scenario.requests as unknown[]).map((request, index) => {
    if (typeof request === 'string') return {label: request, actions: [navigation(request)]};
    const actions: BrowserAction[] = [];
    if (!isObject(request)) throw new Error(`Unsupported Selenium navigation at ${index}`);
    if (Object.keys(request).some(key => !['url','actions','label'].includes(key))) throw new Error(`Unsupported Selenium request option at ${index}`);
    if (request.label !== undefined && typeof request.label !== 'string') throw new Error('Invalid Selenium request label');
    if (request.url !== undefined) actions.push(navigation(request.url));
    if (request.actions !== undefined) {
      if (!Array.isArray(request.actions)) throw new Error('Selenium actions must be a list');
      for (const action of request.actions) actions.push(parseAction(action, hostAction));
    }
    if (!request.url && !request.actions) throw new Error('Empty Selenium request');
    return {label: String(request.label ?? request.url ?? 'None'), actions};
  });
  const markers = scenario['generate-flow-markers'] ?? moduleMarkers ?? false;
  if (typeof markers !== 'boolean') throw new Error('Selenium generate-flow-markers must be a boolean');
  return {variables, timeout, stopAfterFailure, transactions, markers};
}
