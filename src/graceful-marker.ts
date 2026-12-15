import {AsyncLocalStorage} from 'node:async_hooks';
import {closeSync, existsSync, fstatSync, lstatSync, openSync, unlinkSync} from 'node:fs';
import {join, resolve} from 'node:path';

interface Marker {
  path:string;
  lease:string;
  identity?:{dev:number;ino:number};
}
interface Scope {dir:string; next:number; reservations:Marker[]; shutdown:boolean;termination?:AbortSignal}
const scopes=new AsyncLocalStorage<Scope>();

export async function withGracefulMarkers<T>(artifacts:string|undefined,run:()=>Promise<T>,termination?:AbortSignal):Promise<T> {
  if (!artifacts) return run();
  const scope:Scope={dir:resolve(artifacts),next:0,reservations:[],shutdown:false,termination};
  return scopes.run(scope,async()=>{
    try {return await run();}
    finally {
      try {endGracefulShutdown();}
      finally {for(const marker of scope.reservations) try {unlinkSync(marker.lease);} catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;}}
    }
  });
}

export function nativeTerminationSignal():AbortSignal|undefined {return scopes.getStore()?.termination;}

/** Reserve an absent name for each native launch, even when two CLIs share an artifact directory. */
export function nativeChildEnvironment(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const scope=scopes.getStore();
  if (!scope) return env;
  if (scope.shutdown) throw Error('Cannot launch a native workload during shutdown');
  for (;;) {
    const index=scope.next++;
    const name=index===0?'GRACEFUL':`GRACEFUL-${index}`;
    const path=join(scope.dir,name), lease=join(scope.dir,`.${name}.lock`);
    if (existsSync(path)) continue;
    try {closeSync(openSync(lease,'wx',0o600));}
    catch (error) {if ((error as NodeJS.ErrnoException).code==='EEXIST') continue;throw error;}
    scope.reservations.push({path,lease});
    return {...env,GRACEFUL:path};
  }
}

export function beginGracefulShutdown():void {
  const scope=scopes.getStore();
  if (!scope || scope.shutdown) return;
  scope.shutdown=true;
  const marker=scope.reservations.at(-1);
  if (!marker) return;
  let fd;
  try {fd=openSync(marker.path,'wx',0o600);}
  catch (error) {if ((error as NodeJS.ErrnoException).code==='EEXIST') return;throw error;}
  try {marker.identity=fstatSync(fd);}
  finally {closeSync(fd);}
}

export function endGracefulShutdown():void {
  const marker=scopes.getStore()?.reservations.at(-1);
  if (!marker?.identity) return;
  const stat=lstatSync(marker.path,{throwIfNoEntry:false});
  if (stat?.dev===marker.identity.dev && stat.ino===marker.identity.ino) unlinkSync(marker.path);
  marker.identity=undefined;
}
