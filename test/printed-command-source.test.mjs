// tier: unit
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const src = join(root, 'src');
const cli = readFileSync(join(src, 'cli.ts'), 'utf8');
const names = [...JSON.parse(cli.match(/const commands = (\[.*?\]);/)[1].replaceAll("'", '"')), 'ai', 'URL', 'jmx2yaml', 'soapui2yaml'];
const command = new RegExp(String.raw`(?<![/\w-])miniperf (?:--|(?:${names.join('|')})\b)`);

// Texts that name the program or its syntax, not a next step to type.
const exceptions = [
  ['src/bench-cli.ts', 'miniperf bench requires', 'Names the command that cannot run here'],
  ['src/journey/exchange.ts', 'miniperf project schema', 'Syntax text, not a next step'],
  ['src/journey/exchange.ts', 'miniperf project unpack', 'Syntax text, and Usage: in the middle of a line'],
  ['src/journey/doctor.ts', 'miniperf ai discover [--json]', 'Syntax text, not a next step'],
  ['src/journey/doctor.ts', 'miniperf doctor [project.yaml]', 'Syntax text, not a next step'],
  ['src/journey/ci.ts', 'miniperf ci takes no project argument', 'Names the program in a sentence'],
  ['src/mcp.ts', 'Read one saved results file', 'Names the program in a sentence'],
  ['src/cli.ts', '`miniperf ${pkg.version}', 'The version line'],
  ['src/run-cli.ts', '`miniperf ${version}', 'The version line in the log'],
  ['src/editor/cli.ts', "'--- miniperf '", 'A heading with the name of the program'],
];

const files = dir => readdirSync(dir, {withFileTypes: true}).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []);

/** The hand-written commands in the string parts of one source file: `[{line, text}]`. */
function findings(path, text) {
  if (path.startsWith('src/schemas/')) return [];
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const add = (node, line) => found.push({line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: line.trim()});
  const visit = node => {
    const owner = () => [node, ...ancestors(node)].find(parent => ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && /usage|help/i.test(parent.name.text));
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const help = owner(), shortHelp = help?.name.text === 'shortHelp';
      if (!help || shortHelp) for (const line of node.text.split('\n')) {
        if (/^\s*Usage:/.test(line) || (shortHelp && /^\s*miniperf cloud run FILE {3}Run a file/.test(line))) continue;
        if (command.test(line)) add(node, line);
      }
      // The command follows in another piece: 'miniperf '+action, or `miniperf ${action}`. The text is the source of the whole.
      if ((ts.isStringLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) && /(?<![/\w-])miniperf $/.test(node.text) && !help)
        add(node, ts.isStringLiteral(node) ? node.getText() : (ts.isTemplateHead(node) ? node.parent : node.parent.parent).getText());
    }
    // ['miniperf','cloud',...], joined later.
    if (ts.isArrayLiteralExpression(node) && node.elements[0]?.text === 'miniperf' && names.includes(node.elements[1]?.text) && !owner())
      add(node, node.getText());
    ts.forEachChild(node, visit);
  };
  const ancestors = node => node.parent ? [node.parent, ...ancestors(node.parent)] : [];
  visit(file);
  return found;
}

test('no next-step text in src/ starts with a hand-written miniperf command', () => {
  const bad = files(src).flatMap(full => {
    const path = relative(root, full).replaceAll('\\', '/');
    return findings(path, readFileSync(full, 'utf8'))
      .filter(({text}) => !exceptions.some(([file, start]) => file === path && text.includes(start)))
      .map(({line, text}) => `${path}:${line} ${text}`);
  });
  assert.deepEqual(bad, []);
});

test('the check finds a planted command and ignores the allowed texts', () => {
  const hit = code => findings('src/x.ts', code).length;
  assert.equal(hit("const a = 'Run: miniperf secret set X';"), 1);
  assert.equal(hit('const a = `Run miniperf run ${file} now`;'), 1);
  assert.equal(hit("const a = 'Run \"miniperf ai use claude\" first';"), 1);
  assert.equal(hit("const shortHelp = 'Usage: miniperf [command]\\n  miniperf run FILE.yaml  Run it';"), 1);
  assert.equal(hit("const shortHelp = 'Usage: miniperf [command]\\n  miniperf cloud run FILE   Run a file in the cloud';"), 0);
  assert.equal(hit("const a = 'Usage: miniperf run FILE';"), 0);
  assert.equal(hit("// miniperf run FILE\nconst a = 1;"), 0);
  assert.equal(hit("const helpText = 'miniperf run FILE  Run';"), 0);
  assert.equal(hit("const a = 'npx @maxoperf/miniperf run x';"), 0);
  assert.equal(hit("const a = 'Run: '+miniperf+' run x';"), 0);
  // Commands that are split into pieces, as the lines of a cloud review once were.
  assert.equal(hit("const a = ['miniperf','cloud','run',file].join(' ');"), 1);
  assert.equal(hit("const a = 'Run: miniperf '+action;"), 1);
  assert.equal(hit('const a = `miniperf ${action} now`;'), 1);
  assert.equal(hit('const a = `${x}: miniperf ${action}`;'), 1);
  assert.equal(hit("return ['miniperf','cloud','run',file,...more].map(shellQuote).join(' ');"), 1);
  assert.equal(hit("const follow = () => ['miniperf','cloud',action,path].join(' ');"), 1);
  assert.equal(hit("const a = 'Try miniperf URL';"), 1);
  assert.equal(hit("const a = 'Convert it: miniperf jmx2yaml plan.jmx';"), 1);
  assert.equal(hit("const a = 'Convert it: miniperf soapui2yaml p.xml';"), 1);
  assert.equal(hit("const a = join(home,'.cache','miniperf','tools');"), 0);
  assert.equal(hit("const a = ['miniperf','k6'];"), 0);
  assert.equal(hit("const usage = `miniperf ${action}`;"), 0);
});
