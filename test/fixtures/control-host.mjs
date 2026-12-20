import { createServer } from 'node:http';
import { controlRequestFrame } from '../../dist/journey/api-native-control.js';
import { parseStrictJson } from '../../dist/journey/strict-json.js';

// Adapter test double only. Each server is a separate, loopback-bound session.
export async function startControlHost(values, {token, reply} = {}) {
  const replies = [...values];
  const requests = [];
  const visits = new Map();
  const observations = new Set();
  let ready = false;
  const server = createServer(async (req, res) => {
    let status = 400, result = {error:'invalid frame'};
    try {
      if (token && req.headers.authorization !== 'Bearer '+token) throw Error('authorization');
      if (req.method !== 'POST' || req.url !== (token ? '/v3/control' : '/')) throw Error('route');
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 3 * 1024 * 1024) throw Error('size');
        chunks.push(chunk);
      }
      const input = parseStrictJson(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
      const f = controlRequestFrame.parse(input);
      const ok = () => { status = 200; result = {schemaVersion:3,kind:'acknowledgement'}; requests.push(f); };
      const conflict = () => { status = 409; result = {error:'invalid state'}; };
      if (f.kind === 'handshake') {
        ready = true; ok();
      } else if (!ready) conflict();
      else if (f.kind === 'visit-start') {
        if (visits.has(f.visitId)) conflict(); else { visits.set(f.visitId,{last:null,attempt:0,ack:true,closed:false}); ok(); }
      } else {
        const visit = visits.get(f.visitId);
        if (!visit || visit.closed) conflict();
        else if (f.kind === 'observation') {
          if (!visit.ack || observations.has(f.observationId) || f.attempt !== visit.attempt + 1 || !replies.length) conflict();
          else { const value = replies.shift(); if (typeof value !== 'boolean' && !(typeof value === 'string' && value.length)) throw Error('reply'); observations.add(f.observationId); visit.last = f.observationId; visit.page = f.evidence.kind === 'capture' || typeof f.evidence.pngBase64 === 'string'; visit.attempt = f.attempt; visit.ack = false; ok(); result = {schemaVersion:3,kind:'decision',observationId:f.observationId,value}; }
        } else if (f.kind === 'acknowledgement') {
          if (visit.ack || f.observationId !== visit.last) conflict(); else { visit.ack = true; ok(); }
        } else {
          if (Object.hasOwn(f,'staleObservationId') && (!visit.page || f.outcome !== 'operational_failure' || f.staleObservationId !== visit.last)) conflict();
          else if ((!visit.ack && !['operational_failure','cancelled'].includes(f.outcome)) || f.observationId !== visit.last) conflict(); else { visit.closed = true; ok(); }
        }
      }
      if (reply && status === 200) result = reply(f, result);
    } catch { /* Invalid input is rejected without echoing evidence. */ }
    res.writeHead(status, {'content-type':'application/json'}).end(JSON.stringify(result));
  });
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  return {origin:`http://127.0.0.1:${server.address().port}`,requests,
    close:() => new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve()))};
}
