// tier: unit
import { endianness } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReplayReader, countsUnmeasuredReplayConnect } from '../dist/executors/replay.js';
import { parseGatling395 } from '../dist/executors/classic/gatling-legacy.js';
import { readNativeReport } from '../dist/executors/import-snapshot.js';

async function replay(text, explicit = false) {
  const events = [];
  const reader = createReplayReader({
    scenarioId: 'orders', 'data-file': 'simulation.log', ...(explicit && {'data-format':'gatling-text'}),
  }, true);
  await reader.completed(Buffer.from(text), {signal: new AbortController().signal, emit: event => events.push(event)});
  return events;
}

const preamble = 'ASSERTION\tAAMDAAMDAAAAAAAAwFhA\nASSERTION\tAAMCAwAAAAAAAADwPw==\n';
const request = 'REQUEST\tshop,cart\titem\t1000\t1014\tOK\n';
const header = version => 'RUN\torders.Check\tcheck\t900\t\t' + version + '\n';

test('assertion metadata before RUN does not select a layout or generate observations', async () => {
  for (const version of ['3.3.1','3.5.1','3.9.5','3.10.5','3.11.0','3.12.0']) {
    const row = version === '3.3.1' ? request.replace('REQUEST\t','REQUEST\t9\t') : request;
    const log = preamble + header(version) + row;
    for (const explicit of [true, false]) {
      const events = await replay(log, explicit);
      assert.equal(events.length, 1);
      const [event] = events;
      assert.deepEqual([event.label,event.groups,event.timestampMs,event.elapsedMs],
        ['item',['shop','cart'],1014,14]);
      assert.equal(countsUnmeasuredReplayConnect(event), version !== '3.10.5');
    }
    if (version === '3.9.5') {
      assert.deepEqual(parseGatling395(Buffer.from(log)), parseGatling395(Buffer.from(header(version) + row)));
    }
  }
});

test('recorded empty-label Gatling errors keep both status checks under [empty]', async () => {
  const log = header('3.5.1') +
    'REQUEST\t\t\t1549361915995\t1549361915999\tKO\tstatus.find.lessThanOrEqual(399), but actually 401 is not less than or equal to 399\n' +
    'REQUEST\t\t\t1549361915041\t1549361915050\tKO\tstatus.find.in(200,304,201,202,203,204,205,206,207,208,209), but actually found 400\n';
  const events = await replay(log);
  assert.deepEqual(events.map(e => [e.label,e.failureObserved,e.responseCode,e.elapsedMs]),
    [['[empty]',true,'401',4],['[empty]',true,'400',9]]);
});

test('malformed preambles, conflicting layouts and invalid timestamps fail without disclosing input', async () => {
  const run = header('3.9.5');
  for (const malformed of [
    preamble, preamble + request, 'ASSERTION\tsecret-invalid!\n' + run + request,
    run + preamble + request, run + run + request,
    header('3.9.5secret-invalid') + request, header('4.0.0') + request,
    header('3.3.1') + request.replace('REQUEST\t','REQUEST\tsecret-invalid\t'),
    run + request.replace('1000','1e3'), run + request.replace('1014','9007199254740992'),
  ]) {
    await assert.rejects(replay(malformed), e => /Gatling/.test(e.message) && !e.message.includes('secret-invalid'));
  }
});

