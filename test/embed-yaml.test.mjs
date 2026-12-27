// tier: integration
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {checkPage} from '../scripts/embed-yaml.mjs';

const files={'examples/a/shop.yaml':'version: 1\n# keep me\nscenarios: {}\n'};
const read=path=>files[path]??null;
const run=(text,page='docs/page.md')=>checkPage(page,text,read);
const shown='<!-- file: examples/a/shop.yaml -->\n```yaml\nversion: 1\n# keep me\nscenarios: {}\n```\n';
const command='```bash\nminiperf run examples/a/shop.yaml\n```\n';

test('a shown file passes, also when the command is relative to its folder',()=>{
  assert.deepEqual(run(shown+command).errors,[]);
  assert.deepEqual(run(shown+'```sh\ncd examples/a\nnpx @maxoperf/miniperf run \\\n  ./shop.yaml\n```\n').errors,[]);
});

test('a changed file fails and --write fills the block',()=>{
  const stale=shown.replace('# keep me\n','')+command;
  assert.match(run(stale).errors.join(),/^docs\/page\.md:1: .*differs from examples\/a\/shop\.yaml.*--write/);
  assert.equal(run(stale).text,shown+command);
});

test('a removed or late block fails and names the line and the comment to add',()=>{
  assert.match(run(command).errors.join(),/^docs\/page\.md:2: .*<!-- file: examples\/a\/shop\.yaml -->/);
  assert.match(checkPage('docs/page.md','```bash\nminiperf run shop.yaml\n```\n',read,Object.keys(files)).errors.join(),/<!-- file: examples\/a\/shop\.yaml -->/);
  assert.equal(run(command+shown).errors.length,1);
  assert.match(run('<!-- file: examples/a/shop.yaml -->\ntext\n').errors.join(),/:1: .*yaml block/);
  assert.match(run('<!-- file: examples/a/gone.yaml -->\n```yaml\na: 1\n```\n').errors.join(),/not a tracked file/);
});

test("the reader's own file needs the comment and is not compared",()=>{
  assert.equal(run('```bash\nminiperf run my.yaml\n```\n').errors.length,1);
  assert.deepEqual(run('<!-- file: my.yaml -->\n```yaml\na: 1\n```\n```bash\nminiperf run my.yaml\n```\n').errors,[]);
});

test('lock files, created files, workflows and placeholders are exempt',()=>{
  assert.deepEqual(run('```bash\nminiperf init\nminiperf run miniperf.yaml\nminiperf record http://x --output new.yaml\n'+
    'miniperf run new.yaml --lock new.lock.yaml\nminiperf compile URL --executor k6 --output out\nminiperf run out/x.yaml reviewed.yaml\nminiperf ci init .github/workflows/load.yml\nminiperf run [project.yaml] FILE.yaml\n```\n').errors,[]);
});

test('an HTML page is checked and filled',()=>{
  const page='<!-- file: examples/a/shop.yaml -->\n<pre><code class="language-yaml">old</code></pre>\n<pre><code>miniperf run shop.yaml</code></pre>\n';
  const result=run(page,'site/index.html');
  assert.equal(result.errors.length,1);
  assert.deepEqual(run(result.text,'site/index.html').errors,[]);
});

test('long forms fail on an ordinary page and pass on an allowed one',()=>{
  const long=[
    '```bash\nminiperf run URL --provider codex\n```\n',
    '```yaml\nreporting:\n- module: passfail\n  criteria:\n  - subject: fail\n    condition: ">"\n```\n',
    '```yaml\nsteps:\n- ai: {instruction: Buy a book}\n```\n',
    '```yaml\nsteps:\n- request:\n    url: /books\n```\n',
    '```yaml\nsteps:\n- ai: Buy a book\n```\n',
    '```yaml\n- if: {ai: "Is it paid?"}\n  then: []\n```\n',
    '```yaml\n- waitFor:\n    ai: Is it paid?\n    maxAttempts: 2\n    timeout: 5s\n```\n',
    '```yaml\n- decide: {ai: "Which state?", choices: [paid, open]}\n  save: state\n```\n',
  ];
  for(const text of long){
    assert.equal(run(text).errors.length,1,text);
    assert.deepEqual(run(text,'docs/journey-syntax.md').errors,[]);
  }
  assert.deepEqual(run('| Adapter | `--provider` |\nminiperf judge calibrate c.json --provider NAME\nminiperf assistant author --provider claude\n'+
    '```yaml\ncriteria:\n- {subject: fail, condition: ">", threshold: 0, tier: request}\n- {subject: p95, label: a, optional: true}\n```\n').errors,[]);
  assert.deepEqual(run('```yaml\nsteps:\n- ai: {instruction: Buy, directives: [Guest]}\n- request: {url: /a, status: 200}\ncriteria: [fail>0]\n'+
    'monitor:\n  criteria:\n  - {source: q, metric: lag, above: 1}\n```\n```bash\nminiperf ai probe --provider codex --check compile\nminiperf run URL --runtime-provider codex\n```\n').errors,[]);
});

test('an ai mapping that says more than its sentence or question passes',()=>{
  assert.deepEqual(run('```yaml\nai: {mode: auto}\nsteps:\n- {id: buy, ai: Buy a book}\n- if: {ai: "Is it paid?", mode: runtime}\n  then: []\n'+
    '- decide: {ai: Classify the order, choices: [paid, open]}\n  save: state\n```\n').errors,[]);
});

test('the repository passes',()=>{
  execFileSync(process.execPath,[fileURLToPath(new URL('../scripts/embed-yaml.mjs',import.meta.url))],{stdio:'pipe'});
});
