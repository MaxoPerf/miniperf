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

// Invalid native enum values can abort a sampler without a result. Resolve
// expressions in JMeter, but reject invalid literals before opening a socket.
function choice(key:string,value:unknown,choices:string[]):string {
  if(typeof value==='string' && (choices.includes(value)||value.includes('${')))return value;
  throw Error('RTE '+key+' requires '+choices.join(', ')+' or a JMeter variable');
}

const models=new Map([
  ['VT420',['VT420-7']],
  ['TN5250',['IBM-3179-2','IBM-3477-FC']],
  ['TN3270',[2,3,4,5].flatMap(n=>['IBM-3278-M'+n,'IBM-3278-M'+n+'-E'])],
]);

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
  const protocol=choice('rte-protocol',scenario['rte-protocol'],[...models.keys()]);
  properties += prop(connection+'protocol',protocol);
  const config = mapping(scenario['rte-config'],'rte-config');
  properties += prop(connection+'sslType',choice('rte-config.ssl',config.ssl,['NONE','TLS','SSLV3']));
  const terminals=models.get(protocol)??[...models.values()].flat();
  properties += prop(connection+'terminalType',choice('rte-config.terminal-type',config['terminal-type'],terminals));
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

function fieldIndex(value:unknown){
  const literal=scalar(value);
  if(!literal.includes('${')&&(!/^\d+$/.test(literal)||Number(literal)>2147483647))
    throw Error('RTE field coordinates and tabs must be nonnegative integers');
  return literal;
}

function field(value: unknown): string {
  const cfg = mapping(value,'RTE field');
  let {row,column,label,text,tabs} = cfg;
  let addresses=Number(row!==undefined||column!==undefined)+Number(label!==undefined)+Number(tabs!==undefined);
  for (const [key,value] of Object.entries(cfg)) {
    const position = /^\((\d+),(\d+)\)$/.exec(key);
    const named = /^\((.+?)\)$/.exec(key);
    if(named)addresses++;
    if (position) { [,row,column] = position; text = value; }
    else if (named) { label = named[1]; text = value; }
  }
  let type, properties;
  if(addresses!==1)throw Error('RTE field requires exactly one address using coordinates, a label or tabs');
  if (row!==undefined && column!==undefined) {
    type = 'CoordInputRowGUI';
    properties = prop(type+'.row',fieldIndex(row)) + prop(type+'.column',fieldIndex(column));
  } else if (label) {
    type = 'LabelInputRowGUI';
    properties = prop(type+'.label',scalar(label));
  } else if (tabs != null) {
    type = 'TabulatorInputRowGui';
    properties = prop('TabulatorInputOffsetGUI.column',fieldIndex(tabs));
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
  const operation=choice('rte-action',request['rte-action'],['CONNECT','SEND_INPUT','DISCONNECT']);
  let properties = prop(action+'action',operation);
  if ('wait-for' in request) properties += waits(request['wait-for']);
  if ('fields' in request || operation==='SEND_INPUT' || operation.includes('${')) {
    const inputs='fields' in request ? request.fields : [];
    if (!Array.isArray(inputs)) throw new Error('RTE fields must be a list');
    properties += `<elementProp name="Inputs.inputs" elementType="${samplerPackage}Inputs"><collectionProp name="Inputs.inputs">${inputs.map(field).join('')}</collectionProp></elementProp>`;
  }
  if ('attention-key' in request) properties += prop(action+'attentionKey',scalar(request['attention-key']));
  let extracts = '';
  if (request['extract-cursor-position']) extracts += extractor(request['extract-cursor-position'],true);
  if (request['extract-field-position']) extracts += extractor(request['extract-field-position'],false);
  // The handler writes the sampler package as testclass and the concrete class as the element name.
  return `<${samplerPackage}RTESampler guiclass="${samplerPackage}gui.RTESamplerGui" testclass="${samplerPackage}" testname="${escapeJmx(name)}">${properties}</${samplerPackage}RTESampler><hashTree>${extracts}${children}</hashTree>`;
}
