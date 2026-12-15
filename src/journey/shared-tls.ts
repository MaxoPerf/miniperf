import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {isIP,type Socket} from 'node:net';
import {isAbsolute} from 'node:path';
import {connect,createServer,type TLSSocket} from 'node:tls';
import {z} from 'zod';

const invalid=()=>Error('Invalid shared coordinator TLS configuration');
const dnsName=z.string().max(253).refine(name=>isIP(name)===0&&
  name.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)));
const pem=z.string().min(1).max(65536);
const credentials={ca:pem,cert:pem,key:pem};
const port=z.int().max(65535);
const destination=z.strictObject({
  ...credentials,host:z.union([dnsName,z.ipv4(),z.ipv6()]),port:port.positive(),serverName:dnsName,
});
const binding=z.strictObject({tls:destination,token:z.string().regex(/^[a-f0-9]{64}$/)});
export type SharedTlsBinding=z.infer<typeof binding>;
export type TlsListener={host:string;port:number;ca:string;cert:string;key:string;clientSha256:readonly string[]};

export function parseTlsBinding(value:unknown):SharedTlsBinding {
  const result=binding.safeParse(value);
  if(!result.success)throw invalid();
  return result.data;
}

// Only the supervisor supplies this file. Never consult YAML or read an
// unbounded path into memory, and never expose parser errors containing PEMs.
export function readTlsBinding(path:string):SharedTlsBinding {
  let fd:number|undefined;
  const bytes=Buffer.alloc(256*1024+1);
  try{
    if(!isAbsolute(path)||!process.getuid||!constants.O_NOFOLLOW)throw invalid();
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o600||
      stat.nlink!==1||!stat.size||stat.size>=bytes.length)throw invalid();
    let used=0;
    while(used<bytes.length){
      const size=readSync(fd,bytes,used,bytes.length-used,null);
      if(!size)break;
      used+=size;
    }
    if(used!==stat.size)throw invalid();
    return parseTlsBinding(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used))));
  }catch{throw invalid();}
  finally{
    bytes.fill(0);
    if(fd!==undefined)closeSync(fd);
  }
}

export function tlsWorkerSocket(binding:SharedTlsBinding):TLSSocket {
  const {tls:{host,port,ca,key,cert,serverName}}=parseTlsBinding(binding);
  try{
    return connect({host,port,ca,key,cert,servername:serverName,rejectUnauthorized:true,
      minVersion:'TLSv1.3',allowPartialTrustChain:false});
  }catch{throw invalid();}
}

export function tlsListener(options:TlsListener,count:number,accept:(socket:Socket,index:number)=>void){
  const {ca,key,cert,host,clientSha256}=options;
  if(!port.nonnegative().safeParse(options.port).success||!isIP(host)||
    ![ca,key,cert].every(item=>pem.safeParse(item).success)||
    !Array.isArray(clientSha256)||clientSha256.length!==count||
    !clientSha256.every(hash=>typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash))||
    new Set(clientSha256).size!==count)throw invalid();
  const members=new Map(clientSha256.map((hash,index)=>[hash,index]));
  // Include handshakes in the shutdown set. A connection that never sent a
  // ClientHello must not keep the run or its key material alive.
  const raw=new Set<Socket>();
  let closed=false;
  try{
    const server=createServer({ca,key,cert,requestCert:true,rejectUnauthorized:true,
      minVersion:'TLSv1.3',handshakeTimeout:10000},socket=>{
      const der=socket.getPeerCertificate().raw;
      const index=der&&members.get(createHash('sha256').update(der).digest('hex'));
      if(closed||!socket.authorized||index===undefined){socket.destroy();return;}
      accept(socket,index);
    });
    server.maxConnections=count+16;
    server.on('connection',socket=>{
      if(closed){socket.destroy();return;}
      raw.add(socket);
      socket.once('close',()=>raw.delete(socket));
    });
    return {server,terminate(){
      closed=true;
      for(const socket of raw)socket.destroy();
    }};
  }catch{throw invalid();}
}
