#!/usr/bin/env node
// Prints one GitHub workflow command per annotation. Never drops entries.
import {readFileSync} from 'node:fs';

const esc=(s,prop)=>String(s).replace(/%/g,'%25').replace(/\r/g,'%0D').replace(/\n/g,'%0A')
  .replace(prop?/:/g:/(?!)/g,'%3A').replace(prop?/,/g:/(?!)/g,'%2C');
const items=JSON.parse(readFileSync(process.argv[2],'utf8'));
for(const a of items){
  const level=a.severity==='warning'?'warning':'error';
  const props=['file='+esc(a.file,true),...a.line?['line='+a.line]:[]].join(',');
  console.log(`::${level} ${props}::${esc(a.message)}`);
}
