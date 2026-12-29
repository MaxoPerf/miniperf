import {createRequire} from 'node:module';

const requireParser=createRequire(import.meta.url);
// Not from plan.js: the command line loads this file at startup, and plan.js brings the YAML parser with it.
const isObject=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);

/** The literal module specifiers and open() paths of a k6 script. A real parser keeps
 * comments and strings out, and stays linear on untrusted bundle content. */
export function k6References(text:string,typescript=false):{imports:string[]; opens:string[]} {
  const parser:typeof import('@babel/parser')=requireParser('@babel/parser');
  const pending:unknown[]=[parser.parse(text,{sourceType:'unambiguous',createImportExpressions:true,
    allowReturnOutsideFunction:true,plugins:typescript?['typescript']:[]}).program];
  const imports:string[]=[], opens:string[]=[];
  const literal=(node:unknown,into:string[])=>{
    if(!isObject(node))return;
    const quasis=node.quasis as {value:{cooked?:string}}[]|undefined;
    const value=node.type==='StringLiteral' ? node.value
      : node.type==='TemplateLiteral'&&quasis?.length===1 ? quasis[0]!.value.cooked : undefined;
    if(typeof value==='string')into.push(value);
  };
  // Iterative, so deeply nested input cannot exhaust the stack here.
  while(pending.length){
    const node=pending.pop();
    if(Array.isArray(node)){for(let at=node.length-1;at>=0;at--)pending.push(node[at]);continue;}
    if(!isObject(node)||typeof node.type!=='string')continue;
    if(/^(?:ImportDeclaration|ImportExpression|ExportNamedDeclaration|ExportAllDeclaration)$/.test(node.type))literal(node.source,imports);
    if(node.type==='TSExternalModuleReference')literal(node.expression,imports);
    if(node.type==='CallExpression'&&isObject(node.callee)&&node.callee.type==='Identifier'){
      const [first]=node.arguments as unknown[];
      if(node.callee.name==='require')literal(first,imports);
      if(node.callee.name==='open')literal(first,opens);
    }
    for(const child of Object.values(node))if(child&&typeof child==='object')pending.push(child);
  }
  return {imports,opens};
}
