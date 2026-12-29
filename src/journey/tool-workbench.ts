// Author and exercise one project tool without running a journey.
import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {parseDocument} from 'yaml';
import {parseArgs} from '../cli-options.js';
import {isObject} from '../plan.js';
import {collectCredentials,createTools,toolSchema} from './tools.js';
import {toolFile} from './tool-external.js';
import {toolCatalog} from './tool-catalog.js';
import {cliTunnels} from './tunnels.js';
import {normalizeProjectKeys} from './yaml-keys.js';
import {miniperf} from '../command.js';

export const workbenchUsage='miniperf project tools try NAMESPACE.METHOD [project.yaml] --trust-tools [--args JSON] [--tunnel NAME=ENV] [--json]\n'+
  'miniperf project tools add NAMESPACE [project.yaml] (--module FILE | --package NAME | --python FILE | --command CMD [--arg=VALUE] | --http URL) --function NAME[:PARAMETER,...] [--write] [--json]';
const flag={type:'boolean'} as const,str={type:'string'} as const,many={type:'string',multiple:true} as const;
const word=/^[\w-]+$/;
const reserved=['constructor','prototype','__proto__'];
function usage():never{throw Error(workbenchUsage);}

async function tryTool(argv:string[]){
  const {values:v,positionals}=parseArgs({args:argv,allowPositionals:true,
    options:{args:str,tunnel:str,json:flag,'trust-tools':flag}});
  const [name,path='miniperf.yaml',...extra]=positionals;
  if(!name||extra.length||!/^[\w-]+(\.[\w-]+)+$/.test(name))usage();
  if(!v['trust-tools'])throw Error('Trying a tool runs it, including any effect it has. Review it, then add --trust-tools.');
  let input:unknown;
  try{input=JSON.parse(v.args??'{}');}catch{throw Error('--args must be a JSON object');}
  if(!isObject(input))throw Error('--args must be a JSON object');
  const file=resolve(path),text=readFileSync(file,'utf8');
  // Validates every declaration offline before anything can load or connect.
  const namespace=name.split('.')[0];
  const declared=toolCatalog(text).tools.find(tool=>tool.namespace===namespace);
  if(!declared)throw Error('Unknown tool namespace '+namespace);
  if(declared.page)throw Error(namespace+' needs a live page. Exercise it with '+miniperf+' run --break.');
  const project=normalizeProjectKeys(parseDocument(text).toJS({maxAliasCount:50})) as Record<string,any>;
  const config=project.tools[namespace],tool=toolSchema.parse(typeof config==='string'?{module:config}:config);
  const server=tool.mcp?project.mcp?.servers?.[tool.mcp]:undefined;
  const secrets=new Set<string>();
  collectCredentials(secrets,tool.headers,server?.headers,server?.env);
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  const tools=createTools(project,dirname(file),controller.signal,cliTunnels(v.tunnel?[v.tunnel]:[]) as Record<string,string>);
  try{
    const output=await tools.call(name,input,{});
    let text=JSON.stringify(output??null);
    if(Buffer.byteLength(text)>256*1024)throw Error('Tool result exceeds 256 KiB');
    for(const secret of secrets)if(secret)text=text.replaceAll(JSON.stringify(secret).slice(1,-1),'***');
    const result=JSON.parse(text);
    console.log(v.json?JSON.stringify((await import('../schemas/index.js')).published('tool-try',{schemaVersion:'1.0.0',tool:name,result})):JSON.stringify(result,null,2));
    return 0;
  }finally{
    try{await tools.close();}
    finally{process.off('SIGINT',cancel);process.off('SIGTERM',cancel);}
  }
}

async function addTool(argv:string[]){
  const {values:v,positionals}=parseArgs({args:argv,allowPositionals:true,options:{module:str,package:str,python:str,
    command:str,arg:many,http:str,function:many,write:flag,json:flag}});
  const [namespace,path='miniperf.yaml',...extra]=positionals;
  if(!namespace||extra.length||!word.test(namespace)||reserved.includes(namespace))usage();
  if(!v.function?.length)throw Error('Name each method to expose with --function. MCP servers use '+miniperf+' project import-mcp.');
  const functions:Record<string,{parameters?:string[]}>={};
  for(const item of v.function){
    const [name,list,...more]=item.split(':');
    const parameters=list===undefined?undefined:list===''?[]:list.split(',');
    if(more.length||!word.test(name)||reserved.includes(name)||Object.hasOwn(functions,name)||
       parameters?.some(value=>!word.test(value)))throw Error('Use distinct --function NAME[:PARAMETER,...]');
    functions[name]=parameters?{parameters}:{};
  }
  if(v.http!==undefined){
    const url=URL.canParse(v.http)?new URL(v.http):undefined;
    if(!url||url.username||url.password||url.search)throw Error('Use an HTTP URL without credentials or a query');
  }
  const declaration=Object.fromEntries(Object.entries({module:v.module,package:v.package,python:v.python,
    command:v.command,args:v.arg,http:v.http,functions}).filter(([,value])=>value!==undefined));
  const parsed=toolSchema.safeParse(declaration);
  if(!parsed.success)throw Error('Choose one of --module, --package, --python, --command or --http. --arg applies to --command.');
  const file=resolve(path),text=readFileSync(file,'utf8');
  for(const source of [v.module,v.python])if(source!==undefined)toolFile(dirname(file),source);
  const doc=parseDocument(text);
  if(doc.errors.length)throw Error('Fix the project YAML first. See '+miniperf+' check.');
  if(doc.hasIn(['tools',namespace]))throw Error('Tool '+namespace+' already exists');
  doc.setIn(['tools',namespace],doc.createNode(declaration));
  const project=doc.toString({lineWidth:0});
  toolCatalog(project);
  if(v.write){
    if(readFileSync(file,'utf8')!==text)throw Error('Project changed while adding the tool');
    const temporary=file+'.'+process.pid+'.tmp';
    writeFileSync(temporary,project,{flag:'wx'});
    renameSync(temporary,file);
  }
  console.log(v.json?JSON.stringify((await import('../schemas/index.js')).published('tool-add',{schemaVersion:'1.0.0',written:!!v.write,namespace,declaration,project})):
    (v.write?'Added '+namespace+' to '+path:'Preview. Add --write to save')+'\n'+project);
  return 0;
}

export async function workbenchCommand(action:'try'|'add',argv:string[]){
  return action==='try'?tryTool(argv):addTool(argv);
}
