// Every saved-file reader either names its live-versus-import test or is listed as still lacking one (TASK-1956 AC7).
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const base=new URL('./',import.meta.url);
const {rows}=JSON.parse(await readFile(new URL('fixtures/import-matrix/matrix.json',base),'utf8'));
// Known gaps. This list may only shrink: a new reader must arrive with parity evidence.
const withoutParity=['ab-tsv', 'functional-ldjson', 'gatling-binary', 'gatling-text', 'jmeter-csv', 'jmeter-xml', 'junit-xml', 'k6-csv', 'miniperf-capture', 'miniperf-report', 'molotov-json', 'newman-json', 'nunit-xml', 'playwright-json', 'selenium-ldjson', 'trx', 'tsung-log', 'xunit-xml'];

test('new readers must register live-versus-import parity evidence',async()=>{
  assert.deepEqual(rows.filter(row=>!row.parity).map(row=>row.format).sort(),withoutParity);
  for(const {format,parity} of rows.filter(row=>row.parity)){
    const source=await readFile(new URL('../'+parity.file,base),'utf8');
    assert.ok(source.includes("test('"+parity.test+"'"),format+' names a parity test that does not exist: '+parity.test);
  }
});
