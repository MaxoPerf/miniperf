// JSON.parse retains only the last occurrence of a member. Scan the key
// tokens first, decoding each quoted key so e.g. "id" and "\u0069d" match.
// Leave syntax validation to JSON.parse and never include input in errors.
export function parseStrictJson(raw:string, maxEntries=32768):unknown {
  const stack:Array<Set<string>|null>=[];
  // A complete set of 16 visits to 256 requests has 16,384 keys.
  let keys=0,containers=0;
  try {
    for(let i=0;i<raw.length;i++){
      const token=raw[i];
      if(token==='{'||token==='['){
        if(stack.length>=32||++containers>maxEntries)throw Error();
        stack.push(token==='{'?new Set():null);
      }else if(token==='}'||token===']')stack.pop();
      else if(token==='"'){
        const start=i;
        while(++i<raw.length && raw[i]!=='"')if(raw[i]==='\\')i++;
        const end=i+1;
        while(i+1<raw.length && /[ \t\r\n]/.test(raw[i+1]))i++;
        if(raw[i+1]!==':')continue;
        const object=stack.at(-1);
        if(!object||++keys>maxEntries)throw Error();
        const key:string=JSON.parse(raw.slice(start,end));
        if(object.has(key))throw Error();
        object.add(key);
      }
    }
    return JSON.parse(raw);
  } catch {throw Error('Invalid JSON or duplicate key');}
}
