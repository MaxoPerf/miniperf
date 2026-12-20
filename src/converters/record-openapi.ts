import {parse} from 'yaml';

type Obj=Record<string,any>;
const methods=['get','put','post','delete','options','head','patch'];
// Same posture as record-har: never keep credentials or connection-specific headers.
const dropped=/^(cookie|authorization|proxy-authorization|host|content-length)$/i;
const literal=(s:string)=>s.replaceAll('${',()=> '$${');

/** OpenAPI 3.x + a named example -> one request step. swagger.ts only reads Swagger 2.0, so this reads 3.x itself. */
export function convertOpenapiExampleToSteps(source:string,name:string) {
  let doc:Obj;
  try {doc=parse(source,{maxAliasCount:50});} catch {throw Error('Not an OpenAPI document');}
  if (!doc || typeof doc!=='object' || !/^3\./.test(String(doc.openapi)) || !doc.paths || typeof doc.paths!=='object')
    throw Error('Only OpenAPI 3.x documents are supported');
  // Local $ref only, with a depth cap so a cycle cannot hang.
  function deref(node:any,depth=0):any {
    while (node && typeof node==='object' && typeof node.$ref==='string') {
      if (depth++>20 || !node.$ref.startsWith('#/')) throw Error('Only local $ref values are supported: '+node.$ref);
      node=node.$ref.slice(2).split('/').reduce((n:any,k:string)=>n?.[k.replace(/~1/g,'/').replace(/~0/g,'~')],doc);
    }
    return node;
  }
  const named=(examples:any)=>{const e=deref(examples?.[name]);return e&&typeof e==='object'?e:undefined;};
  const matches:{id:string;path:string;method:string;op:Obj;params:Obj[]}[]=[];
  for (const [path,rawItem] of Object.entries<Obj>(doc.paths)) {
    const item=deref(rawItem)??{};
    for (const method of methods) {
      const op=item[method];
      if (!op) continue;
      const params=[...(item.parameters??[]),...(op.parameters??[])].map(p=>deref(p)).filter(Boolean);
      const body=Object.values<Obj>(deref(op.requestBody)?.content??{}).some(c=>named(c.examples));
      if (body || params.some(p=>named(p.examples)))
        matches.push({id:op.operationId??method.toUpperCase()+' '+path,path,method,op,params});
    }
  }
  if (!matches.length) throw Error('No operation has an example named '+name);
  if (matches.length>1) throw Error('Example '+name+' matches more than one operation: '+matches.map(m=>m.id).join(', ')+'. Rename the examples so one is unique.');
  const {id,path,method,op,params}=matches[0];
  const server=String(doc.servers?.[0]?.url??'');
  const vars=doc.servers?.[0]?.variables??{};
  const base=server.replace(/\{(\w+)\}/g,(_:string,v:string)=>String(vars[v]?.default??''));
  if (!/^https?:\/\//.test(base)) throw Error('The first servers entry must be an absolute http(s) URL');
  const pick=(p:Obj)=>named(p.examples)?.value??p.example;
  let route=path;
  const query=new URLSearchParams(), headers:Record<string,string>={};
  for (const p of params) {
    const v=pick(p);
    if (v===undefined) continue;
    if (p.in==='path') route=route.replaceAll('{'+p.name+'}',encodeURIComponent(String(v)));
    else if (p.in==='query') query.append(p.name,String(v));
    else if (p.in==='header' && !dropped.test(p.name)) headers[p.name.toLowerCase()]=String(v);
  }
  if (/\{\w+\}/.test(route)) throw Error('Operation '+id+' has a path parameter with no example value');
  const url=base.replace(/\/$/,'')+route+(query.size?'?'+query:'');
  const fields:Record<string,unknown>={url:literal(url),method:method.toUpperCase()};
  for (const [type,content] of Object.entries<Obj>(deref(op.requestBody)?.content??{})) {
    const example=named(content.examples);
    if (!example) continue;
    headers['content-type']=type;
    const v=example.value;
    if (/json/.test(type)) fields.json=JSON.parse(literal(JSON.stringify(v)));
    else fields.body=literal(typeof v==='string'?v:JSON.stringify(v));
    break;
  }
  if (Object.keys(headers).length) fields.headers=headers;
  const summary=String(op.summary??op.operationId??method.toUpperCase()+' '+path).slice(0,400);
  return {steps:[{request:fields,intent:{summary}}]};
}
