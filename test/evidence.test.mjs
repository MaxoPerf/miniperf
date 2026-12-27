// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceStore, readEvidence, bodyAvailability, redactEvidenceText } from '../dist/evidence.js';
import { errorSignature, stableLabelCatalogId } from '../dist/error-identity.js';
import { redactErrorMessage } from '../dist/ldjson.js';
import { emitFailedExchange } from '../dist/executors/load/failed-exchange.js';

const sample = (n = 0) => ({ scenario_id:'scn-0000000001', scenario_ref:'cart', executor:'jmeter', label_id:'checkout', sample_label:'checkout', timestamp:1000+n, duration_ms:3, response_code:'200', response_message:'Bearer secret', error_key:'200 assertion', capture_source:'test', request:{method:'POST',url:'https://user:pass@example.test/?token=abc', headers:{Authorization:'secret'},body:'{"password":"secret"}'}, response:{status:200,headers:{'Content-Type':'text/plain'},body:'failure '+n} });
function temp(t) { const dir = mkdtempSync(join(tmpdir(),'body-evidence-')); t.after(()=>rmSync(dir,{recursive:true,force:true})); return join(dir,'evidence.json'); }

test('requires explicit capture and preserves failures independently with bounded first/last/recent', t => {
 const path = temp(t); const disabled=createEvidenceStore({path,runnerId:'r',enabled:false}); assert.equal(disabled.record(sample()),'disabled'); disabled.flush(); assert.equal(existsSync(path),false);
 const store=createEvidenceStore({path,runnerId:'r',enabled:true}); for(let i=0;i<8;i++) assert.equal(store.record(sample(i)),'accepted'); store.flush();
 const items=readEvidence(path); assert.equal(items.length,7); assert.deepEqual(items.map(i=>i.timestamp),[1000,1007,1003,1004,1005,1006,1007]);
 assert.equal(items[0].request.headers.Authorization,'[REDACTED]'); assert.doesNotMatch(readFileSync(path,'utf8'),/user:pass|token=abc|Bearer secret|"password":"secret"/); assert.equal(items[0].request.body_bytes,21); assert.equal(items[0].response.status,200);
});

test('preserves original byte lengths, UTF-8 limits, binary and distinct availability', t => {
 const path=temp(t), store=createEvidenceStore({path,runnerId:'r',enabled:true}); const one=sample(); one.request.body='a'.repeat(65534)+'😀'; one.response.body=Buffer.from([0xff,0,1]); store.record(one);
 const two=sample(1); two.label_id='empty'; two.request.body=Buffer.alloc(0); two.response.body=null; two.response.body_availability='unavailable'; store.record(two); store.flush(); const items=readEvidence(path);
 assert.equal(items[0].request.body_bytes,65538); assert.equal(items[0].request.body_truncated,true); assert.equal(Buffer.byteLength(items[0].request.body_text),65534); assert.equal(items[0].response.body_encoding,'base64'); assert.deepEqual(Buffer.from(items[0].response.body_text,'base64'),Buffer.from([0xff,0,1]));
 const empty=items.find(i=>i.label_id==='empty'); assert.equal(bodyAvailability(empty.request),'known_empty'); assert.equal(bodyAvailability(empty.response),'unavailable'); assert.equal(bodyAvailability({body_text:null,body_bytes:0}),'legacy_unknown');
});

test('rejects excess keys and invalid offline items without inventing evidence', t => {
 const path=temp(t), store=createEvidenceStore({path,runnerId:'r',enabled:true,maxKeys:1}); assert.equal(store.record(sample()),'accepted'); const other=sample(); other.label_id='other'; assert.equal(store.record(other),'dropped_key_cap'); assert.equal(store.stats.droppedKeys,1); store.flush();
 writeFileSync(path,JSON.stringify([{schema_version:2}])); assert.throws(()=>readEvidence(path),/Unsupported|Invalid/);
});

test('enforces byte cap without replacing a valid persisted snapshot and masks recognized PII', t => {
 const path=temp(t), store=createEvidenceStore({path,runnerId:'r',enabled:true,maxBytes:3000}); const first=sample(); first.response.body='contact person@example.test'; store.record(first); store.flush(); const before=readFileSync(path,'utf8'); assert.doesNotMatch(before,/person@example\.test/);
 const large=sample(1); large.response.body='x'.repeat(5000); assert.equal(store.record(large),'dropped_byte_cap'); assert.equal(store.stats.droppedBytes,1); store.flush(); assert.equal(readFileSync(path,'utf8'),before);
});

