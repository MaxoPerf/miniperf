// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { boundedEvidenceSide } from '../dist/evidence.js';

test('native failed HTTP capture masks escaped JSON keys and complete nested values before publication', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'evidence-redaction-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const request = '{"pass\\u0077ord":"private-value", "pass\\u0077ord":12345, "size":9007199254740993}';
  const response = '{"tokens": [{"item":"\\\"}]private-value"}], "API_KEY":{"a":"private-value"}, "title":"café"}';
  await writeFile(join(dir,'samples.jtl'), '<testResults version="1.2">' +
    '<httpSample t="12" ts="1764000000000" lb="checkout" rc="503" rm="Unavailable" s="false">' +
    '<method>POST</method><java.net.URL>http://localhost/owned</java.net.URL>' +
    '<queryString>' + request + '</queryString><responseData>' + response + '</responseData>' +
    '</httpSample></testResults>');
  for (const captureErrorBodies of [false,true]) {
    const out = join(dir,String(captureErrorBodies));
    await writeFile(join(dir,'run.json'), JSON.stringify({
      settings:{'artifacts-dir':out,captureErrorBodies},
      execution:[{executor:'external-results-loader',scenario:'checkout','data-file':'samples.jtl'}],
      scenarios:{checkout:{}},
    }));
    const {stdout,stderr} = await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],
      {cwd:dir,env:{...process.env,HOME:dir},timeout:15000});
    assert.doesNotMatch(stdout+stderr,/private-value/);
    const files = (await readdir(out)).filter(name=>/^maxoperf-error-bodies\..+\.json$/.test(name));
    assert.equal(files.length,captureErrorBodies ? 1 : 0);
    if (!captureErrorBodies) continue;
    const raw = await readFile(join(out,files[0]),'utf8');
    assert.doesNotMatch(raw,/private-value/);
    const items = JSON.parse(raw);
    assert.ok(items.length);
    for (const item of items) {
      assert.equal(item.request.body_bytes,Buffer.byteLength(request));
      assert.equal(item.request.body_text,'{"pass\\u0077ord":"[REDACTED]", "pass\\u0077ord":"[REDACTED]", "size":9007199254740993}');
      assert.equal(item.response.body_bytes,Buffer.byteLength(response));
      assert.equal(item.response.body_text,'{"tokens": "[REDACTED]", "API_KEY":"[REDACTED]", "title":"café"}');
    }
  }
});

test('native prefixes ending inside escaped or structured secrets cannot expose partial values', () => {
  for (const value of ['"private-value\\', '[{"x":"private-value"}', '{"x":"private-value"']) {
    const side = boundedEvidenceSide({body:'{"to\\u006ben":'+value,original_bytes:300000});
    assert.equal(side.body_bytes,300000);
    assert.equal(side.body_truncated,true);
    assert.equal(side.body_text,'{"to\\u006ben":"[REDACTED]"');
  }
});
