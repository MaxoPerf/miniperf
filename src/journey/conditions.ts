import {isDeepStrictEqual} from 'node:util';
import {fields, only, type Fields} from './project.js';
import {interpolate} from './variables.js';

type Operand = (scope:Fields)=>unknown;
type Predicate = (scope:Fields)=>boolean;
// Exporters can check the complete expression with representative values before launch.
type Preflight = {literal:(text:string)=>void};

function boolean(value:unknown):boolean {
  if(typeof value!=='boolean') throw Error('Expected a boolean condition');
  return value;
}

function compare(left:unknown, op:string, right:unknown):boolean {
  switch(op) {
    case '===': case '==': return isDeepStrictEqual(left,right);
    case '!==': case '!=': return !isDeepStrictEqual(left,right);
    case 'contains':
      if (typeof left==='string' && typeof right==='string') return left.includes(right);
      if (Array.isArray(left)) return left.some(item=>isDeepStrictEqual(item,right));
      throw Error('contains requires two strings or an array and a value');
  }
  if (!((typeof left==='number' && typeof right==='number' && Number.isFinite(left) && Number.isFinite(right))
      || (typeof left==='string' && typeof right==='string')))
    throw Error('Ordered comparison requires two numbers or two strings');
  switch(op) {
    case '>': return left>right;
    case '>=': return left>=right;
    case '<': return left<right;
    case '<=': return left<=right;
    default: throw Error('Unsupported comparison');
  }
}

// Parse the authored expression once. Bind values only when executing a selected
// branch, so untrusted outputs never become executable source or operators.
function expression(source:string,onVariable?:(path:string)=>void,preflight?:Preflight):Predicate {
  const pattern=/\s+|===?|!==?|<=?|>=?|&&|\|\||[()!]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\$\{[a-zA-Z_][\w-]*(?:\.[\w-]+)*\}|[a-zA-Z_]\w*(?:\.\w+)*/y;
  const tokens:string[]=[];
  if (source.length>8192) throw Error('Condition exceeds 8192 characters');
  while(pattern.lastIndex<source.length) {
    const pos=pattern.lastIndex;
    const match=pattern.exec(source);
    if (!match) throw Error('Invalid condition at offset '+pos);
    if (match[0].trim()) tokens.push(match[0]);
    if (tokens.length>512) throw Error('Too many tokens in condition');
  }
  let index=0;
  function primary():Operand {
    const token=tokens[index++];
    if (token==='(') {
      const group=parse(1);
      if (tokens[index++]!==')') throw Error('Unclosed condition group');
      return group;
    }
    if (token==='!') {
      const next=primary();
      return scope=>!boolean(next(scope));
    }
    if (token===undefined) throw Error('Missing condition operand');
    if (/^["']/.test(token)) {
      let value:string;
      try {
        value=JSON.parse(token[0]==='"'?token:'"'+token.slice(1,-1).replace(/\\'|\\.|"/g,
          s=>s==="\\'" ? "'" : s==='"' ? '\\"' : s)+'"');
      } catch {throw Error('Invalid string literal in condition');}
      preflight?.literal(value);
      return ()=>value;
    }
    if (/^[-\d]/.test(token)) {
      const number=Number(token);
      if(!Number.isFinite(number)) throw Error('Non-finite condition operand');
      return ()=>number;
    }
    if (token==='true'||token==='false'||token==='null') return ()=>token==='null'?null:token==='true';
    if (!/^[\w$]/.test(token)) throw Error('Invalid condition operand');
    const template=token.startsWith('$')?token:'${'+token+'}';
    const path=template.slice(2,-1);
    if(path==='secret' || path==='env' || path.split('.').some(key=>['constructor','__proto__','prototype'].includes(key)))
      throw Error('Invalid variable name in condition');
    onVariable?.(path);
    return scope=>interpolate(template,scope);
  }
  const precedence:Record<string,number>={'||':1,'&&':2,'==':3,'===':3,'!=':3,'!==':3,'<':4,'>':4,'<=':4,'>=':4};
  function parse(min:number):Operand {
    let result=primary();
    while (Object.hasOwn(precedence,tokens[index]) && precedence[tokens[index]]>=min) {
      const left=result;
      const op=tokens[index++];
      const right=parse(precedence[op]+1);
      if(op==='&&'||op==='||'){
        result=scope=>{
          const a=boolean(left(scope));
          // During preflight both operands must have boolean types, even when
          // this particular representative value would short-circuit.
          if(!preflight && (op==='&&'?!a:a))return a;
          const b=boolean(right(scope));
          return op==='&&'?a&&b:a||b;
        };
      }
      else result=scope=>compare(left(scope),op,right(scope));
    }
    return result;
  }
  const evaluate=parse(1);
  if(index!==tokens.length) throw Error('Unexpected condition token at '+(index+1));
  return scope=>boolean(evaluate(scope));
}

export function condition(value:unknown,onVariable?:(path:string)=>void,preflight?:Preflight):Predicate {
  if (typeof value==='boolean') return ()=>value;
  if (typeof value==='string') return expression(value,onVariable,preflight);
  const spec=fields(value,'condition');
  if (Object.hasOwn(spec,'expression')) {
    only(spec,['expression'],'condition');
    if(typeof spec.expression!=='string') throw Error('Expected condition expression');
    return expression(spec.expression,onVariable,preflight);
  }
  const comparisons:Record<string,string>={equals:'==',notEquals:'!=',gt:'>',gte:'>=',lt:'<',lte:'<=',contains:'contains'};
  const key=Object.keys(spec).find(k=>Object.hasOwn(comparisons,k));
  if(!key||!Object.hasOwn(spec,'actual')||Object.keys(spec).length!==2) throw Error('Expected actual and one comparison operator');
  return scope=>compare(interpolate(spec.actual,scope),comparisons[key],interpolate(spec[key],scope));
}
