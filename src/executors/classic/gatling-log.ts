import { GatlingTransactions, type GatlingGroups } from './gatling-groups.js';
import { endianness } from 'node:os';

// LogFileDataWriter copies the compact String value array verbatim. Unlike
// the big-endian integers, coder 1 has the JVM host's native byte order.
const utf16 = new TextDecoder(endianness() === 'LE' ? 'utf-16le' : 'utf-16be', { fatal: true, ignoreBOM: true });

/** Gatling 3.13 and 3.14 binary log reader; format follows Gatling's public LogFileReader. */
export interface GatlingRequest {label:string;groups:string[];timestampMs:number;elapsedMs:number;passed:boolean;message:string;groupSummary?:true;users?:number}
export function parseGatlingBinary(data:Buffer,mode:GatlingGroups='requests'):GatlingRequest[] {
  return gatlingBinaryReader(mode)(data);
}

/** Each call takes the whole log so far and returns only the new requests.
 *  With `partial`, a record still being written is left for the next call. */
export function gatlingBinaryReader(mode:GatlingGroups='requests') {
  const transactions = mode === 'transactions' ? new GatlingTransactions() : undefined;
  let data:Buffer=Buffer.alloc(0);
  let offset=0, start:number|undefined, users=0;const strings=new Map<number,string>();let requests:GatlingRequest[]=[];
  // String indexes defined by a record that turns out to be incomplete.
  let defined:number[]=[];
  const bytes=(length:number) => {if(!Number.isSafeInteger(length)||length<0||offset+length>data.length)throw new Truncated('Truncated Gatling log');const value=data.subarray(offset,offset+length);offset+=length;return value;};
  const byte=()=>bytes(1).readUInt8();const int=()=>bytes(4).readInt32BE();
  const count=()=>{const n=int();if(n<0||n>100000)throw new Error('Invalid Gatling collection length');return n;};
  const string=()=>{const n=int();if(n<0||n>1024*1024)throw new Error('Invalid Gatling string length');if(!n)return '';const b=bytes(n),encoding=byte();if(encoding===0)return b.toString('latin1');if(encoding===1){if(n%2)throw new Error('Invalid Gatling UTF-16');return utf16.decode(b);}throw new Error('Invalid Gatling string encoding');};
  const cached=()=>{const id=int();if(id<0){const value=strings.get(-id);if(value===undefined)throw new Error('Invalid Gatling string reference');return value;}if(!id||strings.has(id))throw Error('Invalid Gatling string index');const value=string();strings.set(id,value);defined.push(id);return value;};
  const flag=()=>{const n=byte();if(n>1)throw new Error('Invalid Gatling status');return n===1;};
  const timestamp=()=>{if(start===undefined)throw new Error('Gatling record precedes run');const value=start+int();if(!Number.isSafeInteger(value)||value<0)throw Error('Invalid Gatling timestamp');return value;};
  const groups=()=>Array.from({length:count()},cached);
  function record(){
    const kind=byte();
    if(kind===0){
      if(start!==undefined)throw new Error('Duplicate Gatling run');const version=string();if(!/^3\.(?:13|14)\.\d+$/.test(version))throw new Error('Unsupported Gatling binary version');string();const stamp=Number(bytes(8).readBigInt64BE());if(!Number.isSafeInteger(stamp)||stamp<0)throw new Error('Invalid Gatling start time');start=stamp;string();for(let n=count();n>0;n--)string();for(let n=count();n>0;n--){const size=int();if(size<0||size>1024*1024)throw new Error('Invalid Gatling assertion length');bytes(size);}
    } else if(kind===1){
      const hierarchy=groups(),label=cached()||'[empty]',begin=timestamp(),end=timestamp(),passed=flag(),message=cached();if(end<begin)throw new Error('Invalid Gatling request');const row={label,groups:hierarchy,timestampMs:end,elapsedMs:end-begin,passed,message};
      if(!transactions || transactions.request(row)) requests.push({...row,users});
    } else if(kind===2){int();const up=flag();timestamp();users+=up?1:-1;}
    else if(kind===3){
      const path=groups(),begin=timestamp(),end=timestamp(),elapsed=int(),passed=flag();
      const summary=transactions?.summary(path,begin,end,elapsed,passed);
      if(summary) requests.push({...summary,users});
    }
    else if(kind===4){cached();timestamp();}
    else throw new Error('Unknown Gatling record type');
  }
  return (log:Buffer,partial=false):GatlingRequest[]=>{
    if(log.length>64*1024*1024)throw new Error('Gatling log exceeds 64 MiB limit');
    data=log;requests=[];
    while(offset<data.length){
      const at=offset,began=start;defined=[];
      try{record();}
      catch(error){
        if(!partial||!(error instanceof Truncated))throw error;
        offset=at;start=began;for(const id of defined)strings.delete(id);
        break;
      }
    }
    if(!partial){
      if(start===undefined)throw new Error('Missing Gatling run');
      for(const row of transactions?.finish()??[])requests.push({...row,users});
    }
    return requests;
  };
}

