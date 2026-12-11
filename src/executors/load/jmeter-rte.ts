import { durationMs, mapping } from '../../plan.js';
import { bool, element, escapeJmx, prop } from './jmeter-elements.js';

type Obj = Record<string, unknown>;
const samplerPackage = 'com.blazemeter.jmeter.rte.sampler.';
const extractorType = 'com.blazemeter.jmeter.rte.extractor.RTEExtractor';
const connection = 'RTEConnectionConfig.';
const action = 'RTESampler.';

function scalar(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  throw new Error('RTE properties must be strings or numbers');
}

function milliseconds(value: unknown): string | number {
  const input = scalar(value);
  // Protocol handlers retain JMeter variable expressions for evaluation by the native sampler.
  if (input.includes('${')) return input;
  return Math.trunc(durationMs(input));
}

export function rteServer(scenario: Obj): string {
  let properties = '';
  if (scenario['rte-server'] !== undefined) {
    const [host,port] = scalar(scenario['rte-server']).split(':');
    properties += prop(connection+'server',host!);
    if (port !== undefined) properties += prop(connection+'port',port);
  }
  if ('rte-protocol' in scenario) properties += prop(connection+'protocol',scalar(scenario['rte-protocol']));
  const config = mapping(scenario['rte-config'],'rte-config');
  for (const [key,name] of [['ssl','sslType'],['terminal-type','terminalType']] as const) {
    if (key in config) properties += prop(connection+name,scalar(config[key]));
  }
  if ('connection-timeout' in config) properties += prop(connection+'connectTimeout',milliseconds(config['connection-timeout']));
  return element('ConfigTestElement',samplerPackage+'gui.RTEConfigGui','Server Config',properties);
}

function coordinates(value: unknown): [string,string] {
  const parts = scalar(value).split(',');
  if (parts.length !== 2) throw new Error('RTE position requires a row and column');
  return [parts[0]!,parts[1]!];
}

function waits(value: unknown): string {
  const waits = mapping(value,'RTE wait-for');
  let properties = '';
  for (const kind of ['sync','cursor','silent','text'] as const) {
    const name = action+'wait'+kind[0]!.toUpperCase()+kind.slice(1);
    properties += bool(name,kind in waits);
    if (!(kind in waits)) continue;
    const value = waits[kind];
    const cfg = typeof value === 'object' ? mapping(value,'RTE '+kind) : {};
    if (kind === 'sync') properties += prop(name+'Timeout',milliseconds(value));
    if (kind === 'cursor') {
      const [row,column] = coordinates(cfg.position ?? value);
      properties += prop(name+'Row',row) + prop(name+'Column',column);
    }
    if (kind === 'silent') properties += prop(name+'Time',milliseconds(cfg['stable-time'] ?? value));
    if (kind === 'text') properties += prop(name+'Regex',scalar(cfg.regex ?? value));
    if ('timeout' in cfg) properties += prop(name+'Timeout',milliseconds(cfg.timeout));
    if (kind === 'text' && 'search-area' in cfg) {
      const area = scalar(cfg['search-area']).match(/\d+/g);
      if (area?.length !== 4) throw new Error('RTE text search-area requires four coordinates');
      for (const [i,side] of ['Top','Left','Bottom','Right'].entries()) properties += prop(name+'Area'+side,area[i]!);
    }
  }
  return properties;
}

function field(value: unknown): string {
  const cfg = mapping(value,'RTE field');
  let {row,column,label,text,tabs} = cfg;
  for (const [key,value] of Object.entries(cfg)) {
    const position = /^\((\d+),(\d+)\)/.exec(key);
    const named = /^\((.+?)\)/.exec(key);
    if (position) { [,row,column] = position; text = value; }
    else if (named) { label = named[1]; text = value; }
  }
  let type, properties;
  if (row && column) {
    type = 'CoordInputRowGUI';
    properties = prop(type+'.row',scalar(row)) + prop(type+'.column',scalar(column));
  } else if (label) {
    type = 'LabelInputRowGUI';
    properties = prop(type+'.label',scalar(label));
  } else if (tabs != null) {
    type = 'TabulatorInputRowGui';
    properties = prop('TabulatorInputOffsetGUI.column',scalar(tabs));
  } else throw new Error('RTE field requires coordinates, a label, or tabs');
  return `<elementProp name="elementProp" elementType="${samplerPackage}${type}">${properties}${prop('Input.input',scalar(text))}</elementProp>`;
}

function extractor(value: unknown, cursor: boolean): string {
  const cfg = mapping(value,'RTE extractor');
  const [row,column] = cursor ? ['',''] : coordinates(scalar(cfg['base-position']).replace(/^\(+|\)+$/g,''));
  const properties = prop('RTEExtractor.variablePrefix',scalar(cfg.varname)) + prop('RTEExtractor.positionType',cursor ? 'CURSOR_POSITION' : 'NEXT_FIELD_POSITION')
    + prop('RTEExtractor.row',row) + prop('RTEExtractor.offset',cursor ? '' : scalar(cfg['field-offset'])) + prop('RTEExtractor.column',column);
  return element(extractorType,extractorType+'Gui','Cursor extractor',properties);
}

export function rteSampler(request: Obj, children: string): string {
  const name = scalar(request.label ?? request.url ?? 'None');
  let properties = prop(action+'action',scalar(request['rte-action']));
  if ('wait-for' in request) properties += waits(request['wait-for']);
  if ('fields' in request) {
    if (!Array.isArray(request.fields)) throw new Error('RTE fields must be a list');
    properties += `<elementProp name="Inputs.inputs" elementType="${samplerPackage}Inputs"><collectionProp name="Inputs.inputs">${request.fields.map(field).join('')}</collectionProp></elementProp>`;
  }
  if ('attention-key' in request) properties += prop(action+'attentionKey',scalar(request['attention-key']));
  let extracts = '';
  if (request['extract-cursor-position']) extracts += extractor(request['extract-cursor-position'],true);
  if (request['extract-field-position']) extracts += extractor(request['extract-field-position'],false);
  // The handler writes the sampler package as testclass and the concrete class as the element name.
  return `<${samplerPackage}RTESampler guiclass="${samplerPackage}gui.RTESamplerGui" testclass="${samplerPackage}" testname="${escapeJmx(name)}">${properties}</${samplerPackage}RTESampler><hashTree>${extracts}${children}</hashTree>`;
}
