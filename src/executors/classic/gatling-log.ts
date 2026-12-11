/** Gatling 3.13 binary log reader; format follows Gatling's public LogFileReader. */
export interface GatlingRequest {label:string;groups:string[];timestampMs:number;elapsedMs:number;passed:boolean;message:string}
export function parseGatlingBinary(data:Buffer):GatlingRequest[] {
  if(data.length>64*1024*1024)throw new Error('Gatling log exceeds 64 MiB limit');
  let offset=0, start:number|undefined;const strings=new Map<number,string>();const requests:GatlingRequest[]=[];
  const bytes=(length:number) => {if(!Number.isSafeInteger(length)||length<0||offset+length>data.length)throw new Error('Truncated Gatling log');const value=data.subarray(offset,offset+length);offset+=length;return value;};
  const byte=()=>bytes(1).readUInt8();const int=()=>bytes(4).readInt32BE();
  const count=()=>{const n=int();if(n<0||n>100000)throw new Error('Invalid Gatling collection length');return n;};
  const string=()=>{const n=int();if(n<0||n>1024*1024)throw new Error('Invalid Gatling string length');if(!n)return '';const b=bytes(n),encoding=byte();if(encoding===0)return b.toString('latin1');if(encoding===1){if(n%2)throw new Error('Invalid Gatling UTF-16');return new TextDecoder('utf-16be',{fatal:true}).decode(b);}throw new Error('Invalid Gatling string encoding');};
  const cached=()=>{const id=int();if(id<0){const value=strings.get(-id);if(value===undefined)throw new Error('Invalid Gatling string reference');return value;}const value=string();strings.set(id,value);return value;};
  const flag=()=>{const n=byte();if(n>1)throw new Error('Invalid Gatling status');return n===1;};
  const timestamp=()=>{if(start===undefined)throw new Error('Gatling record precedes run');return start+int();};
  const groups=()=>Array.from({length:count()},cached);
  while(offset<data.length){
    const kind=byte();
    if(kind===0){
      if(start!==undefined)throw new Error('Duplicate Gatling run');const version=string();if(!/^3\.13\./.test(version))throw new Error('Unsupported Gatling binary version');string();const stamp=Number(bytes(8).readBigInt64BE());if(!Number.isSafeInteger(stamp)||stamp<0)throw new Error('Invalid Gatling start time');start=stamp;string();for(let n=count();n>0;n--)string();for(let n=count();n>0;n--){const size=int();if(size<0||size>1024*1024)throw new Error('Invalid Gatling assertion length');bytes(size);}
    } else if(kind===1){
      const hierarchy=groups(),label=cached(),begin=timestamp(),end=timestamp(),passed=flag(),message=cached();if(!label||begin<0||end<begin)throw new Error('Invalid Gatling request');requests.push({label,groups:hierarchy,timestampMs:end,elapsedMs:end-begin,passed,message});
    } else if(kind===2){int();flag();timestamp();}
    else if(kind===3){groups();timestamp();timestamp();int();flag();}
    else if(kind===4){cached();timestamp();}
    else throw new Error('Unknown Gatling record type');
  }
  if(start===undefined)throw new Error('Missing Gatling run');return requests;
}
