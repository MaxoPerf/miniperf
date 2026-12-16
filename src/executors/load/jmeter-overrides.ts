import {SaxesParser} from 'saxes';
import {mapping} from '../../plan.js';
import {bool, element, escapeJmx, prop} from './jmeter-elements.js';

interface Node {
  tag: string;
  attributes: Record<string, string>;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  self: boolean;
  parent?: Node;
  children: Node[];
}
interface Edit {start: number; end: number; text: string}

function parse(source: string): Node[] {
  const parser = new SaxesParser(), stack: Node[] = [], nodes: Node[] = [];
  let start = 0;
  parser.on('doctype', () => { throw Error('JMeter scenario overrides cannot use document type declarations'); });
  parser.on('xmldecl', decl => {
    if (decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw Error('JMeter scenario overrides require UTF-8 XML');
  });
  parser.on('opentagstart', () => { start = source.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', tag => {
    const node: Node = {tag: tag.name, attributes: tag.attributes, start, openEnd: parser.position,
      closeStart: parser.position, end: parser.position, self: tag.isSelfClosing, parent: stack.at(-1), children: []};
    node.parent?.children.push(node);
    nodes.push(node);
    stack.push(node);
  });
  parser.on('closetag', () => {
    const node = stack.pop()!;
    node.end = parser.position;
    if (!node.self) node.closeStart = source.lastIndexOf('<', parser.position - 1);
  });
  parser.write(source).close();
  return nodes;
}

function apply(source: string, edits: Edit[]): string {
  let out = '', cursor = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    out += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + source.slice(cursor);
}

function append(source: string, node: Node, text: string): Edit {
  return node.self
    ? {start: node.start, end: node.end, text: source.slice(node.start, node.end).replace(/\s*\/>$/, '>') + text + `</${node.tag}>`}
    : {start: node.closeStart, end: node.closeStart, text};
}

// Shell wildcards, as the reference matches test names.
function wildcard(pattern: string): RegExp {
  const body = pattern.replace(/\[(!?)(\]?[^\]]*)\]|\*|\?|[.+^${}()|\\[\]]/g, (token, not: string | undefined, set: string | undefined) =>
    set !== undefined ? `[${not ? '^' : ''}${set.replace(/\\/g, '\\\\')}]` : token === '*' ? '.*' : token === '?' ? '.' : '\\' + token);
  return new RegExp(`^${body}$`, 's');
}

function toggle(source: string, patterns: {value: unknown; enabled: boolean}[], warn: (message: string) => void): string {
  const nodes = parse(source).filter(node => node.attributes.testname !== undefined);
  const states = new Map<Node, boolean>();
  for (const {value, enabled} of patterns) {
    if (value === undefined) continue;
    for (const name of Array.isArray(value) ? value : [value]) {
      if (typeof name !== 'string' || !name) throw Error('JMeter modifications enable and disable require element names');
      const expression = wildcard(name), found = nodes.filter(node => expression.test(node.attributes.testname));
      if (!found.length) warn(`No JMeter element matches the ${enabled ? 'enable' : 'disable'} modification`);
      for (const node of found) states.set(node, enabled);
    }
  }
  return apply(source, [...states].map(([node, enabled]) => ({
    start: node.start,
    end: node.openEnd,
    text: source.slice(node.start, node.openEnd)
      .replace(/(\s+)([^\s=/>]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (all, space: string, name: string) => name === 'enabled' ? '' : all)
      .replace(/^<[^\s/>]+/, open => `${open} enabled="${enabled}"`),
  })));
}

function setProperty(source: string, path: string, value: unknown, warn: (message: string) => void): string {
  const parts = path.split('>');
  if (parts.length < 2 || parts.some(part => !part)) throw Error('JMeter modifications set-prop selectors require at least 2 levels');
  if (!['string', 'number', 'boolean'].includes(typeof value)) throw Error('JMeter modifications set-prop values must be scalars');
  const text = escapeJmx(String(value));
  let parents = parse(source).filter(node => node.attributes.testname === parts[0]);
  for (const part of parts.slice(1, -1)) parents = parents.flatMap(node => node.children.filter(child => child.attributes.name === part));
  const last = parts.at(-1)!;
  const targets = parents.flatMap(node => node.children.filter(child => child.attributes.name === last));
  if (targets.length) return apply(source, targets.map(node => node.self
    ? {start: node.start, end: node.end, text: source.slice(node.start, node.end).replace(/\s*\/>$/, '>') + text + `</${node.tag}>`}
    : {start: node.openEnd, end: node.closeStart, text}));
  if (parents.length) return apply(source, [append(source, parents[0], prop(last, String(value)))]);
  warn('No JMeter element matches a set-prop modification');
  return source;
}

function scalars(value: unknown, label: string): [string, string][] {
  return Object.entries(mapping(value, label)).map(([name, item]) => {
    if (!['string', 'number', 'boolean'].includes(typeof item)) throw Error(`JMeter ${label} values must be scalars`);
    return [name, String(item)];
  });
}

/** Apply the scenario's modifications, variables and headers to a supplied test plan. */
export function jmeterScenarioOverrides(source: string, scenario: Record<string, unknown>, warn: (message: string) => void): string {
  let plan = source, added = '';
  const variables = scalars(scenario.variables, 'variables').sort(([a], [b]) => a < b ? -1 : 1);
  if (variables.length) added += element('Arguments', 'ArgumentsPanel', 'Scenario variables',
    `<collectionProp name="Arguments.arguments">${variables.map(([name, value]) =>
      `<elementProp name="${escapeJmx(name)}" elementType="Argument">${prop('Argument.name', name)}${prop('Argument.value', value)}${prop('Argument.metadata', '=')}</elementProp>`).join('')}</collectionProp>`);
  const headers = scalars(scenario.headers, 'headers');
  if (headers.length) added += element('HeaderManager', 'HeaderPanel', 'Scenario headers',
    `<collectionProp name="HeaderManager.headers">${headers.map(([name, value]) =>
      `<elementProp name="" elementType="Header">${prop('Header.name', name)}${prop('Header.value', value)}</elementProp>`).join('')}</collectionProp>`);
  if (added) {
    const target = parse(plan).find(node => node.tag === 'hashTree' && node.parent?.tag === 'hashTree' && node.parent.parent?.tag === 'jmeterTestPlan' && !node.parent.parent.parent);
    if (!target) throw Error('JMeter scenario variables and headers require a test plan tree');
    plan = apply(plan, [append(plan, target, added)]);
  }
  // Modifications follow the additions, so they can address them too.
  const modifications = mapping(scenario.modifications, 'modifications');
  const unknown = Object.keys(modifications).filter(key => !['enable', 'disable', 'set-prop'].includes(key));
  if (unknown.length) throw Error(`Unsupported JMeter modifications: ${unknown.join(', ')}`);
  if (modifications.disable !== undefined || modifications.enable !== undefined)
    plan = toggle(plan, [{value: modifications.disable, enabled: false}, {value: modifications.enable, enabled: true}], warn);
  for (const [path, value] of Object.entries(mapping(modifications['set-prop'], 'modifications set-prop')))
    plan = setProperty(plan, path, value, warn);
  return plan;
}
