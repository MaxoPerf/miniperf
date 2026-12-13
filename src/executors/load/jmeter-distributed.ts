import {isIPv4} from 'node:net';
import {createHash} from 'node:crypto';

/** A server is one registry endpoint. Never let a list item inject extra -R targets. */
export function jmeterServers(input:unknown):string[] {
  if (input===undefined) return [];
  if (!Array.isArray(input)) throw new Error('JMeter distributed must be a list of hosts or host:port entries');
  const seen=new Set<string>();
  return input.map((value,index)=>{
    const invalid=()=>new Error(`Invalid JMeter distributed[${index}]. Expected host or host:port`);
    if (typeof value!=='string') throw invalid();
    const [hostname,port,...extra]=value.split(':');
    if (extra.length || hostname.length>253 || !hostname.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) ||
        (/^[0-9.]+$/.test(hostname) && !isIPv4(hostname))) throw invalid();
    if (port!==undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port)>65535)) throw invalid();
    const id=hostname.toLowerCase()+':'+(port??'1099');
    if (seen.has(id)) throw new Error(`Duplicate JMeter distributed[${index}] endpoint`);
    seen.add(id);
    return value;
  });
}

/** JMeter reports a group count on each sampler, repeated across its threads. */
export function remoteGauge(partition:string,host?:string,thread?:string,count?:string) {
  const group=thread?.replace(/-\d+$/,'');
  if (!host?.trim() || !group?.trim() || !count?.trim()) throw Error('Missing distributed JMeter host, thread group or concurrency');
  const id=createHash('sha256').update(JSON.stringify([partition,host,group])).digest('hex');
  return {partitionId:id,allThreads:count};
}
