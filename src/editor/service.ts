// Editor intelligence for native journey YAML. No Node built-ins, so a web
// editor can use the same completion, navigation and diagnostics as the LSP.
import {looksLikeQuestion} from '../journey/prompt-syntax.js';
import {aliasFor} from '../yaml-spelling.js';
import {Ajv2020,type ErrorObject} from 'ajv/dist/2020.js';
import {isMap,isScalar,isSeq,LineCounter,parseDocument} from 'yaml';

/** Lines and columns are zero based, as in the Language Server Protocol. */
export interface Position {line:number;character:number}
export interface Range {start:Position;end:Position}
export interface Diagnostic {range:Range;message:string;severity?:1|2;
  /** Set for a problem in a flow file. `range` and `message` then point there from the project. */
  at?:{file:string;line:number;column:number;message:string}}
export interface Completion {label:string;kind:'key'|'value'|'variable';detail?:string}
export type SymbolKind='scenario'|'variable'|'flow';
export interface SymbolUse {kind:SymbolKind;name:string;range:Range;definition:boolean}

type Schema=Record<string,any>;
const interpolation=/(?<!\$)\$\{([A-Za-z_]\w*)(?=[}.])/g;

function lineIndex(text:string){
  const starts=[0];
  for(let i=text.indexOf('\n');i>=0;i=text.indexOf('\n',i+1))starts.push(i+1);
  const position=(offset:number):Position=>{
    let low=0,high=starts.length-1;
    while(low<high){const mid=(low+high+1)>>1;if(starts[mid]<=offset)low=mid;else high=mid-1;}
    return {line:low,character:offset-starts[low]};
  };
  return {position,range:(from:number,to:number):Range=>({start:position(from),end:position(to)}),
    offset:(at:Position)=>(starts[at.line]??text.length)+at.character};
}

const parse=(text:string)=>parseDocument(text,{prettyErrors:false,lineCounter:new LineCounter()});

// Condition tokens, matching src/journey/conditions.ts: string literals and
// ${...} are skipped, so a capture is a bare variable read.
const conditionRead=/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\$\{[^}]*\}|(?<![\w.])([A-Za-z_]\w*)(?:\.\w+)*/g;
const literals=['true','false','null','contains'];
const evaluations=/^(scriptEval|storeEval|assertEval)$/;

/** Symbol uses, plus the scalars whose bare names cannot be verified (scripts and text calls). */
function scan(text:string){
  const doc=parse(text),at=lineIndex(text),found:SymbolUse[]=[],opaque:[number,number][]=[];
  function add(kind:SymbolKind,name:string,from:number,definition:boolean){
    found.push({kind,name,definition,range:at.range(from,from+name.length)});
  }
  // Quoted scalars start one character before their value.
  const start=(node:any)=>node.range[0]+(text[node.range[0]]==='"'||text[node.range[0]]==="'"?1:0);
  const named=(node:unknown):node is {value:string;range:[number,number,number]}=>isScalar(node)&&typeof node.value==='string';
  function condition(node:unknown){
    if(isMap(node)){for(const {key,value} of node.items)if(named(key)&&key.value==='expression')condition(value);return;}
    if(!named(node)||looksLikeQuestion(node.value))return;
    const from=start(node);
    // Escapes and block scalars move offsets, so those are not editable.
    if(text.slice(from,from+node.value.length)!==node.value){opaque.push([node.range[0],node.range[1]]);return;}
    for(const match of node.value.matchAll(conditionRead))
      if(match[1]&&!literals.includes(match[1]))add('variable',match[1],from+match.index,false);
  }
  // A mapping in a request body can also have an "if" key.
  function stepPath(path:(string|number)[]){
    let i=path[0]==='scenarios'?2:0;
    if(path[i++]!=='steps')return false;
    while(typeof path[i++]==='number'){
      if(i===path.length)return true;
      if(path[i]==='cases')i+=2;
      else if(['then','else','steps','do'].includes(String(path[i])))i++;
      else return false;
    }
    return false;
  }
  function walk(node:unknown,path:(string|number)[],code:boolean){
    if(isMap(node)){
      const evaluation=node.items.some(({key,value})=>named(key)&&key.value==='action'&&named(value)&&evaluations.test(value.value));
      for(const {key,value} of node.items){
        if(!named(key))continue;
        const name=key.value,parent=path.at(-1);
        if(path.length===1&&parent==='scenarios')add('scenario',name,start(key),true);
        else if(parent==='variables'||/^extract([-A-Z]|$)/.test(String(parent)))add('variable',name,start(key),true);
        if(named(value)){
          if(name==='save')add('variable',value.value,start(value),true);
          else if(name==='scenario'&&parent!==undefined&&path.at(-2)==='execution')add('scenario',value.value,start(value),false);
          else if(name==='use')add('flow',value.value,start(value),false);
        }
        if((name==='if'||name==='assert')&&stepPath(path))condition(value);
        // Script variable lists are verified references, not code.
        walk(value,[...path,name],name!=='vars'&&(code||evaluation||evaluations.test(name)||name==='code'));
      }
    }
    else if(isSeq(node))node.items.forEach((item,index)=>{
      const owner=path.at(-1);
      if(named(item)&&(owner==='resetVariables'||path.at(-2)==='vars'&&/^(read|write|reset)$/.test(String(owner))))
        add('variable',item.value,start(item),false);
      // A text step such as "use login with user=var:name" reads by bare name.
      walk(item,[...path,index],code||named(item)&&/^(steps|then|else|do)$/.test(String(owner)));
    });
    else if(isScalar(node)&&node.range){
      const source=text.slice(node.range[0],node.range[1]);
      for(const match of source.matchAll(interpolation))add('variable',match[1],node.range[0]+match.index+2,false);
      if(code)opaque.push([node.range[0],node.range[1]]);
    }
  }
  walk(doc.contents,[],false);
  return {found,opaque};
}