class Truncated extends Error {}

// Assertion metadata can precede RUN, including when a reader tails a file.
// Its binary assertion payload never selects the request layout.
export class GatlingTextLog {
  private legacy = false;
  private started = false;
  countOmittedConnect = false;

  private readonly transactions?: GatlingTransactions;

  constructor(private readonly requiredVersion?: string, mode: GatlingGroups = 'requests') {
    if (mode === 'transactions') this.transactions = new GatlingTransactions();
  }

  private users = 0;

  /** The request row, if the line is one, with the number of users running at that moment. */
  read(line: string): GatlingRequest | undefined {
    const row = this.parse(line);
    return row && { ...row, users: this.users };
  }

  private parse(line: string): GatlingRequest | undefined {
    const fields = line.split('\t');
    const kind = fields[0];
    if (kind === 'ASSERTION') {
      const encoded = fields[1];
      if (this.started || fields.length !== 2 || !encoded || encoded.length > 2 * 1024 * 1024 ||
          Buffer.from(encoded, 'base64').toString('base64') !== encoded)
        throw Error('Invalid Gatling assertion header');
      return;
    }
    if (kind === 'RUN') {
      if (this.started) throw Error('Duplicate Gatling run');
      const version = fields.at(-1)?.trim() ?? '';
      if (this.requiredVersion && version !== this.requiredVersion)
        throw Error('Expected Gatling ' + this.requiredVersion + ' text log');
      const match = /^([23])\.(0|[1-9]\d?)(?:\.\d+)?$/.exec(version);
      if (!match) throw Error('Unknown Gatling log version');
      const minor = Number(match[2]);
      this.legacy = match[1] === '2' || minor < 4;
      // Preserve 3.10 observations even though the reference reader has no
      // matching layout and so cannot establish a connection-time default.
      this.countOmittedConnect = match[1] === '3' && minor >= 1 && minor !== 10;
      this.started = true;
      return;
    }
    if (!this.started) throw Error('Missing Gatling run');
    if (kind === 'GROUP') return this.transactions?.text(fields, this.legacy);
    if (kind === 'USER') {
      const event = fields[this.legacy ? 3 : 2]?.trim();
      this.users += event === 'START' ? 1 : event === 'END' ? -1 : 0;
      return;
    }
    if (kind === 'ERROR') return;
    if (kind !== 'REQUEST' || (this.legacy && !/^\d+$/.test(fields[1])))
      throw Error('Invalid Gatling request record');
    const [group, label, from, to, status, note = ''] = fields.slice(this.legacy ? 2 : 1), message = note.trim();
    const start = Number(from), end = Number(to);
    if (!/^\d+$/.test(from) || !/^\d+$/.test(to) ||
        !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        end < start || (status !== 'OK' && status !== 'KO'))
      throw Error('Invalid Gatling request record');
    const groups = group ? group.split(',', 100001) : [];
    if (groups.length > 100000) throw Error('Invalid Gatling group count');
    const row = { label: label || '[empty]', groups, timestampMs: end, elapsedMs: end - start,
      passed: status === 'OK', message };
    return this.transactions ? this.transactions.request(row) : row;
  }

  finish(): GatlingRequest[] {
    if (!this.started) throw Error('Missing Gatling run');
    return (this.transactions?.finish() ?? []).map(row => ({ ...row, users: this.users }));
  }
}
