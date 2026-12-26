import {isDeepStrictEqual} from 'node:util';

// JSONPath for response checks and extractions: fields, quoted keys, indices (also negative), `*`, slices, unions,
// `..` descent and `[?...]` filters with comparisons, `&&`, `||`, `!` and existence tests. Filters are parsed and
// evaluated by this module. Nothing in a path is ever run as script text, and every walk is counted.

type Operand={literal:unknown}|{query:Query};
type Expr=
  |{kind:'or'|'and';items:Expr[]}|{kind:'not';item:Expr}|{kind:'test';query:Query}
  |{kind:'compare';op:'=='|'!='|'<'|'<='|'>'|'>=';left:Operand;right:Operand};
type Selector=
  |{name:string}|{index:number}|{all:boolean}
  |{slice:[number|undefined,number|undefined,number|undefined]}|{filter:Expr};
type Segment={deep:boolean;selectors:Selector[]};
type Query={root:boolean;segments:Segment[]};

export type JsonPath={keys:(string|number)[];project:boolean;segments:Segment[]};
/** What one response may cost: entries looked at by `*`, slices, unions and filters, and nodes visited by `..`. */
export type Budget={entries:number;nodes:number};

export const entryLimit=4096;
export const nodeLimit=100000;
const maxSegments=32,maxLength=4096,maxExpression=64,maxDepth=4;
const quoted=/'((?:[^'\\\p{Cc}]|\\['\\])*)'|"((?:[^"\\\p{Cc}]|\\["\\])*)"/uy;
const name=/[\w-]+/y;
const integer=/-?\d+/y;
const slice=/(-?\d+)?[ ]*:[ ]*(-?\d+)?(?:[ ]*:[ ]*(-?\d+)?)?/y;
const number=/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

class Parser {
  at=0;
  expressions=0;
  keys:(string|number)[]=[];
  constructor(readonly source:string) {}
  fail():never {throw Error('Invalid JSONPath at position '+this.at);}
  peek(text:string) {return this.source.startsWith(text,this.at);}
  skip() {while(this.source[this.at]===' ')this.at++;}
  take(text:string) {
    this.skip();
    if(!this.peek(text))return false;
    this.at+=text.length;
    return true;
  }
  match(pattern:RegExp) {
    pattern.lastIndex=this.at;
    const found=pattern.exec(this.source);
    if(found)this.at=pattern.lastIndex;
    return found;
  }
  text() {
    const found=this.match(quoted);
    return found?(found[1]??found[2]).replace(/\\(.)/g,'$1'):undefined;
  }
  segments(inFilter:boolean):Segment[] {
    const segments:Segment[]=[];
    for(;;) {
      const deep=this.peek('..');
      if(deep)this.at+=2;
      else if(this.peek('.'))this.at++;
      else if(!this.peek('['))break;
      if(this.peek('[')&&(deep||this.source[this.at-1]!=='.')){segments.push({deep,selectors:this.brackets()});continue;}
      if(this.source[this.at]==='*'){this.at++;segments.push({deep,selectors:[{all:true}]});continue;} // `.*` also takes object values
      const found=this.match(name);
      if(!found)this.fail();
      this.keys.push(found[0]);
      segments.push({deep,selectors:[{name:found[0]}]});
    }
    if(!inFilter&&this.at<this.source.length)this.fail();
    return segments;
  }
  brackets():Selector[] {
    this.at++; // [
    const selectors:Selector[]=[];
    do {
      this.skip();
      const key=this.text();
      const found=key===undefined?this.match(slice):null;
      if(key!==undefined){this.keys.push(key);selectors.push({name:key});}
      else if(this.source[this.at]==='*'){this.at++;selectors.push({all:false});} // `[*]` takes array entries only, as it always did
      else if(this.source[this.at]==='?'){this.at++;selectors.push({filter:this.or(1)});}
      else if(found)selectors.push({slice:[found[1],found[2],found[3]].map(x=>x===undefined?undefined:Number(x)) as Extract<Selector,{slice:unknown}>['slice']});
      else {
        const index=this.match(integer);
        if(!index||!Number.isSafeInteger(Number(index[0])))this.fail();
        this.keys.push(Number(index[0]));
        selectors.push({index:Number(index[0])});
      }
      this.skip();
    } while(this.source[this.at]===','&&++this.at);
    if(this.source[this.at++]!==']')this.fail();
    return selectors;
  }
  or(depth:number):Expr {
    if(depth>maxDepth)this.fail();
    const items=[this.and(depth)];
    while(this.take('||'))items.push(this.and(depth));
    return items.length===1?items[0]:{kind:'or',items};
  }
  and(depth:number):Expr {
    const items=[this.unary(depth)];
    while(this.take('&&'))items.push(this.unary(depth));
    return items.length===1?items[0]:{kind:'and',items};
  }
  unary(depth:number):Expr {
    this.skip();
    if(++this.expressions>maxExpression)this.fail();
    if(this.peek('!')&&!this.peek('!=')){this.at++;return {kind:'not',item:this.unary(depth)};}
    if(this.take('(')){
      const inner=this.or(depth+1);
      if(!this.take(')'))this.fail();
      return inner;
    }
    const left=this.operand();
    this.skip();
    const op=(['==','!=','<=','>=','<','>'] as const).find(op=>this.peek(op));
    if(!op) {
      if('literal' in left)this.fail();
      return {kind:'test',query:left.query};
    }
    this.at+=op.length;
    const right=this.operand();
    // A comparison needs one value on each side.
    for(const side of [left,right])
      if('query' in side&&side.query.segments.some(s=>s.deep||s.selectors.length!==1||!('name' in s.selectors[0]||'index' in s.selectors[0])))this.fail();
    return {kind:'compare',op,left,right};
  }
  operand():Operand {
    this.skip();
    const root=this.source[this.at]==='$';
    if(root||this.source[this.at]==='@'){this.at++;return {query:{root,segments:this.segments(true)}};}
    const text=this.text();
    if(text!==undefined)return {literal:text};
    const found=this.match(number);
    if(found)return {literal:Number(found[0])};
    for(const [word,value] of [['true',true],['false',false],['null',null]] as const)
      if(this.peek(word)&&!/\w/.test(this.source[this.at+word.length]??'')){this.at+=word.length;return {literal:value};}
    return this.fail();
  }
}

/** The parsed path, or undefined when the text is not a supported JSONPath. Never throws. */
export function parseJsonPath(source:string):JsonPath|undefined {
  if(!source.startsWith('$')||source.length>maxLength)return;
  const parser=new Parser(source);
  parser.at=1;
  try {
    const segments=parser.segments(false);
    const project=segments.some(s=>s.deep||s.selectors.length>1||s.selectors.some(x=>!('name' in x)&&!('index' in x)));
    // Several matches are read as a list, which is bounded by the segment count.
    if(project&&segments.length>maxSegments)return;
    return {keys:parser.keys,project,segments};
  } catch {return;}
}

const children=(node:unknown):unknown[]=>
  Array.isArray(node)?node:node&&typeof node==='object'?Object.values(node):[];
const NOTHING=Symbol('nothing');

function spend(budget:Budget,count:number) {
  budget.entries-=count;
  if(budget.entries<0)throw Error('JSONPath expansion exceeded '+entryLimit+' array entries per response');
}

type Run={root:unknown;budget:Budget};

function choose(selector:Selector,node:unknown,out:unknown[],run:Run,deep:boolean) {
  if('name' in selector) {
    // Arrays answer only `length`, as a plain path always did. Descent reads objects.
    if(node&&typeof node==='object'&&!(deep&&Array.isArray(node))&&Object.hasOwn(node,selector.name))
      out.push((node as Record<string,unknown>)[selector.name]);
  } else if('index' in selector) {
    if(Array.isArray(node)) {
      const index=selector.index<0?node.length+selector.index:selector.index;
      if(index>=0&&index<node.length)out.push(node[index]);
    }
  } else if('all' in selector) {
    const items=selector.all||Array.isArray(node)?children(node):[];
    spend(run.budget,items.length);
    out.push(...items);
  } else if('slice' in selector) {
    if(!Array.isArray(node))return;
    const [from,to,by=1]=selector.slice,length=node.length;
    if(by===0)return;
    const clamp=(value:number,low:number,high:number)=>Math.min(Math.max(value,low),high);
    const fold=(value:number)=>value<0?length+value:value;
    if(by>0) {
      for(let i=clamp(from===undefined?0:fold(from),0,length),end=clamp(to===undefined?length:fold(to),0,length);i<end;i+=by){spend(run.budget,1);out.push(node[i]);}
    } else {
      for(let i=clamp(from===undefined?length-1:fold(from),-1,length-1),end=clamp(to===undefined?-1:fold(to),-1,length-1);i>end;i+=by){spend(run.budget,1);out.push(node[i]);}
    }
  } else {
    const items=children(node);
    spend(run.budget,items.length);
    for(const item of items)if(holds(selector.filter,item,run))out.push(item);
  }
}

function descendants(node:unknown,run:Run) {
  const found:unknown[]=[],stack=[node];
  while(stack.length) {
    const item=stack.pop();
    if(--run.budget.nodes<0)throw Error('JSONPath descent exceeded '+nodeLimit+' nodes per response');
    found.push(item);
    const below=children(item);
    for(let i=below.length-1;i>=0;i--)stack.push(below[i]);
  }
  return found;
}

function walk(segments:Segment[],start:unknown[],run:Run) {
  let nodes=start;
  for(const {deep,selectors} of segments) {
    const out:unknown[]=[];
    for(const node of nodes)
      for(const at of deep?descendants(node,run):[node])
        for(const selector of selectors)choose(selector,at,out,run,deep);
    if(out.length>entryLimit)throw Error('JSONPath matched more than '+entryLimit+' values');
    nodes=out;
  }
  return nodes;
}

function value(side:Operand,current:unknown,run:Run):unknown {
  if('literal' in side)return side.literal;
  const found=walk(side.query.segments,[side.query.root?run.root:current],run);
  return found.length?found[0]:NOTHING;
}

// Types never convert: the number 2 and the text "2" are different values, as in RFC 9535.
function holds(expr:Expr,current:unknown,run:Run):boolean {
  switch(expr.kind) {
    case 'or':return expr.items.some(item=>holds(item,current,run));
    case 'and':return expr.items.every(item=>holds(item,current,run));
    case 'not':return !holds(expr.item,current,run);
    case 'test':return walk(expr.query.segments,[expr.query.root?run.root:current],run).length>0;
    case 'compare': {
      const left=value(expr.left,current,run),right=value(expr.right,current,run);
      const same=left===NOTHING||right===NOTHING?left===right:isDeepStrictEqual(left,right);
      if(expr.op==='==')return same;
      if(expr.op==='!=')return !same;
      const ordered=(typeof left==='number'&&typeof right==='number')||(typeof left==='string'&&typeof right==='string');
      if(!ordered)return (expr.op==='<='||expr.op==='>=')&&same;
      const a=left as number,b=right as number;
      return expr.op==='<'?a<b:expr.op==='<='?a<=b:expr.op==='>'?a>b:a>=b;
    }
  }
}

/** Every match of the path in document order. Throws an error that names the limit that stopped it. */
export function selectJsonPath(path:JsonPath,document:unknown,budget:Budget):unknown[] {
  return walk(path.segments,[document],{root:document,budget});
}