test('enforces 500 distinct groups without changing input and preserves legacy null-zero on replay', t => {
 const path=temp(t), store=createEvidenceStore({path,runnerId:'r',enabled:true});
 for(let i=0;i<501;i++){ const entry=sample(i); entry.label_id='label-'+i; assert.equal(store.record(entry),i<500?'accepted':'dropped_key_cap'); assert.equal(entry.response.body,'failure '+i); }
 assert.equal(store.stats.accepted,500); store.flush(); const items=readEvidence(path); assert.equal(items.length,1500);
 const legacy=items[0]; delete legacy.request.body_availability; legacy.request.body_text=null; legacy.request.body_bytes=0; writeFileSync(path,JSON.stringify([legacy])); assert.equal(bodyAvailability(readEvidence(path)[0].request),'legacy_unknown');
});

test('redacts labels and attribution text while retaining canonical group identity',t=>{
 const path=temp(t),store=createEvidenceStore({path,runnerId:'r',enabled:true});const value=sample();value.label_id='label-identity';value.sample_label='https://user:pass@example.test/?token=topsecret';value.scenario_ref='contact person@example.test';value.response_code='Bearer tokenvalue';value.capture_source='header token=topsecret';store.record(value);store.flush();const raw=readFileSync(path,'utf8'), items=readEvidence(path);for(const secret of ['topsecret','user:pass','person@example.test','tokenvalue'])assert.equal(raw.includes(secret),false);assert.equal(items[0].label_id,'label-identity');assert.equal(items.length,3);
});

test('redacts a sensitive text field crossing a native prefix boundary and keeps the original measured byte count', t => {
  const path = temp(t), store = createEvidenceStore({path, runnerId:'r', enabled:true});
  for (const [label,body] of [['json','{"password":"body-marker' + 'x'.repeat(310000) + '"}'],['xml','<token>body-marker' + 'x'.repeat(310000) + '</token>']]) {
    const row = sample(); row.label_id = label;
    const bytes = Buffer.from(body); row.response = {status:503, body:bytes.subarray(0,262144), original_bytes:bytes.length};
    store.record(row);
  }
  for(const item of store.items()){
    assert.equal(item.response.body_truncated,true);
    assert.ok(item.response.body_bytes > 310000);
    assert.doesNotMatch(item.response.body_text,/body-marker/);
    assert.match(item.response.body_text,/REDACTED/);
  }
});

test('grouping identities are derived from the stored text, so a receiver can recompute them', t => {
  const store = createEvidenceStore({path:temp(t), runnerId:'r', enabled:true});
  const record = (label, message) => {
    const row = sample();
    Object.assign(row, {label_id:stableLabelCatalogId(label), sample_label:label, response_code:'500',
      response_message:message, error_key:errorSignature('500', message)});
    assert.equal(store.record(row), 'accepted');
  };
  // Two values that redact to the same text are one group.
  for (const who of ['a@x.com', 'b@y.org']) record(`GET /u?token=abc ${who}`, `expected ${who} session=s3cr3t token=abc`);
  const items = store.items();
  assert.equal(new Set(items.map(item => item.role + item.role_index)).size, items.length);
  for (const item of items) {
    assert.doesNotMatch(JSON.stringify([item.sample_label, item.response_message, item.error_key]), /x\.com|y\.org|abc|s3cr3t/);
    assert.equal(item.label_id, stableLabelCatalogId(item.sample_label));
    assert.equal(item.error_key, errorSignature(item.response_code, item.response_message));
    assert.equal(redactEvidenceText(item.error_key), item.error_key);
    // Result rows apply the same message policy, so both sides group alike.
    assert.equal(item.error_key, errorSignature('500', redactErrorMessage(redactEvidenceText('expected a@x.com session=s3cr3t token=abc'))));
  }
});

