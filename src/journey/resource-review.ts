import {createHash} from 'node:crypto';
import {serverSchema,toolSchema} from './declarations.js';
import {runtimeTools} from './runtime-tools.js';
import type {z} from 'zod';
import type {Fields} from './project.js';

const record=(value:unknown):value is Fields=>!!value&&typeof value==='object'&&!Array.isArray(value);
type Read={name:string;tunnel:string;version:string;worker:number;evidence:number};

const maxReads=32;
function validReadName(name:unknown):name is string {
  return typeof name==='string'&&name.length<=128&&/^[-\w]+(?:\.[-\w]+)+$/.test(name)&&
    !name.split('.').some(key=>Object.hasOwn(Object.prototype,key)||key==='prototype');
}

// A namespace can qualify for review independently of how the frozen project uses it.
export function resourceDeclaration(namespace:string,tool:z.infer<typeof toolSchema>,server?:z.infer<typeof serverSchema>){
  if(namespace.includes('.')||!tool.mcp||!tool.functions||!server||!('tunnel' in server)||!server.expectedVersion)return;
  const methods=Object.entries(tool.functions);
  if(!methods.length||methods.length>maxReads||
    methods.some(([method,spec])=>!spec.resource||!validReadName(namespace+'.'+method)))return;
  return {path:server.path,tunnel:server.tunnel,version:server.expectedVersion};
}

// Observe the executor's own traversal after compilation. Only describe a
// complete, closed set of versioned tunnel resource reads. A review is never
// permission to execute a project or share lookup results with a provider.
export function resourceReview(){
  const uses=new Map<string,{worker:number;evidence:number}>();
  let eligible=true;
  function add(name:unknown,args:unknown,kind:'worker'|'evidence'){
    if(!validReadName(name)||
      (args!==undefined&&(!record(args)||Reflect.ownKeys(args).length))){
      eligible=false;
      return;
    }
    const counts=uses.get(name)??{worker:0,evidence:0};
    counts[kind]++;
    uses.set(name,counts);
  }
  function visit(step:Fields){
    if(!eligible)return;
    if(step.call!==undefined)add(step.call,step.with,'worker');
    if(record(step.ai)){
      const {required,optional}=runtimeTools(step.ai.tools);
      if(optional.length)eligible=false;
      for(const lookup of required)add(lookup.call,lookup.with,'evidence');
    }
    if(uses.size>maxReads)eligible=false;
  }
  function inspect(project:Fields,permissions:string[]){
    if(!eligible||!uses.size||permissions.length!==1||permissions[0]!=='tools'||
      !record(project.tools)||!record(project.mcp)||!record(project.mcp.servers))return;
    const servers=project.mcp.servers;
    const used=new Set<string>();
    const reads:Read[]=[];
    const digest=createHash('sha256');
    for(const namespace of Object.keys(project.tools).sort()){
      const parsed=toolSchema.safeParse(project.tools[namespace]);
      if(!parsed.success||!parsed.data.mcp||!parsed.data.functions)return;
      const {mcp,functions,timeoutMs}=parsed.data;
      if(!Object.hasOwn(servers,mcp))return;
      const server=serverSchema.safeParse(servers[mcp]);
      const declaration=resourceDeclaration(namespace,parsed.data,server.data);
      if(!declaration)return;
      const {path,tunnel,version}=declaration;
      used.add(mcp);
      for(const method of Object.keys(functions).sort()){
        const name=namespace+'.'+method;
        const counts=uses.get(name);
        const {resource,ai}=functions[method];
        if(!counts||(counts.evidence&&ai!==true))return;
        const read={name,tunnel,version,...counts};
        reads.push(read);
        digest.update(JSON.stringify([read,mcp,path,resource,ai===true,timeoutMs??60000]));
      }
    }
    if(reads.length!==uses.size||used.size!==Object.keys(servers).length)return;
    return {reads,sha256:digest.digest('hex')};
  }
  return {visit,inspect};
}
