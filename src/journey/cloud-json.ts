import {constants,type Stats} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseStrictJson} from './strict-json.js';

export async function readJson(path:string,expected?:Stats):Promise<unknown> {
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=await fd.stat();
    if(expected&&(expected.dev!==info.dev||expected.ino!==info.ino))throw Error();
    if(!info.isFile()||info.size>65536)throw Error();
    const bytes=Buffer.alloc(info.size+1);
    const {bytesRead}=await fd.read(bytes,0,bytes.length,0);
    if(bytesRead!==info.size)throw Error();
    return parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead)));
  } finally {await fd.close();}
}
