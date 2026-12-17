import { XMLParser, XMLValidator } from 'fast-xml-parser';

export type Obj = Record<string, any>;

export function list(value: any): any[] {
  return value == null ? [] : Array.isArray(value) ? value : [value];
}

export function text(value: any): string {
  const content = value && typeof value === 'object' ? value['#text'] : value;
  return typeof content === 'string' || typeof content === 'number' ? String(content) : '';
}

export function xml(source: string, ordered = false, trimValues = true): any {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('DTD and entity declarations are not supported');
  const valid = XMLValidator.validate(source);
  if (valid !== true) throw new Error(`Invalid XML: ${valid.err.msg}`);
  return new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true,
    preserveOrder: ordered, trimValues, parseTagValue: false, processEntities: true,
    // Also decodes numeric character references such as &#xd;, which JMeter writes into bodies.
    htmlEntities: true,
  }).parse(source);
}
