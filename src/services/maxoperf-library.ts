/** Read an immutable workspace code library version from MaxoPerf. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {LibraryFile} from '../journey/libraries.js';
import {HostedClient} from './provider.js';

const catalog=z.object({libraries:z.array(z.object({libraryId:z.string().regex(/^lib-[a-f0-9]{10}$/),name:z.string(),latestVersion:z.number().int().positive()}))});
const content=z.object({version:z.number().int().positive(),
  files:z.array(z.object({path:z.string(),sha256:z.string(),contentBase64:z.base64()})).max(1024)});

export function maxoperfClient(env=process.env){
  if(!env.MAXOPERF_API_KEY||!env.MAXOPERF_ACCOUNT_ID)throw Error('Set MAXOPERF_API_KEY and MAXOPERF_ACCOUNT_ID');
  return new HostedClient({apiOrigin:env.MAXOPERF_API_URL||'https://app.maxoperf.com',apiKey:env.MAXOPERF_API_KEY,accountId:env.MAXOPERF_ACCOUNT_ID});
}

export async function workspaceLibrary(ref:string,env=process.env){
  const match=/^([a-zA-Z0-9_][\w.-]{0,127})(?:@([1-9]\d{0,8}))?$/.exec(ref);
  if(!match)throw Error('--library needs NAME or NAME@VERSION');
  const [,name,pinned]=match;
  const client=maxoperfClient(env);
  const get=(path:string)=>client.request(path,{signal:AbortSignal.timeout(30000)});
  const query=new URLSearchParams({name,...env.MAXOPERF_WORKSPACE_ID&&{workspaceId:env.MAXOPERF_WORKSPACE_ID}});
  const invalid=()=>Error('MaxoPerf returned an invalid library');
  const list=catalog.safeParse(await get('/v1/libraries?'+query));
  if(!list.success)throw invalid();
  const found=list.data.libraries.filter(library=>library.name===name);
  if(found.length!==1)throw Error(found.length?'Ambiguous library name. Set MAXOPERF_WORKSPACE_ID.':'No workspace library with that name');
  const version=pinned?Number(pinned):found[0].latestVersion;
  const data=content.safeParse(await get('/v1/libraries/'+found[0].libraryId+'/versions/'+version+'/files'));
  if(!data.success||data.data.version!==version)throw invalid();
  const files:LibraryFile[]=data.data.files.map(file=>{
    const bytes=Buffer.from(file.contentBase64,'base64');
    if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw invalid();
    return {path:file.path,bytes};
  });
  return {name,version,files};
}
