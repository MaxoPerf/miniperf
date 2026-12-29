import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'yaml';

const [root, previous] = process.argv.slice(2);
const exec = promisify(execFile);
const digest = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const tags = ['previous', 'current'];
const peers = {};
const receipt = { previous, node: process.version, packages: {}, matrix: [] };
for (const tag of tags) {
  const dir = join(root, tag);
  const pkg = join(dir, 'node_modules/@maxoperf/miniperf');
  const schemas = await import(
    pathToFileURL(join(pkg, 'dist/schemas/index.js'))
  );
  const fixtures = join(pkg, 'schemas/fixtures');
  const rows = [];
  for (const name of (await readdir(fixtures)).sort()) {
    if (name.endsWith('.json'))
      rows.push(...(await json(join(fixtures, name))));
  }
  const files = (await readdir(dir)).filter((n) => n.endsWith('.tgz')).sort();
  assert.equal(files.length, 2);
  const packs = {};
  for (const name of files) packs[name] = await digest(join(dir, name));
  receipt.packages[tag] = {
    packs,
    versions: schemas.catalog.length,
    fixtures: rows.length,
  };
  peers[tag] = { schemas, rows, cli: join(pkg, 'dist/cli.js') };
}
async function cli(tag, cwd, ...args) {
  const { stdout, stderr } = await exec(
    process.execPath,
    [peers[tag].cli, ...args, '--json'],
    {
      cwd,
      // Invoke Node by absolute path. A contributor's installed AI agents
      // must not change provider selection in this offline compatibility test.
      env: { PATH: '', HOME: cwd, TMPDIR: root, MINIPERF_TELEMETRY: '0' },
      timeout: 30000,
    },
  );
  assert.equal(stderr, '');
  return JSON.parse(stdout);
}
const hits = [];
const server = createServer((req, res) => {
  hits.push([req.method, req.url, req.headers['x-reader']]);
  res
    .writeHead(200, { 'Content-Type': 'application/json' })
    .end('{"quantity":3}');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const url = 'http://127.0.0.1:' + server.address().port + '/stock';
  for (const writer of tags) {
    const cwd = join(root, writer, 'project');
    await mkdir(cwd);
    const source =
      'scenarios:\n  stock:\n    steps:\n      - use: ./inventory.yaml\n';
    await writeFile(join(cwd, 'miniperf.yaml'), source);
    await writeFile(
      join(cwd, 'inventory.yaml'),
      'steps:\n  - request:\n      url: ' +
        url +
        '\n      headers: { X-Reader: book }\n      extract-jsonpath: { quantity: "$.quantity" }\n  - assert: { expression: "quantity > 0" }\n',
    );
    await cli(writer, cwd, 'compile');
    const { revision } = await cli(writer, cwd, 'project', 'pack');
    await cli(
      writer,
      cwd,
      'project',
      'pack',
      '--output',
      'bundle.json',
      '--revision',
      revision,
    );
    const archive = join(cwd, 'bundle.json');
    const lock = await digest(join(cwd, 'miniperf.lock.yaml'));
    const future = join(cwd, 'future.json');
    await writeFile(
      future,
      JSON.stringify({ ...(await json(archive)), version: 2 }),
    );
    for (const reader of tags) {
      const schemas = peers[reader].schemas;
      let shared = 0,
        unknown = 0;
      for (const row of peers[writer].rows) {
        const matches = (e) => e.id === row.id && e.version === row.version;
        const entry = schemas.catalog.find(matches);
        if (!entry) {
          // Only the pinned peer may lack an identity: it was added after that revision.
          // A changed digest for a shared identity still fails below.
          assert.equal(reader, 'previous', 'Contract removed: ' + row.id + '@' + row.version);
          assert.throws(
            () => schemas.validate(row.id, row.version, row.value),
            /Unknown schema/,
          );
          unknown++;
        } else {
          assert.equal(
            entry.digest,
            peers[writer].schemas.catalog.find(matches).digest,
          );
          assert.deepEqual(
            schemas.validate(row.id, row.version, row.value),
            [],
          );
          shared++;
        }
      }
      if (reader === 'current') {
        assert.deepEqual(
          schemas.validate('journey-bundle', '1.0.0', await json(archive)),
          [],
        );
        const compiled = parse(
          await readFile(join(cwd, 'miniperf.lock.yaml'), 'utf8'),
        );
        assert.deepEqual(
          schemas.validate('journey-lock', '1.0.0', compiled),
          [],
        );
      }
      const copy = join(cwd, reader);
      await assert.rejects(
        cli(reader, cwd, 'project', 'inspect', future),
        /Invalid project bundle/,
      );
      await assert.rejects(
        cli(
          reader,
          cwd,
          'project',
          'inspect',
          archive,
          '--frozen',
          '--revision',
          '0'.repeat(64),
        ),
        /revision mismatch/,
      );
      const review = await cli(
        reader,
        cwd,
        'project',
        'inspect',
        archive,
        '--frozen',
        '--revision',
        revision,
      );
      assert.equal(review.revision, revision);
      await cli(
        reader,
        cwd,
        'project',
        'unpack',
        archive,
        '--output',
        copy,
        '--revision',
        revision,
      );
      assert.equal(await digest(join(copy, 'miniperf.lock.yaml')), lock);
      assert.equal(await readFile(join(copy, 'miniperf.yaml'), 'utf8'), source);
      if (reader === 'current')
        assert.deepEqual(
          schemas.validate('journey-project', '1.0.0', parse(source)),
          [],
        );
      assert.deepEqual(hits, []);
      const run = await cli(reader, copy, 'run', '--frozen');
      assert.equal(run.completed, 1);
      assert.equal(run.failed, 0);
      assert.deepEqual(hits.splice(0), [['GET', '/stock', 'book']]);
      receipt.matrix.push({
        writer,
        reader,
        shared,
        unknown,
        revision,
        lock,
        archive: await digest(archive),
        completed: run.completed,
        requests: 1,
      });
    }
  }
  assert.equal(new Set(receipt.matrix.map((r) => r.revision)).size, 1);
  // A legacy reader must never treat an AI condition as an ordinary
  // comparison, or send even the initial request before rejecting the file.
  const controls = join(root, 'controls');
  await mkdir(controls);
  await writeFile(
    join(controls, 'miniperf.yaml'),
    JSON.stringify({
      version: 1,
      execution: [{ executor: 'http', scenario: 'stock' }],
      scenarios: {
        stock: {
          steps: [
            { request: { url } },
            { if: { ai: 'Is the book in stock?' }, then: [{ request: { url: url + '/buy' } }] },
          ],
        },
      },
    }),
  );
  await cli('current', controls, 'compile');
  const controlLock = join(controls, 'miniperf.lock.yaml');
  const lock = await digest(controlLock);
  await assert.rejects(
    cli('previous', controls, 'run', '--frozen'),
    { code: 1, stderr: /stock: frozen compilation lock is stale or missing/ },
  );
  await assert.rejects(
    cli('current', controls, 'run', '--frozen', '--strict-replay'),
    /Strict replay cannot evaluate/,
  );
  assert.equal(await digest(controlLock), lock);
  assert.deepEqual(hits, []);
  receipt.controls = { lock, previous: 'rejected', strictReplay: 'rejected', requests: 0 };
  // The runner must refuse a new action list before any earlier request
  // is dispatched. The former one-action mapping remains portable.
  const checks = join(root, 'checks');
  await mkdir(checks);
  const checkFile = join(checks, 'miniperf.yaml');
  const pins = [
    {
      assertText: {
        locators: [
          { by: 'id', value: 'stock' },
          { by: 'css', value: 'output' },
        ],
        expected: '3',
      },
    },
    {
      assertText: {
        locators: [
          { by: 'id', value: 'title' },
          { by: 'css', value: 'h1' },
        ],
        expected: 'Books',
      },
    },
  ];
  const document = (compiled) =>
    JSON.stringify({
      scenarios: {
        stock: {
          steps: [
            { request: { url } },
            {
              ai: {
                action: 'assert',
                mode: 'compiled',
                instruction: 'Check stock and title',
                compiled,
              },
            },
          ],
        },
      },
    });
  await writeFile(checkFile, document(pins[0]));
  await cli('previous', checks, 'compile');
  await cli('current', checks, 'compile', '--frozen');
  const legacyLock = await digest(join(checks, 'miniperf.lock.yaml'));
  await writeFile(checkFile, document(pins));
  await cli('current', checks, 'compile');
  const orderedLock = await digest(join(checks, 'miniperf.lock.yaml'));
  assert.notEqual(legacyLock, orderedLock);
  await assert.rejects(
    cli('previous', checks, 'run', '--frozen'),
    /ai\.compiled must be one supported browser action/,
  );
  assert.deepEqual(hits, []);
  assert.equal(await digest(join(checks, 'miniperf.lock.yaml')), orderedLock);
  receipt.ordered = {
    legacyLock,
    orderedLock,
    previous: 'rejected',
    requests: 0,
  };
  // Earlier compilers cannot represent a scheduled tool. Refuse before any module code runs.
  const tools = join(root, 'scheduled');
  await mkdir(tools);
  await writeFile(
    join(tools, 'stock.mjs'),
    `
    import {appendFileSync} from 'node:fs';
    export function lookup({sku}){
      appendFileSync(new URL('calls', import.meta.url), sku);
      return { quantity:3 };
    }`,
  );
  await writeFile(
    join(tools, 'miniperf.yaml'),
    JSON.stringify({
      tools: {
        stock: {
          module: 'stock.mjs',
          functions: { lookup: { ai: true, parameters: ['sku'] } },
        },
      },
      scenarios: {
        stock: {
          steps: [
            {
              ai: {
                instruction: 'Call stock.lookup with {"sku":"book"}',
                tools: ['stock.lookup'],
              },
              save: 'result',
            },
            { assert: { expression: 'result.quantity > 0' } },
          ],
        },
      },
    }),
  );
  await cli('current', tools, 'compile');
  await assert.rejects(
    cli('previous', tools, 'run', '--trust-tools', '--frozen'),
    /Invalid compilation lock/,
  );
  assert.ok(!(await readdir(tools)).includes('calls'));
  const scheduled = await cli(
    'current',
    tools,
    'run',
    '--trust-tools',
    '--frozen',
  );
  assert.equal(scheduled.completed, 1);
  assert.equal(await readFile(join(tools, 'calls'), 'utf8'), 'book');
  assert.deepEqual(
    peers.current.schemas.validate(
      'journey-lock',
      '1.0.0',
      parse(await readFile(join(tools, 'miniperf.lock.yaml'), 'utf8')),
    ),
    [],
  );
  receipt.scheduled = {
    lock: await digest(join(tools, 'miniperf.lock.yaml')),
    previous: 'rejected',
    previousCalls: 0,
    currentCalls: 1,
  };
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  server.close();
}
