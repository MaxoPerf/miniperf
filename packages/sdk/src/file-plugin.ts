import {readFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import type {PluginContributions,PluginManifest} from './index.js';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

// The manifest fields a project file may set. The host owns the others.
const projectFields=['id','configSchema','sampleKinds'];

/** Whether `module` is a one-file project plugin and not the entry of a package. Only a package states its versions. */
export function isProjectFile(module:Record<string,unknown>):boolean {
  const manifest=record(module.default)?module.default.manifest:undefined;
  if(record(manifest)&&(manifest.sdkVersion!==undefined||manifest.packageVersion!==undefined))return false;
  return [module,module.default].some(item=>record(item)&&record(item.contributions));
}

/** The `.mts` or `.mjs` name to use for `file`, when the nearest package.json makes Node.js read it as CommonJS. */
export function esModuleName(file:string):string|undefined {
  const extension=/\.(ts|js)$/.exec(file)?.[1];
  if(!extension)return;
  for(let folder=dirname(resolve(file));;folder=dirname(folder)){
    try {
      const {type}=JSON.parse(readFileSync(join(folder,'package.json'),'utf8')) as {type?:unknown};
      return type==='commonjs'?file.slice(0,-extension.length)+'m'+extension:undefined;
    } catch(error) {
      // A broken package.json is Node.js's to report.
      if((error as NodeJS.ErrnoException).code!=='ENOENT'||folder===dirname(folder))return;
    }
  }
}

/** What to add to the error of a plugin file that did not load, when CommonJS is the reason. */
export function esModuleHint(file:string,error:unknown,name=file):string {
  if(!/outside a module|Unexpected token 'export'/.test(String((error as Error)?.message)))return '';
  return esModuleName(file)?' The nearest package.json says "type": "commonjs". Rename the file to '+name.replace(/\.(ts|js)$/,'.m$1')+'.':'';
}

/** Import a plugin file. Node.js warns when package.json has no "type", but the file loads and its author has nothing to do. */
export async function importPluginFile(url:string):Promise<Record<string,unknown>> {
  const warn=process.emitWarning;
  process.emitWarning=((...args:unknown[])=>{
    if((args[1] as {code?:string}|undefined)?.code!=='MODULE_TYPELESS_PACKAGE_JSON')Reflect.apply(warn,process,args);
  }) as typeof warn;
  try { return await import(url) as Record<string,unknown>; }
  finally { process.emitWarning=warn; }
}

/**
 * The plugin a one-file project module stands for. `module` is the imported file.
 * Throws the rename message or `Expected an exported contributions object`.
 */
export function filePlugin(module:Record<string,unknown>,file:string,sdkVersion:string):{manifest:PluginManifest;contributions:PluginContributions} {
  const source=[module,module.default].find((item):item is Record<string,unknown>=>record(item)&&record(item.contributions));
  if(!source)throw Error('Expected an exported contributions object');
  const own=record(source.manifest)?source.manifest:{};
  const extra=Object.keys(own).filter(key=>!projectFields.includes(key));
  if(extra.length)throw Error(`The manifest of ${file} sets ${extra.join(', ')}. A project file sets only ${projectFields.join(', ')}. A package also states sdkVersion and packageVersion, and is named by its package name.`);
  const id=own.id??basename(file).replace(/\.[^.]*$/,'');
  if(own.id===undefined&&!/^[a-z0-9][a-z0-9._-]*$/.test(id as string))
    throw Error(`Rename ${file}. Plugin names use lowercase letters, digits, dots, dashes and underscores.`);
  return {manifest:{id:id as string,packageVersion:'0.0.0',sdkVersion,
    configSchema:(own.configSchema??{}) as Record<string,unknown>,hooks:[],sampleKinds:(own.sampleKinds??[]) as string[],controls:[],
    capabilities:['lifecycle','samples','reporter:lifecycle']},contributions:source.contributions as PluginContributions};
}