// Recorded Gatling 3.14.3 simulation.log with two concurrent users, repeated
// cached labels and groups. Read raw bytes, without relabelling a 3.13 log.
const binary = Buffer.from('AAAAAAYzLjE0LjMAAAAAJmNvbS5leGFtcGxlLlRhdXJ1c1NpbXVsYXRpb25XaXRoR3JvdXBzAAAAAZkB+RBaAAAAAAAAAAEAAAAPVGF1cnVzIFNjZW5hcmlvAAAAAAACAAAAAAEAAAJbAgAAAAABAAACWwEAAAABAAAAAQAAAA1IdHRwQmluIEdyb3VwAAAAAAIAAAAJRmlyc3QgR0VUAAAAAmwAAASsAQAAAAMAAAAAAQAAAAH/////AAAABAAAAApTZWNvbmQgR0VUAAAABPMAAAVnAf////0BAAAAAf/////////+AAADpwAABYMB/////QEAAAAB//////////wAAAeaAAAIGgH////9AQAAAAH/////AAAABQAAAAtEZWxheWVkIEdFVAAAAAjmAAAOagH////9AwAAAAH/////AAACXQAADmsAAAfgAQEAAAAB//////////4AAA5sAAAO3AH////9AQAAAAH//////////AAAD2cAAA/qAf////0BAAAAAf/////////7AAAGSAAAEtEB/////QMAAAAB/////wAAAl0AABLSAAAPPQEBAAAAAf/////////+AAAS0gAAE0YB/////QEAAAAB//////////wAABNKAAAU7gH////9AQAAAAH/////////+wAAELIAABUNAf////0DAAAAAf////8AAA5rAAAVDgAABU4BAQAAAAH//////////gAAFeQAABZTAf////0BAAAAAf/////////8AAAXNgAAF6oB/////QEAAAAB//////////sAABTyAAAbQQH////9AwAAAAH/////AAAS0gAAG0MAAAhnAQEAAAAB//////////4AABtEAAAbtwH////9AQAAAAH//////////AAAG7cAABwvAf////0BAAAAAf/////////7AAAYgAAAH44B/////QMAAAAB/////wAAFQ4AAB+PAAAH8QEBAAAAAf/////////+AAAfkQAAIAQB/////QEAAAAB//////////wAACAFAAAgdgH////9AQAAAAH/////////+wAAHGsAACDLAf////0DAAAAAf////8AABtDAAAgzAAABUsBAQAAAAH//////////gAAIZYAACIIAf////0BAAAAAf/////////8AAAi6AAAI5EB/////QEAAAAB//////////sAACB4AAAk6QH////9AwAAAAH/////AAAfkAAAJOkAAAVVAQEAAAAB//////////4AACWEAAAl+wH////9AQAAAAH//////////AAAJtYAACdHAf////0=', 'base64');

test('binary 3.14 imports all requests once without double-counting GROUP summaries', () => {
  const events = [...readNativeReport('gatling-binary', binary, 'catalog')];
  assert.equal(events.length, 25);
  assert.ok(events.every(e => e.outcome === 'passed' && e.sampleKind === 'request'));
  assert.deepEqual(events[0].groups, ['HttpBin Group']);
  assert.deepEqual([events[0],events.at(-1)].map(e => [e.label,e.timestampMs,e.elapsedMs]),
    [['First GET',1756674725126,576],['Second GET',1756674733985,113]]);
});

test('broken binary references and invalid versions are rejected before the first event', () => {
  const invalid = Buffer.from(binary);
  invalid.writeInt32BE(-42,invalid.indexOf('First GET')-8);
  const version = Buffer.from(binary);
  version.write('3.13.x',version.indexOf('3.14.3'));
  for (const data of [invalid,version,binary.subarray(0,-1)]) {
    assert.throws(() => readNativeReport('gatling-binary',data,'catalog').next(), /Gatling/);
  }
});

// JDK 21 on x86-64, Gatling 3.13.5, one GET against a loopback handler.
test('binary compact strings retain non-Latin and surrogate pairs in the producer byte order', () => {
  const data = Buffer.from('AAAAAAYzLjEzLjUAAAAAB1VuaWNvZGUAAAABonSaIIYAAAAAAAAAAQAAAAR0ZXN0AAAAAAACAAAAAAEAAADUAQAAAAAAAAABAAAACuhsh2UgAD7Y6t0BAAAA+QAAAVgBAAAAAgAAAAACAAAAAAAAAAFo', 'base64');
  const label = Buffer.from('注文 🧪', 'utf16le');
  const start = data.indexOf(label);
  assert.notEqual(start, -1);
  if (endianness() === 'BE') data.subarray(start,start+label.length).swap16();
  const events = [...readNativeReport('gatling-binary', data, 'orders')];
  assert.deepEqual(events.map(e => [e.label,e.timestampMs,e.elapsedMs]), [['注文 🧪',1797252587998,95]]);
});

test('legacy optional extra info is never copied into replay failure details', async () => {
  const events = await replay(header('3.3.1') + 'REQUEST\t1\t\tlookup\t10\t20\tKO\tmissing\tprivate-extra-info\n');
  assert.equal(events[0].error.message, 'missing');
  assert.doesNotMatch(JSON.stringify(events), /private-extra-info/);
});

test('binary 3.14 counts the seven completed groups when a timed run ends mid-group', () => {
  const events=[...readNativeReport('gatling-binary',binary,'catalog',undefined,{gatlingGroups:'transactions'})];
  assert.ok(events.every(e=>e.sampleKind==='transaction' && e.label==='HttpBin Group' && e.outcome==='passed'));
  assert.deepEqual(events.map(e=>[e.timestampMs,e.elapsedMs]),[
    [1756674727621,2016],[1756674728748,3901],[1756674729320,1358],[1756674730909,2151],
    [1756674732009,2033],[1756674732326,1355],[1756674733379,1365],
  ]);
});
