import {condition} from './conditions.js';
import {credentialLiteral, literalCredential} from './public-literal.js';

const mapping=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const controls=['if','switch','decide','waitFor','while','until'] as const;
const action=/^\s*(?:click|verify|assert|check|open|visit|navigate|fill|enter|type|read|select|press|wait|ensure|confirm|find|choose|scroll|submit|go|load|log\s+in|sign\s+in|add|remove|search\s+for|download|return|tap|close|dismiss|follow|extract|generate|clique|cliquez|vérifiez|ouvrez|sélectionnez|haga\s+clic|verifique|abra|seleccione)\s+\S/i;
const prose=/^(?:(?:is|are|was|were|has|have|had|does|do|did|can|could|will|would|should|what|which|whether|when|where|how)\b\s+\S|\S+\s+.+\?\s*$)/is;
const syntax=(text:string)=>text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,'');
const operators=(text:string)=>/(?:[<>=]|&&|\|\||!\s*=|[{}]|\$\{)/.test(syntax(text));

// Only recognize an unambiguous sentence. Operators, selectors and invalid
// expressions remain native input, where their existing validators reject them.
function question(text:string):boolean {
  const trimmed=text.trim();
  try { condition(trimmed); return false; } catch { /* not a native expression */ }
  return prose.test(trimmed) && !operators(trimmed) && !/^(?:[#.\[]|https?:\/\/)/.test(trimmed);
}
function validate(text:string,path:string) {
  if(!text.trim() || text.length>2000) throw Error(path+': expected prompt text of at most 2000 characters');
  if(credentialLiteral.test(text)||literalCredential(text)) throw Error(path+': expected public prompt text');
  const withoutBindings=text.replace(/\$\$\{|\$\{[a-zA-Z_][\w-]*(?:\.[\w-]+)*\}/g,'');
  if(/\$\{|\$\}/.test(withoutBindings)) throw Error(path+': invalid interpolation');
}

/** Normalize only owned step/control slots; never interpret arbitrary data. */
export function normalizePromptStep(raw:unknown,path:string):unknown {
  if(typeof raw==='string') {
    if(!action.test(raw) && !question(raw)) return raw;
    validate(raw,path);
    // Native use calls and malformed operators are handled by existing parsers.
    if(operators(raw.replace(/\$\{[a-zA-Z_][\w-]*(?:\.[\w-]+)*\}/g,'')) || /^\s*\S+(?:\s+(?:for|in))?\s+[#.\[]/i.test(raw)) return raw;
    return {ai:raw};
  }
  if(!mapping(raw)) return raw;
  let result:Record<string,unknown>|undefined;
  if(!Object.hasOwn(raw,'ai') && typeof raw.assert==='string' && question(raw.assert)) {
    validate(raw.assert,path+'.assert');
    result={...raw,ai:{instruction:raw.assert,action:'assert'}};
    delete result.assert;
  }
  for(const key of controls) {
    const value=raw[key];
    if(typeof value!=='string'||!question(value)) continue;
    validate(value,path+'.'+key);
    result ??= {...raw};
    const options:Record<string,unknown>={ai:value};
    const moved=key==='decide'?['choices']:key==='waitFor'?['refresh','maxAttempts','timeout','interval']:[];
    for(const option of moved) if(Object.hasOwn(result,option)) { options[option]=result[option]; delete result[option]; }
    result[key]=options;
  }
  return result??raw;
}
