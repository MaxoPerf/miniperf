import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {constants} from 'node:fs';
import {parseCsvRows} from '../../csv.js';
import {privateField} from '../../journey/api-native-payload.js';

function invalid():never {
  throw Error('Invalid Locust CSV. Use one adjacent .csv with unique public column names, equal row widths and whole query values such as ?q=${csv.title}.');
}

export function locustSource(source:unknown):string {
  if(!Array.isArray(source)||source.length!==1||typeof source[0]!=='string'||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\.csv$/.test(source[0]))invalid();
  return source[0];
}

// Only replace a complete query value. Return a literal for the existing
// portable URL policy to check without using any customer data.
export function locustTarget(url:string,columns:Set<string>) {
  const pos=url.indexOf('?');
  if(pos<0){if(url.includes('${'))invalid();return url;}
  const prefix=url.slice(0,pos+1);
  if(prefix.includes('${')||url.includes('#'))invalid();
  const parts=url.slice(pos+1).split('&').map(part=>{
    const eq=part.indexOf('=');
    const name=eq<0?part:part.slice(0,eq);
    let decoded:string;
    try{decoded=decodeURIComponent(name.replaceAll('+',' ')).trim();}catch{invalid();}
    if(privateField.test(decoded))invalid();
    if(!part.includes('${'))return part;
    const match=/^\$\{csv\.([a-zA-Z_]\w*)\}$/.exec(part.slice(eq+1));
    if(eq<1||name.includes('${')||!match)invalid();
    if(!decoded)invalid();
    columns.add(match[1]!);
    return name+'=value';
  });
  return prefix+parts.join('&');
}

export function locustRows(text:string,columns:Set<string>) {
  if(!columns.size||text.includes('\0'))invalid();
  const table=parseCsvRows(text.replace(/^\uFEFF/,''),true,'Locust CSV',{
    skipBlankLines:true,strict:true,maxCells:1_000_000,maxRows:100_001
  });
  const header=table.shift();
  if(!header||!table.length||new Set(header).size!==header.length||
     header.some(name=>!/^[_a-zA-Z]\w*$/.test(name)||privateField.test(name)||
       ['constructor','prototype','__proto__'].includes(name)))invalid();
  const indices=new Map(header.map((name,i)=>[name,i]));
  const used=Array.from(columns,name=>indices.get(name)??invalid());
  return table.map(row=>{
    if(row.length!==header.length)invalid();
    return used.map(i=>row[i]!);
  });
}

export async function locustCsv(scenario:Record<string,unknown>,urls:string[],project:string) {
  const source=scenario['data-sources'];
  if(source===undefined){
    if(urls.some(url=>url.includes('${csv.'))||scenario['data-offset']!==undefined)invalid();
    return;
  }
  const name=locustSource(source);
  const offset=scenario['data-offset']===undefined?0:scenario['data-offset'];
  if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0)invalid();
  const columns=new Set<string>();
  for(const url of urls)locustTarget(url,columns);
  const file=await open(resolve(project,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>16*1024*1024)invalid();
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.readFile());
    return {columns:[...columns],rows:locustRows(text,columns),offset};
  }finally{await file.close();}
}
