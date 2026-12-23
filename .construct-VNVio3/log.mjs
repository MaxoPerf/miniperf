import {appendFileSync} from 'node:fs';
export function note(args,{hook}){appendFileSync(new URL('./events',import.meta.url),hook.event+' ');}