import {spawn} from 'node:child_process';
import {fetch} from '../fetch.js';
import {realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {z} from 'zod';

const maxBytes=1024*1024;
type Fields=Record<string,unknown>;

// Only the adapter observing a response may resolve a dispatched call as refused.
// Application exceptions and cancellation reasons are not delivery evidence.
export type ToolDelivery={state:'pending'|'dispatched'|'refused'};
export function httpRefused(status:number|undefined) {
  return status===401||status===403;
}

type External =
  | {python:string;interpreter?:string}
  | {command:string;args?:string[]}
  | {http:string;headers?:Record<string,string>};

export function toolFile(root:string, ref:string) {
  const file=realpathSync(resolve(root,ref));
  const path=relative(root,file);
  if(isAbsolute(path)||path==='..'||path.startsWith('..'+sep)) throw Error('Tool module is outside workspace');
  return file;
}

// Pass data only over stdin. Keep Python imports and normal user prints off the wire.
const pythonBridge=`
import asyncio, contextlib, importlib.util, inspect, json, os, sys
req=json.loads(sys.stdin.buffer.read().decode("utf-8"))
file=sys.argv[1]
sys.path.insert(0,os.path.dirname(file))
spec=importlib.util.spec_from_file_location("miniperf_tool",file)
mod=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=mod
with contextlib.redirect_stdout(sys.stderr):
    spec.loader.exec_module(mod)
    fn=vars(mod)[req["method"]]
    if not inspect.isfunction(fn) or fn.__module__ != mod.__name__:
        raise TypeError("expected exported function")
    result=fn(**req["arguments"])
    if inspect.isawaitable(result):
        result=asyncio.run(result)
try:
    output=json.dumps({"schemaVersion":1,"result":result},allow_nan=False).encode("utf-8")
except Exception:
    # The function already returned. Let the host reject the missing result as invalid_output.
    output=b'{"schemaVersion":1}'
sys.stdout.buffer.write(output)
`;

class ToolError extends Error {
  constructor(message:string,readonly code:'tool_error'|'invalid_output'|'failed'='failed'){super(message);}
}

async function execute(tool:Exclude<External,{http:string}>,input:string,cwd:string,signal:AbortSignal,delivery:ToolDelivery) {
  const python='python' in tool;
  const command=python?tool.interpreter??(process.platform==='win32'?'python':'python3'):tool.command;
  const args=python?['-I','-B','-c',pythonBridge,toolFile(cwd,tool.python)]:tool.args??[];
  const env:NodeJS.ProcessEnv={};
  for(const key of ['PATH','HOME','USER','SystemRoot','USERPROFILE','LANG','TMPDIR','TMP','TEMP']) {
    if(process.env[key]) env[key]=process.env[key];
  }
  const group=process.platform!=='win32';
  const child=spawn(command,args,{cwd,env,detached:group,windowsHide:true,stdio:['pipe','pipe','ignore']});
  if(child.pid)delivery.state='dispatched';
  let failure:ToolError|undefined;
  let timer:NodeJS.Timeout|undefined;
  const kill=(sig:NodeJS.Signals)=>{
    if(!child.pid) return;
    try {
      if(group) process.kill(-child.pid,sig);
      else child.kill(sig);
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ESRCH') failure=new ToolError('failed to stop tool process');
    }
  };
  const cancel=()=>{
    if(timer) return;
    kill('SIGTERM');
    timer=setTimeout(()=>kill('SIGKILL'),300);
  };
  const chunks:Buffer[]=[];
  let size=0;
  const fail=(message:string)=>{
    failure??=new ToolError(message);
    cancel();
  };
  child.on('error',()=>fail('process failed to launch'));
  child.stdin.on('error',()=>fail('process did not accept input'));
  child.stdout.on('error',()=>fail('could not read output'));
  child.stdout.on('data',(chunk:Buffer)=>{
    size+=chunk.length;
    if(size>maxBytes) fail('output exceeds 1 MiB');
    else chunks.push(chunk);
  });
  const closed=new Promise<number|null>(resolve=>child.once('close',code=>resolve(code)));
  signal.addEventListener('abort',cancel,{once:true});
  try {
    child.stdin.end(input);
    const code=await closed;
    signal.throwIfAborted();
    if(failure) throw failure;
    if(code===null) throw new ToolError('terminated by signal');
    if(code!==0) {
      // A Python exit belongs to the bridge. It can fail while writing or flushing
      // the result after the function returned. Only a command owns its exit code.
      // Windows can report TerminateProcess as exit 1 without a signal.
      if(!python&&(process.platform!=='win32'||code!==1))delivery.state='refused';
      throw new ToolError('exited with code '+code,'tool_error');
    }
    return Buffer.concat(chunks);
  } finally {
    signal.removeEventListener('abort',cancel);
    if(timer) {
      clearTimeout(timer);
      if(group) kill('SIGKILL');
    }
  }
}

/** Replaces `${env.NAME}` in header values. An unset variable refuses the call unless `lenient`, which keeps the text. */
export function expandHeaders(headers:Record<string,string>|undefined,lenient=false) {
  if(!headers) return undefined;
  return Object.fromEntries(Object.entries(headers).map(([name,value])=>[name,
    typeof value==='string'?value.replace(/\$\{env\.(\w+)\}/g,(all,variable:string)=>{
      const found=process.env[variable];
      if(found) return found;
      if(lenient) return all;
      throw new ToolError('Tool header '+name+' refers to ${env.'+variable+'}, which is not set.');
    }):value]));
}

async function post(tool:Extract<External,{http:string}>,input:string,signal:AbortSignal,delivery:ToolDelivery) {
  const url=new URL(tool.http);
  if(url.username||url.password||url.hash) throw new ToolError('invalid endpoint');
  const headers=new Headers(expandHeaders(tool.headers));
  headers.set('content-type','application/json');
  headers.set('accept','application/json');
  delivery.state='dispatched';
  const response=await fetch(url,{method:'POST',headers,body:input,signal,redirect:'manual'});
  if(!response.ok) {
    if(httpRefused(response.status))delivery.state='refused';
    await response.body?.cancel();
    throw new ToolError('HTTP '+response.status,'tool_error');
  }
  if(!response.body) throw new ToolError('missing output');
  const chunks:Uint8Array[]=[];
  let size=0;
  for await (const chunk of response.body) {
    size+=chunk.byteLength;
    if(size>maxBytes) throw new ToolError('output exceeds 1 MiB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const request=z.strictObject({schemaVersion:z.literal(1),method:z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]*$/),arguments:z.record(z.string(),z.json())});
const reply=z.strictObject({schemaVersion:z.literal(1),result:z.json()});

/** One dispatch per call. No automatic replay, including after an ambiguous transport failure. */
export async function callExternal(tool:External,workspace:string,name:string,method:string,args:Fields,signal:AbortSignal,delivery:ToolDelivery) {
  try {
    const parsed=request.safeParse({schemaVersion:1,method,arguments:args});
    if(!parsed.success) throw new ToolError('invalid input');
    const input=JSON.stringify(parsed.data)+'\n';
    if(Buffer.byteLength(input)>maxBytes) throw new ToolError('input exceeds 1 MiB');
    signal.throwIfAborted();
    const output='http' in tool?await post(tool,input,signal,delivery)
      :await execute(tool,input,workspace,signal,delivery);
    signal.throwIfAborted();
    try {
      return reply.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(output))).result;
    } catch {throw new ToolError('invalid output, expected one schemaVersion 1 JSON result','invalid_output');}
  } catch(error) {
    signal.throwIfAborted();
    throw Object.assign(Error('Tool '+name+' '+(error instanceof ToolError?error.message:'failed to execute')),
      {tool:name,code:error instanceof ToolError?error.code:'failed'});
  }
}
