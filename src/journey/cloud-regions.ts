import {lstat,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {cloudRegions} from '../schemas/cloud-regions.js';
import {readJson} from './cloud-json.js';
import {parseStrictJson} from './strict-json.js';

export async function readCloudRegions(value:string) {
  try {
    let input:unknown;
    if(value.startsWith('@')){
      const path=value.slice(1);
      if(!path||await realpath(path)!==resolve(path))throw Error();
      const file=await lstat(path);
      if(!file.isFile())throw Error();
      input=await readJson(path,file);
    }else input=parseStrictJson(value);
    return cloudRegions.parse(input);
  } catch {
    throw Error('Supply --regions as inline JSON or @FILE (regular UTF-8 file up to 64 KiB, no symlinks). Use an array of 2–100 unique AWS regions with positive integer count and positive weight up to 1000000. Use at most 10000 workers in total.');
  }
}
