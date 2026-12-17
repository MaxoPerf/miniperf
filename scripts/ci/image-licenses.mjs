// Lists installed packages in an image that have neither their own license file nor a shipped text.
// qualify-standalone.py passes this file to `node -e` inside the image, so it only uses built-ins.
import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';

export function packagesWithoutLicense(roots,shipped) {
  const missing=new Set();
  const walk=(dir,inside)=>{
    for(const entry of readdirSync(dir,{withFileTypes:true})) {
      if(!entry.isDirectory()) continue;
      const path=join(dir,entry.name);
      if(entry.name.startsWith('@') && inside) {walk(path,true);continue;}
      const manifest=join(path,'package.json');
      if(inside && existsSync(manifest)) {
        const {name,version}=JSON.parse(readFileSync(manifest,'utf8'));
        const text=join(shipped,`${String(name).replaceAll('/','+')}@${version}.LICENSE`);
        if(!readdirSync(path).some(file=>/licen[cs]e|copying|notice|copyright/i.test(file))
          && !(existsSync(text) && statSync(text).size>0)) missing.add(`${name}@${version}`);
      }
      walk(path,entry.name==='node_modules');
    }
  };
  for(const root of roots) walk(root,true);
  return [...missing].sort();
}
