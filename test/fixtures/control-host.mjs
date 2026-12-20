import { createServer } from 'node:http';

// Adapter test double only. Each server is a separate, loopback-bound session.
export async function startControlHost(values, {token, reply} = {}) {
  const replies = [...values];
  const requests = [];
  const visits = new Map();
  const observations = new Set();
  let ready = false;
  const keys = {
    handshake: ['capability'],
    'visit-start': ['visitId','nodeId','path','user','iteration','loop'],
    observation: ['visitId','observationId','attempt','evidence'],
    acknowledgement: ['visitId','observationId'],
    terminal: ['visitId','observationId','outcome','bodyCount','skippedSlots'],
  };
  const nonempty = value => typeof value === 'string' && value.length > 0;
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  const server = createServer(async (req, res) => {
    let status = 400, result = {error:'invalid frame'};
    try {
      if (token && req.headers.authorization !== 'Bearer '+token) throw Error('authorization');
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > (token ? 2 * 1024 * 1024 : 65536)) throw Error('size'); }
      const f = JSON.parse(body);
      const fields = Object.hasOwn(keys, f?.kind) ? keys[f.kind] : undefined;
      const expected = fields && ['schemaVersion','kind',...fields];
      if (f?.kind === 'terminal' && Object.hasOwn(f,'staleObservationId')) expected.push('staleObservationId');
      const exact = expected && Object.keys(f).length === expected.length && expected.every(key => Object.hasOwn(f, key));
      if (req.method !== 'POST' || req.url !== (token ? '/v3/control' : '/') || !exact || f.schemaVersion !== 3) throw Error('shape');
      const ok = () => { status = 200; result = {schemaVersion:3,kind:'acknowledgement'}; requests.push(f); };
      const conflict = () => { status = 409; result = {error:'invalid state'}; };
      if (f.kind === 'handshake') {
        if (f.capability !== 'aiControlV1') throw Error('capability');
        ready = true; ok();
      } else if (!ready) conflict();
      else if (f.kind === 'visit-start') {
        if (![f.visitId,f.nodeId,f.path].every(nonempty) || !integer(f.user) || !integer(f.iteration) || !Array.isArray(f.loop) || !f.loop.every(integer)) throw Error('visit');
        if (visits.has(f.visitId)) conflict(); else { visits.set(f.visitId,{last:null,attempt:0,ack:true,closed:false}); ok(); }
      } else {
        const visit = visits.get(f.visitId);
        if (!visit || visit.closed) conflict();
        else if (f.kind === 'observation') {
          if (!nonempty(f.observationId) || !integer(f.attempt) || f.attempt === 0 || !f.evidence || typeof f.evidence !== 'object' || Array.isArray(f.evidence)) throw Error('observation');
          if (!visit.ack || observations.has(f.observationId) || f.attempt !== visit.attempt + 1 || !replies.length) conflict();
          else { const value = replies.shift(); if (typeof value !== 'boolean' && !nonempty(value)) throw Error('reply'); observations.add(f.observationId); visit.last = f.observationId; visit.page = f.evidence.kind === 'capture' || typeof f.evidence.pngBase64 === 'string'; visit.attempt = f.attempt; visit.ack = false; ok(); result = {schemaVersion:3,kind:'decision',observationId:f.observationId,value}; }
        } else if (f.kind === 'acknowledgement') {
          if (!nonempty(f.observationId)) throw Error('ack');
          if (visit.ack || f.observationId !== visit.last) conflict(); else { visit.ack = true; ok(); }
        } else {
          if (!(f.observationId === null || nonempty(f.observationId)) || !nonempty(f.outcome) || !integer(f.bodyCount) || !Array.isArray(f.skippedSlots) || !f.skippedSlots.every(nonempty)) throw Error('terminal');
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
