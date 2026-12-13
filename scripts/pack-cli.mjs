import {fileURLToPath} from 'node:url';
import {packCli} from './cli-archive.mjs';

const {archives}=await packCli(fileURLToPath(new URL('../release/',import.meta.url)),true);
for(const file of archives) console.log(file);
