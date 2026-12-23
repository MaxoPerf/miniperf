// A plugin that is one file next to the journey: no package, no manifest, no signature. The caller grants it.
import {relative,resolve} from 'node:path';
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {esModuleHint,filePlugin,importPluginFile,SDK_VERSION} from '@maxoperf/miniperf-sdk';
import {localFile} from './journey/dependencies.js';

/** Import `file`, which must be inside `root`. `name` is how the author wrote it. */
export async function loadPluginFile(root:string,file:string,name=file){
  let path:string;
  try {
    const base=realpathSync(root);
    let inside=relative(base,resolve(root,file));
    // An absolute path may go through a link to the journey folder.
    if(inside.startsWith('..'))inside=relative(base,realpathSync(resolve(root,file)));
    path=localFile(base,inside);
  } catch(error){
    throw Error((error as NodeJS.ErrnoException).code==='ENOENT'?'Plugin file '+name+' was not found.':
      'Plugin file '+name+' must be a file inside the journey folder, not a link.');
  }
  if(/\.[cm]?ts$/.test(path)&&!process.features.typescript)
    throw Error('TypeScript plugin files need Node.js 22.18 or later. Upgrade Node.js or point plugins at compiled JavaScript.');
  let module:Record<string,unknown>;
  try { module=await importPluginFile(pathToFileURL(path).href); }
  catch(error){ throw Error('Cannot load plugin file '+name+': '+(error as Error).message+esModuleHint(path,error,name)); }
  return filePlugin(module,name,SDK_VERSION);
}
