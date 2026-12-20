import {hasExpressionSyntax, looksLikeQuestion} from './prompt-syntax.js';
import {condition} from './conditions.js';
import {credentialLiteral, literalCredential} from './public-literal.js';

const mapping=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const controls=['if','switch','decide','waitFor','while','until'] as const;
const action=/^\s*(?:click|verify|assert|check|open|visit|navigate|fill|enter|type|read|select|press|wait|ensure|confirm|find|choose|scroll|submit|go|load|log\s+in|sign\s+in|add|remove|search\s+for|download|return|tap|close|dismiss|follow|extract|generate|clique|cliquez|vérifiez|ouvrez|sélectionnez|haga\s+clic|verifique|abra|seleccione)\s+\S/i;

// Only recognize an unambiguous sentence. Operators, selectors and invalid
// expressions remain native input, where their existing validators reject them.
export function isPromptQuestion(text:string):boolean {
  if (!looksLikeQuestion(text)) return false;
  try { condition(text.trim()); return false; } catch { return true; }
}

// Only for the editor's runtime verbs. Bare YAML prompts never authorize a click.
export function runtimeVerb(instruction:string) {
  if (/^(click|tap)\s/i.test(instruction)) return 'act';
  if (/^(assert|verify)\s/i.test(instruction) || (!action.test(instruction) && isPromptQuestion(instruction))) return 'assert';
}

export function hasInstructionExpression(text:string) {
  const withoutBindings=text.replace(/\$\{[a-zA-Z_][\w-]*(?:\.[\w-]+)*\}/g,'');
  return /\$\{|\$\}/.test(withoutBindings) || hasExpressionSyntax(withoutBindings);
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
    // A trailing question mark does not make a command an implicit AI step.
    if (/^\s*(?:@|(?:use|if|else|otherwise|repeat|switch|decide|wait-?for|while|until)\b)/i.test(raw)) return raw;
    if(!action.test(raw) && !isPromptQuestion(raw)) return raw;
    validate(raw,path);
    // Native use calls and malformed operators are handled by existing parsers.
    if(hasInstructionExpression(raw) || /^\s*\S+(?:\s+(?:for|in))?\s+[#.\[]/i.test(raw)) return raw;
    return {ai:raw};
  }
  if(!mapping(raw)) return raw;
  let result:Record<string,unknown>|undefined;
  if(!Object.hasOwn(raw,'ai') && typeof raw.assert==='string' && isPromptQuestion(raw.assert)) {
    validate(raw.assert,path+'.assert');
    result={...raw,ai:{instruction:raw.assert,action:'assert'}};
    delete result.assert;
  }
  for(const key of controls) {
    const value=raw[key];
    if(typeof value!=='string'||!isPromptQuestion(value)) continue;
    validate(value,path+'.'+key);
    result ??= {...raw};
    const options:Record<string,unknown>={ai:value};
    const moved=key==='decide'?['choices']:key==='waitFor'?['refresh','maxAttempts','timeout','interval']:[];
    for(const option of moved) if(Object.hasOwn(result,option)) { options[option]=result[option]; delete result[option]; }
    result[key]=options;
  }
  return result??raw;
}
