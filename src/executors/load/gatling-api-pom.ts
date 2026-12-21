import {lstat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {gatlingPom} from '../classic/gatling-generated.js';

export type GatlingVersion='3.13.4'|'3.13.5';
export const defaultGatlingVersion='3.13.5';

export function gatlingApiPom(version:GatlingVersion=defaultGatlingVersion){
  if(version===defaultGatlingVersion)return gatlingPom;
  if(version!=='3.13.4')throw Error('Unsupported Gatling bundle version');
  // Only versions already present in the official 3.13.4 offline bundle.
  return gatlingPom.replace('<version>'+defaultGatlingVersion+'</version>','<version>'+version+'</version>')
    .replace('maven-compiler-plugin</artifactId><version>3.14.0<','maven-compiler-plugin</artifactId><version>3.13.0<')
    .replace('gatling-maven-plugin</artifactId><version>4.16.1<','gatling-maven-plugin</artifactId><version>4.14.0<');
}

// A preinstalled bundle can supply the alternate dependency. Never run
// its POM or use project-provided XML, plugins or repositories in the build.
export async function gatlingApiVersion(project:string|undefined,signal:AbortSignal):Promise<GatlingVersion>{
  if(!project)return defaultGatlingVersion;
  const path=join(project,'pom.xml');
  const info=await lstat(path).catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=='ENOENT')throw error;
    return undefined;
  });
  if(!info)return defaultGatlingVersion;
  if(!info.isFile()||info.size>1024*1024)throw Error('Invalid Gatling bundle version metadata');
  const xml=(await readFile(path,{encoding:'utf8',signal})).replace(/<!--[\s\S]*?-->/g,'');
  const matches=[...xml.matchAll(/<gatling\.version>\s*([^<]*?)\s*<\/gatling\.version>/g)];
  if(!matches.length&&!xml.includes('<gatling.version'))return defaultGatlingVersion;
  const version=matches[0]?.[1];
  if(matches.length!==1||version!=='3.13.4'&&version!==defaultGatlingVersion)
    throw Error('Unsupported Gatling bundle version. Use 3.13.4 or 3.13.5.');
  return version;
}
