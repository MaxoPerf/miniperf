import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createConnection } from 'node:net';

export interface RampChange {concurrency:number; ramp_up_duration:number; ramp_up_steps:number}
const fields = ['concurrency','ramp_up_duration','ramp_up_steps'] as const;

// multiprocessing.Connection sends an authenticated frame containing a pickled
// dictionary. Read only the scalar wire shapes emitted for these three fields.
export function readRampChange(data: Buffer): RampChange | null {
  let index = 0;
  const invalid = (): never => {throw new Error('Invalid JMeter ramp-up command');};
  const byte = () => index < data.length ? data[index++] : invalid();
  const take = (n: number) => {
    if (index + n > data.length) return invalid();
    const part = data.subarray(index,index+n);
    index += n;
    return part;
  };
  if (byte() !== 0x80 || ![4,5].includes(byte())) return invalid();
  if (data[index] === 0x95) {
    index++;
    const length = take(8).readBigUInt64LE();
    if (length !== BigInt(data.length-index)) return invalid();
  }
  const done = () => {if (byte() !== 0x2e || index !== data.length) invalid();};
  const tag = byte();
  if (tag === 0x4e || tag === 0x89) {done(); return null;}
  if (tag !== 0x7d || byte() !== 0x94) return invalid();
  if (data[index] === 0x2e) {done(); return null;}
  if (byte() !== 0x28) return invalid();
  const values = new Map<string,number>();
  for (let i=0; i<fields.length; i++) {
    if (byte() !== 0x8c) return invalid();
    const key = take(byte()).toString('utf8');
    if (!fields.some(field=>field===key) || values.has(key) || byte()!==0x94) return invalid();
    const scalar = byte();
    let value: number;
    switch(scalar) {
      case 0x4e: value=0; break;
      case 0x4b: value=byte(); break;
      case 0x4d: value=take(2).readUInt16LE(); break;
      case 0x4a: value=take(4).readInt32LE(); break;
      case 0x47: value=take(8).readDoubleBE(); break;
      default: return invalid();
    }
    if (!Number.isFinite(value) || value<0 || (key !== 'ramp_up_duration' && !Number.isSafeInteger(value))) return invalid();
    values.set(key,value);
  }
  if (byte() !== 0x75) return invalid();
  done();
  const concurrency=values.get('concurrency')!, ramp_up_steps=values.get('ramp_up_steps')!;
  // A zero target replaces any pending ramp with an empty schedule. Only
  // an idle poll (None, false or an empty dictionary) keeps prior goals.
  return {concurrency,ramp_up_steps,ramp_up_duration:values.get('ramp_up_duration')!};
}

export async function pollRampPeer(host:string, port:number, key:string, signal:AbortSignal):Promise<RampChange|null> {
  const socket=createConnection({host,port,signal});
  socket.setTimeout(1500,()=>socket.destroy(new Error('JMeter ramp-up control peer timed out')));
  const send=(data:Buffer)=>{
    const prefix=Buffer.alloc(4);
    prefix.writeUInt32BE(data.length);
    socket.write(Buffer.concat([prefix,data]));
  };
  let input:Buffer=Buffer.alloc(0), stage=0;
  const challenge=Buffer.concat([Buffer.from('{sha256}'),randomBytes(40)]);
  const legacyChallenge=randomBytes(20);
  let legacy=false;
  try {
    for await (const chunk of socket) {
      input=Buffer.concat([input,chunk]);
      while(input.length>=4) {
        const size=input.readUInt32BE();
        if(size>8192) throw new Error('JMeter ramp-up control frame exceeds input limit');
        if(input.length<4+size) break;
        const frame=input.subarray(4,4+size);
        input=input.subarray(4+size);
        if(stage===0) {
          if(!frame.subarray(0,11).equals(Buffer.from('#CHALLENGE#'))) throw new Error('Invalid JMeter ramp-up control handshake');
          const offered=frame.subarray(11);
          legacy=offered.length===20;
          if(!legacy && (!offered.subarray(0,8).equals(Buffer.from('{sha256}')) || offered.length<28)) throw new Error('Unsupported JMeter ramp-up control digest');
          const mac=createHmac(legacy?'md5':'sha256',key).update(offered).digest();
          send(legacy?mac:Buffer.concat([Buffer.from('{sha256}'),mac]));
        } else if(stage===1) {
          if(!frame.equals(Buffer.from('#WELCOME#'))) throw new Error('JMeter ramp-up control authentication failed');
          send(Buffer.concat([Buffer.from('#CHALLENGE#'),legacy?legacyChallenge:challenge]));
        } else if(stage===2) {
          const mac=createHmac(legacy?'md5':'sha256',key).update(legacy?legacyChallenge:challenge).digest();
          const expected=legacy?mac:Buffer.concat([Buffer.from('{sha256}'),mac]);
          if(frame.length!==expected.length || !timingSafeEqual(expected,frame)) throw new Error('JMeter ramp-up control peer authentication failed');
          send(Buffer.from('#WELCOME#'));
        } else return readRampChange(frame);
        stage++;
      }
    }
    throw new Error('JMeter ramp-up control connection ended before a command');
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ECONNREFUSED' || signal.aborted) return null;
    throw error;
  } finally {socket.destroy();}
}
