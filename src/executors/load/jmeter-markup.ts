import { mapping } from '../../plan.js';
import { bool, element, prop } from './jmeter-elements.js';

type Kind = 'extract-css-jquery' | 'extract-xpath';

function scalar(value: unknown): string {
  if (value == null) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  throw new Error('JMeter markup extractor properties must be scalars');
}

export function markupExtractors(kind: Kind, entries: unknown): string {
  const css = kind === 'extract-css-jquery';
  const selector = css ? 'expression' : 'xpath';
  return Object.entries(mapping(entries, kind)).map(([name, value]) => {
    const config = value !== null && typeof value === 'object'
      ? mapping(value, kind + '.' + name) : {[selector]: value};
    const property = (key: string, fallback?: unknown) => scalar(Object.hasOwn(config, key) ? config[key] : fallback);
    // JMeter interprets the selector, scope and match number when it processes a sample.
    const scope = (config.scope ? prop('Sample.scope', scalar(config.scope)) : '')
      + (config.scope === 'variable' ? prop('Scope.variable', property('from-variable')) : '');
    if (css) {
      return element('HtmlExtractor', 'HtmlExtractorGui', 'Get ' + name,
        prop('HtmlExtractor.refname', name) + prop('HtmlExtractor.expr', property(selector))
        + prop('HtmlExtractor.attribute', property('attribute', '')) + prop('HtmlExtractor.match_number', property('match-no', 0))
        + prop('HtmlExtractor.default', property('default', 'NOT_FOUND')) + scope);
    }
    return element('XPathExtractor', 'XPathExtractorGui', 'Get ' + name,
      prop('XPathExtractor.refname', name) + prop('XPathExtractor.xpathQuery', property(selector))
      + prop('XPathExtractor.default', property('default', 'NOT_FOUND')) + bool('XPathExtractor.validate', Boolean(config['validate-xml']))
      + bool('XPathExtractor.whitespace', Boolean(config['ignore-whitespace'] === undefined ? true : config['ignore-whitespace']))
      + prop('XPathExtractor.matchNumber', property('match-no', -1)) + bool('XPathExtractor.namespace', Boolean(config['use-namespaces']))
      + bool('XPathExtractor.tolerant', Boolean(config['use-tolerant-parser'])) + scope);
  }).join('');
}