test('interleaved failures of two scenarios keep their own first, last and recent samples', t => {
  const store = createEvidenceStore({path:temp(t), runnerId:'r', enabled:true});
  for (let n = 0; n < 16; n++) {
    const row = sample(n);
    row.scenario_id = 'scn-000000000' + (n % 2);
    row.scenario_ref = n % 2 ? 'pay' : 'cart';
    row.response_code = n % 2 ? '503' : '500';
    store.record(row);
  }
  for (const [ref, code, odd] of [['cart', '500', 0], ['pay', '503', 1]]) {
    const items = store.items().filter(item => item.scenario_ref === ref);
    assert.ok(items.every(item => item.response_code === code));
    const bodies = role => items.filter(item => item.role === role).map(item => item.response.body_text);
    assert.deepEqual(bodies('first'), ['failure ' + odd]);
    assert.deepEqual(bodies('last'), ['failure ' + (14 + odd)]);
    assert.deepEqual(bodies('last_n'), [6, 8, 10, 12, 14].map(n => 'failure ' + (n + odd)));
  }
});

test('an exchange without an HTTP response is unavailable, not empty, and a disabled store keeps nothing', async t => {
  const store = createEvidenceStore({path:temp(t), runnerId:'r', enabled:true});
  const context = {emit:async event => { store.record(event.evidence); }};
  await emitFailedExchange(context, {scenarioId:'scn-0000000001', executor:'k6'}, {timestamp:1, duration:null,
    label:'pay', code:'0', message:'connection refused', method:'GET', url:null, requestHeaders:{}, responseHeaders:{},
    requestBody:'', responseBody:null, source:'test', status:null});
  const [item] = store.items();
  assert.equal(item.response.status, null);
  assert.equal(bodyAvailability(item.request), 'known_empty');
  assert.equal(bodyAvailability(item.response), 'unavailable');
  assert.equal(createEvidenceStore({path:temp(t), runnerId:'r', enabled:false}).record(sample()), 'disabled');
});

for (const [cap, options, pattern] of [['key cap', {maxKeys:1}, /distinct errors/], ['byte cap', {maxBytes:3000}, /size limit/]]) {
  test(`a drop past the ${cap} is reported once, then totalled at finish`, async t => {
    const path = temp(t), messages = [], store = createEvidenceStore({path,runnerId:'r',enabled:true,onDrop:m=>messages.push(m),...options});
    assert.equal(store.record(sample()),'accepted');
    for (let i=1;i<4;i++) {
      const next = sample(i); next.label_id = 'other-'+i; next.response.body = 'x'.repeat(5000);
      assert.match(store.record(next),/^dropped_/);
    }
    assert.equal(messages.length,1);
    assert.match(messages[0],pattern);
    await store.finish();
    assert.equal(messages.length,2);
    assert.match(messages[1],cap === 'key cap' ? /3 past the distinct-error limit, 0 past the size limit/ : /0 past the distinct-error limit, 3 past the size limit/);
  });
}

test('a secret named in MINIPERF_REDACT_ENV is hidden for every producer, and the identities follow the hidden text', t => {
  process.env.MINIPERF_REDACT_ENV='EVIDENCE_HOOK'; process.env.EVIDENCE_HOOK='hook/7 x';
  t.after(()=>{delete process.env.MINIPERF_REDACT_ENV;delete process.env.EVIDENCE_HOOK;});
  const store=createEvidenceStore({path:temp(t),runnerId:'r',enabled:true}), raw='hook/7 x', sent='hook%2F7%20x';
  const input={...sample(),label_id:stableLabelCatalogId('call '+raw),sample_label:'call '+raw,step_label:'type '+raw,sample_kind:'step',
    response_message:'no '+raw,error_key:errorSignature('500','no '+raw),response_code:'500',
    request:{method:'POST',url:'http://x/'+sent+'/a',headers:{'x-hook':raw,['n-'+raw]:'1'},body:Buffer.concat([Buffer.from([0,1]),Buffer.from(raw)])},
    response:{status:500,headers:{},body:'{"echo":"hook\\/7 x"}'}};
  assert.equal(store.record(input),'accepted');
  const [item]=store.items();
  assert.doesNotMatch(JSON.stringify(item)+Buffer.from(item.request.body_text,'base64').toString(),/hook(?:\/|%2F|\\+\/)7/);
  assert.equal(item.label_id,stableLabelCatalogId('call ********'));
  assert.equal(item.error_key,errorSignature('500',item.response_message));
  assert.equal(item.request.body_bytes,10);
  assert.equal(item.request.url,'http://x/********/a');
});