/** Every scenario, variable and flow name the document defines or reads. */
export function symbols(text:string):SymbolUse[]{return scan(text).found;}

const inside=({start,end}:Range,at:Position)=>at.line===start.line&&at.character>=start.character&&at.character<=end.character;
export function symbolAt(text:string,at:Position){return symbols(text).find(item=>inside(item.range,at));}

export function references(text:string,at:Position){
  const target=symbolAt(text,at);
  return target?symbols(text).filter(item=>item.kind===target.kind&&item.name===target.name):[];
}

/** Offset of an occurrence of name that is not one of the verified uses. */
function unverified(text:string,name:string,uses:SymbolUse[],opaque:[number,number][]):number|undefined{
  const offsets=lineIndex(text),known=new Set(uses.map(item=>offsets.offset(item.range.start)));
  const stray=(node:unknown):number|undefined=>{
    if(isMap(node)){for(const {key,value} of node.items){const found=stray(key)??stray(value);if(found!==undefined)return found;}}
    else if(isSeq(node)){for(const item of node.items){const found=stray(item);if(found!==undefined)return found;}}
    else if(isScalar(node)&&node.value===name&&node.range){
      const from=node.range[0];
      if(!known.has(from)&&!known.has(from+1))return from;
    }
  };
  const whole=stray(parse(text).contents);
  if(whole!==undefined)return whole;
  const word=new RegExp('(?<![\\w-])'+name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\w-])','g');
  for(const [from,to] of opaque)for(const match of text.slice(from,to).matchAll(word))
    if(!known.has(from+match.index))return from+match.index;
}

/**
 * Rename only when every occurrence is understood. Throws with the reason.
 * A variable can be read by any flow the file uses, so pass their text by `use:` name.
 */
export function rename(text:string,at:Position,next:string,flows:Readonly<Record<string,string>>={}):{range:Range;newText:string}[]{
  const target=symbolAt(text,at);
  if(!target)throw Error('Place the cursor on a scenario or variable name');
  if(target.kind==='flow')throw Error('Rename the flow file and its use: references together');
  if(!(target.kind==='variable'?/^[A-Za-z_]\w*$/:/^[A-Za-z_][\w -]*$/).test(next))throw Error('Invalid '+target.kind+' name');
  const {found:all,opaque}=scan(text);
  if(all.some(item=>item.kind===target.kind&&item.name===next))throw Error(next+' is already used');
  const uses=all.filter(item=>item.kind===target.kind&&item.name===target.name);
  if(!uses.some(item=>item.definition))throw Error(target.name+' is not defined in this file');
  const unknown=unverified(text,target.name,uses,opaque);
  if(unknown!==undefined)throw Error(target.name+' also appears on line '+(lineIndex(text).position(unknown).line+1)+
    ' where rename cannot verify it. Edit that line first.');
  if(target.kind==='variable'){
    const pending=all.filter(item=>item.kind==='flow').map(item=>item.name),seen=new Set<string>();
    for(let name=pending.pop();name!==undefined;name=pending.pop()){
      if(seen.has(name))continue;
      seen.add(name);
      if(!Object.hasOwn(flows,name))throw Error('Rename cannot read flow '+name+' to verify '+target.name);
      const flow=scan(flows[name]);
      if(flow.found.some(item=>item.kind==='variable'&&item.name===target.name)||
         unverified(flows[name],target.name,[],flow.opaque)!==undefined)
        throw Error(target.name+' also appears in flow '+name+'. Edit that flow first.');
      pending.push(...flow.found.filter(item=>item.kind==='flow').map(item=>item.name));
    }
  }
  return uses.map(item=>({range:item.range,newText:next}));
}

