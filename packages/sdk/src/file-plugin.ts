import {basename} from 'node:path';
import type {PluginContributions,PluginManifest} from './index.js';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Whether `module` is a one-file project plugin and not the entry of a package. Only a package states its versions. */
export function isProjectFile(module:Record<string,unknown>):boolean {
  const manifest=record(module.default)?module.default.manifest:undefined;
  if(record(manifest)&&(manifest.sdkVersion!==undefined||manifest.packageVersion!==undefined))return false;
  return [module,module.default].some(item=>record(item)&&record(item.contributions));
}

/**
 * The plugin a one-file project module stands for. `module` is the imported file.
 * Throws the rename message or `Expected an exported contributions object`.
 */
export function filePlugin(module:Record<string,unknown>,file:string,sdkVersion:string):{manifest:PluginManifest;contributions:PluginContributions} {
  const source=[module,module.default].find((item):item is Record<string,unknown>=>record(item)&&record(item.contributions));
  if(!source)throw Error('Expected an exported contributions object');
  // A project file may set only these three manifest fields. The host owns the others.
  const own=record(source.manifest)?source.manifest:{};
  const id=own.id??basename(file).replace(/\.[^.]*$/,'');
  if(own.id===undefined&&!/^[a-z0-9][a-z0-9._-]*$/.test(id as string))
    throw Error(`Rename ${file}. Plugin names use lowercase letters, digits, dots, dashes and underscores.`);
  return {manifest:{id:id as string,packageVersion:'0.0.0',sdkVersion,
    configSchema:(own.configSchema??{}) as Record<string,unknown>,hooks:[],sampleKinds:(own.sampleKinds??[]) as string[],controls:[],
    capabilities:['lifecycle','samples','reporter:lifecycle']},contributions:source.contributions as PluginContributions};
}
