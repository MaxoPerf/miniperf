import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { durationMs } from '../../plan.js';
import type { JmeterTreeOptions } from '../jmeter-dsl.js';
import { bool, element, prop } from './jmeter-elements.js';

type Obj = Record<string,unknown>;
export const grpcDefaults = ['grpc-proto-folder','grpc-lib-folder','grpc-max-inbound-message-size',
  'grpc-max-inbound-metadata-size','tls-disable-verification','timeout'];

export function grpcCompilerBundled(platform:NodeJS.Platform=process.platform, arch:string=process.arch):boolean {
  return (arch==='x64' && ['linux','win32','darwin'].includes(platform)) || (platform==='darwin' && arch==='arm64');
}

function bodyPath(value:unknown, options:JmeterTreeOptions):string {
  if (typeof value !== 'string' || !value) throw new Error('JMeter gRPC body-file must be a path');
  if (isAbsolute(value)) return value;
  const path = resolve(options.projectDir ?? process.cwd(),value);
  if (existsSync(path)) return path;
  for (const root of options.fileSearchPaths ?? []) {
    const candidate = resolve(root,value);
    if (existsSync(candidate)) return candidate;
  }
  return path;
}

// The sampler resolves proto directories relative to the generated JMX. In the
// wrapper that JMX lives in the public artifact root; our JMX is in a per-run subdirectory.
function schemaPath(value:unknown, options:JmeterTreeOptions):string {
  if (typeof value !== 'string' || !value) throw new Error('JMeter gRPC requires grpc-proto-folder');
  if (isAbsolute(value) || value.includes('${')) return value;
  const base=value.endsWith('.bin') ? options.projectDir : options.artifactsDir;
  return base ? resolve(base,value) : value;
}

function libraryPaths(value:unknown, options:JmeterTreeOptions):string {
  if (value==null || value==='') return '';
  if (typeof value!=='string') throw new Error('grpc-lib-folder must be a comma-separated path string');
  return value.split(',').filter(path=>isAbsolute(path) || path.includes('${') ||
    !options.projectDir || existsSync(resolve(options.projectDir,path))).map(path=>
    isAbsolute(path) || path.includes('${') || !options.artifactsDir ? path : resolve(options.artifactsDir,path)).join(',');
}

function requestJson(value:unknown, key:string):string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && !Array.isArray(value)) return JSON.stringify(value);
  throw new Error(`JMeter gRPC ${key} must be a mapping or a string`);
}

export function grpcSampler(request:Obj, scenario:Obj, options:JmeterTreeOptions, children:string):string {
  const unknown=Object.keys(request).filter(key=>!['url','protocol','label','body','body-file','metadata',...grpcDefaults].includes(key));
  if (unknown.length) throw new Error(`Unsupported gRPC request fields: ${unknown.join(', ')}`);
  if (request.protocol !== undefined && request.protocol !== 'grpc') throw new Error('A gRPC scenario requires gRPC request leaves');
  const raw=request.url;
  if (typeof raw !== 'string') throw new Error('JMeter gRPC requires a request URL');
  // URL.port drops explicit default ports. The native sampler consumes exactly the authored port.
  const match=/^([\w+.-]+):\/\/(\[[^\]]+\]|[^\s/:?#]+)(?::(\d+))?\/([^?#]+)(?:[?#].*)?$/.exec(raw);
  if (!match) throw new Error('JMeter gRPC URL requires a host and a full service/method path');
  const [,scheme,host,port,method]=match;
  const setting=(key:string,fallback?:unknown)=>request[key] ?? scenario[key] ?? fallback;
  const timeout=setting('timeout','5s');
  const deadline=typeof timeout === 'string' && timeout.includes('${') ? timeout : Math.trunc(durationMs(timeout));
  const size=(key:string,fallback:number)=>{
    const value=setting(key,fallback);
    if (typeof value==='number' && Number.isSafeInteger(value) && value>=0 || typeof value==='string' && /^(?:\d+|\$\{[^}]+\})$/.test(value)) return String(value);
    throw new Error(`Invalid JMeter ${key}`);
  };
  const disableVerification=setting('tls-disable-verification',false);
  if (typeof disableVerification !== 'boolean') throw new Error('tls-disable-verification must be boolean');
  const root=schemaPath(setting('grpc-proto-folder'),options);
  if (options.requireGrpcDescriptor && !root.endsWith('.bin')) {
    throw new Error('Offline JMeter gRPC on this platform requires a compiled .bin descriptor in grpc-proto-folder');
  }
  const lib=setting('grpc-lib-folder');
  let body=requestJson(request.body,'body');
  if ((!body || (typeof request.body==='object' && !Object.keys(request.body ?? {}).length)) && request['body-file']) {
    body=readFileSync(bodyPath(request['body-file'],options),'utf8');
  }
  const key=(name:string)=>'GRPCSampler.'+name;
  const properties=prop(key('protoFolder'),root)
    + prop(key('libFolder'),libraryPaths(lib,options))
    + prop(key('metadata'),requestJson(request.metadata,'metadata')) + bool(key('tls'),scheme!.toLowerCase()==='https')
    + bool(key('tlsDisableVerification'),disableVerification) + prop(key('host'),host!.replace(/^\[|\]$/g,'').toLowerCase())
    + prop(key('port'),port ?? 'None') + prop(key('fullMethod'),method!) + prop(key('deadline'),deadline)
    + prop(key('channelAwaitTermination'),deadline) + prop(key('maxInboundMessageSize'),size('grpc-max-inbound-message-size',4194304))
    + prop(key('maxInboundMetadataSize'),size('grpc-max-inbound-metadata-size',8192)) + prop(key('requestJson'),body);
  const type='vn.zalopay.benchmark.GRPCSampler';
  return element(type,type+'Gui',String(request.label ?? raw),properties,children);
}
