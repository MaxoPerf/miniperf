import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {constants} from 'node:fs';
import {parseCsvRows} from '../../csv.js';
import {privateField} from '../../journey/api-native-payload.js';

export type Engine = 'Locust' | 'k6' | 'Gatling';

function invalid(engine:Engine):never {
  throw Error('Invalid '+engine+' CSV. Use one adjacent .csv with unique public column names, equal row widths and whole query values such as ?q=${csv.title}.');
}

export function querySource(source:unknown,engine:Engine='Locust'):string {
  if(!Array.isArray(source)||source.length!==1||typeof source[0]!=='string'||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\.csv$/.test(source[0]))invalid(engine);
  return source[0];
}

// Only replace a complete query value. Return a literal for the existing
// portable URL policy to check without using any customer data.
export function queryTarget(url:string,columns:Set<string>,engine:Engine='Locust') {
  const pos=url.indexOf('?');
  if(pos<0){if(url.includes('${'))invalid(engine);return url;}
  const prefix=url.slice(0,pos+1);
  if(prefix.includes('${')||url.includes('#'))invalid(engine);
  const parts=url.slice(pos+1).split('&').map(part=>{
    const eq=part.indexOf('=');
    const name=eq<0?part:part.slice(0,eq);
    let decoded:string;
    try{decoded=decodeURIComponent(name.replaceAll('+',' ')).trim();}catch{invalid(engine);}
    if(privateField.test(decoded))invalid(engine);
    if(!part.includes('${'))return part;
    const match=/^\$\{csv\.([a-zA-Z_]\w*)\}$/.exec(part.slice(eq+1));
    if(eq<1||name.includes('${')||!match)invalid(engine);
    if(!decoded)invalid(engine);
    columns.add(match[1]!);
    return name+'=value';
  });
  return prefix+parts.join('&');
}

export function queryRows(text:string,columns:Set<string>,engine:Engine='Locust') {
  if(!columns.size||text.includes('\0'))invalid(engine);
  const table=parseCsvRows(text.replace(/^\uFEFF/,''),true,engine+' CSV',{
    skipBlankLines:true,strict:true,maxCells:1_000_000,maxRows:100_001
  });
  const header=table.shift();
  if(!header||!table.length||new Set(header).size!==header.length||
     header.some(name=>!/^[_a-zA-Z]\w*$/.test(name)||privateField.test(name)||
       ['constructor','prototype','__proto__'].includes(name)))invalid(engine);
  const indices=new Map(header.map((name,i)=>[name,i]));
  const used=Array.from(columns,name=>indices.get(name)??invalid(engine));
  return table.map(row=>{
    if(row.length!==header.length)invalid(engine);
    return used.map(i=>row[i]!);
  });
}

export async function queryCsv(scenario:Record<string,unknown>,urls:string[],project:string,engine:Engine='Locust') {
  const source=scenario['data-sources'];
  if(source===undefined){
    if(urls.some(url=>url.includes('${csv.'))||scenario['data-offset']!==undefined)invalid(engine);
    return;
  }
  const name=querySource(source,engine);
  const offset=scenario['data-offset']===undefined?0:scenario['data-offset'];
  if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0)invalid(engine);
  const columns=new Set<string>();
  for(const url of urls)queryTarget(url,columns,engine);
  const file=await open(resolve(project,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>16*1024*1024)invalid(engine);
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.readFile());
    return {columns:[...columns],rows:queryRows(text,columns,engine),offset};
  }finally{await file.close();}
}