export function createEditor(schema:Schema){
  const validator=new Ajv2020({allErrors:true,verbose:true,strict:false,validateFormats:false}).compile(schema);
  const deref=(node:Schema):Schema=>node.$ref?deref(schema.$defs[node.$ref.slice('#/$defs/'.length)]):node;
  // Every subschema that can describe a value, ignoring which branch applies.
  function branches(node:Schema|undefined,seen=new Set<Schema>()):Schema[]{
    if(!node||typeof node!=='object')return [];
    const current=deref(node);
    if(seen.has(current))return [];
    seen.add(current);
    return [current,...['anyOf','oneOf','allOf'].flatMap(key=>(current[key]??[]).flatMap((item:Schema)=>branches(item,seen))),
      ...branches(current.then,seen),...branches(current.else,seen)];
  }
  function child(nodes:Schema[],key:string|number):Schema[]{
    return nodes.flatMap(node=>branches(typeof key==='number'?node.items:
      node.properties?.[key]??(typeof node.additionalProperties==='object'?node.additionalProperties:undefined)));
  }

  // Legacy step mappings allow extension fields. Only diagnose an unrecognized key
  // when no action matches, using the same schema vocabulary as completion.
  const stepBranches=branches(schema.$defs?.step);
  const stepKeys=new Set(stepBranches.flatMap(branch=>Object.keys(branch.properties??{})));
  const actionChoices=new Set(stepBranches.filter(branch=>branch.oneOf&&branch.properties&&branch.additionalProperties!==false));
  const unmatchedStep=(error:ErrorObject)=>error.keyword==='oneOf'&&error.params.passingSchemas===null&&
    error.parentSchema!==undefined&&actionChoices.has(error.parentSchema);

  function diagnostics(text:string):Diagnostic[]{
    const lines=new LineCounter();
    const doc=parseDocument(text,{prettyErrors:false,lineCounter:lines});
    const at=lineIndex(text);
    const issues=[...doc.errors,...doc.warnings];
    if(issues.length)return issues.map(issue=>({range:at.range(issue.pos[0],issue.pos[1]),message:issue.message}));
    let value:unknown;
    try{value=doc.toJS({maxAliasCount:50});}
    catch(error){return [{range:at.range(0,0),message:(error as Error).message}];}
    if(validator(value))return [];
    const errors=validator.errors as ErrorObject[];
    const summaries=new Set(['if','anyOf','oneOf','not']);
    // Report the deepest concrete problem instead of every enclosing branch.
    const specific=errors.filter(error=>!summaries.has(error.keyword)||unmatchedStep(error));
    const deepest=(specific.length?specific:errors).filter(error=>!errors.some(other=>other.instancePath.startsWith(error.instancePath+'/')));
    const result=new Map<string,Diagnostic>();
    const report=(diagnostic:Diagnostic)=>result.set(JSON.stringify(diagnostic),diagnostic);
    for(const error of deepest.length?deepest:errors){
      const path=error.instancePath.split('/').slice(1).map(part=>part.replaceAll('~1','/').replaceAll('~0','~'));
      let node:any=doc.contents,range:[number,number]=[node?.range?.[0]??0,node?.range?.[0]??0];
      for(const part of path){
        const pair=isMap(node)?node.items.find((item:any)=>String(item.key?.value)===part):undefined;
        const next:any=pair?pair.value:isSeq(node)?node.items[Number(part)]:undefined;
        const mark:any=pair?pair.key:next;
        if(mark?.range)range=[mark.range[0],mark.range[1]];
        node=next;
      }
      if(unmatchedStep(error)&&isMap(node)){
        for(const {key} of node.items){
          if(isScalar(key)&&key.range&&typeof key.value==='string'&&!stepKeys.has(key.value))
            report({range:at.range(key.range[0],key.range[1]),message:'Unknown key '+key.value});
        }
        continue;
      }
      let message=(path.join('.')||'project')+' '+error.message;
      if(error.keyword==='additionalProperties'){
        const extra=error.params.additionalProperty as string;
        const pair=isMap(node)?node.items.find((item:any)=>String(item.key?.value)===extra):undefined;
        const key=pair?.key as any;
        if(key?.range)range=[key.range[0],key.range[1]];
        message='Unknown key '+extra;
      }else if(error.keyword==='enum')message+=': '+(error.params.allowedValues as unknown[]).join(', ');
      report({range:at.range(...range),message});
    }
    // Twenty places, not twenty messages: one unknown step alone has more alternatives than that.
    const found=[...result.values()],places=new Set([...new Set(found.map(item=>JSON.stringify(item.range)))].slice(0,20));
    return found.filter(item=>places.has(JSON.stringify(item.range)));
  }

  /** Works on half-typed documents, so the cursor path comes from indentation. */
  function completions(text:string,at:Position,flows:readonly string[]=[]):Completion[]{
    const lines=text.split('\n'),line=(lines[at.line]??'').slice(0,at.character);
    const variables=()=>[...new Set(symbols(text).filter(item=>item.kind==='variable'&&item.definition).map(item=>item.name))];
    if(/\$\{[A-Za-z_]*\w*$/.test(line))return variables().map(label=>({label,kind:'variable'}));
    const pattern=/^( *)((?:- +)*)(?:([^\s:#'"][^:#]*?):(?=\s|$))?/;
    const [,indent,dashes,current]=pattern.exec(line)!;
    const column=indent.length+dashes.length;
    const path:(string|number)[]=[],siblings=new Set<string>();
    let depth=column,item=dashes.length>0;
    if(item)path.unshift(0);
    let dash=item?indent.length:-1;
    for(let i=at.line-1;i>=0;i--){
      const match=pattern.exec(lines[i])!;
      if(!lines[i].trim()||lines[i].trimStart().startsWith('#'))continue;
      const keyColumn=match[1].length+match[2].length;
      if(match[3]&&keyColumn===column&&depth===column&&!dashes)siblings.add(match[3]);
      // A list may sit at the same indentation as the key that owns it.
      if(match[3]&&(dash<0?keyColumn<depth:keyColumn<=dash)){
        path.unshift(match[3]);
        depth=keyColumn;dash=-1;
      }
      if(match[2]&&match[1].length<depth){path.unshift(0);depth=match[1].length;dash=depth;}
    }
    let nodes=branches(schema);
    for(const part of path)nodes=child(nodes,part);
    const unique=(items:Completion[])=>[...new Map(items.map(value=>[value.label,value])).values()];
    if(current!==undefined){
      if(current==='use')return flows.map(label=>({label,kind:'value'}));
      if(current==='scenario'&&path.includes('execution'))
        return symbols(text).filter(value=>value.kind==='scenario'&&value.definition).map(value=>({label:value.name,kind:'value'}));
      // YAML reads a leading ! as a tag and > as a block scalar.
      const quoteOperator=current==='condition'&&path.includes('criteria')&&!/:\s*['"]/.test(line);
      // frozen replays an AI action's pin. Control steps (if, switch, loops, waits) never accept it.
      const control=current==='mode'&&['decide','switch','while','until','repeat','if','waitFor','wait-for'].some(key=>siblings.has(key));
      return unique(child(nodes,current).flatMap(node=>[...node.enum??[],...node.const===undefined?[]:[node.const],
        ...node.type==='boolean'?[true,false]:[]]).filter(value=>!(control&&value==='frozen')).map(value=>({label:quoteOperator?JSON.stringify(value):String(value),kind:'value' as const})));
    }
    return unique(nodes.flatMap(node=>Object.entries(node.properties??{}).map(([label,value])=>(
      {label,kind:'key' as const,detail:deref(value as Schema).description}))))
      .filter(value=>!siblings.has(value.label)&&!siblings.has(aliasFor(value.label)));
  }
  return {diagnostics,completions,symbols,symbolAt,references,rename};
}
