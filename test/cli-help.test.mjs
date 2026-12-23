import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const help=(...args)=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8'});
/** The arguments that print every command. */
const full=['--help'];

// Every command and option of 0.1.15. A line here is a promise to users: add, never remove.
const commands=['sdk scaffold|check','cloud push|pull|diff|sync|upload-results','cloud share|unshare|claim|evidence',
  'cloud review','cloud sources','cloud compile|compile-status','cloud cancel','cloud status','cloud register|run',
  'project schema','project import-ai','project import-mcp','project tools','project pin-flows','project freeze',
  'project pack|inspect|diff|unpack','init [--type api|browser','doctor','ai discover','ai probe','record URL --output FILE',
  'browser list|install|serve','browser sessions PROVIDER ACTION','secret set|list|rm NAME','project.yaml [run options]',
  'plan|compile|run [project.yaml]','runtime serve --frozen FILE','connect [connect.yaml]','check [project.yaml]',
  'watch [check|plan] [project.yaml]','flow extract project.yaml','lsp','monitor replay FILE','inspect --formats',
  'inspect [DIR]','assistant','tool','mcp'];
const options=['-install-tools, --install-tools','-h, --help','--version','--exclude-failed-transactions','--allow-monitor NAME',
  '--allow-unsigned-plugin','-l, --log PATH','-o, --option PATH=VALUE','-locations','-q, --quiet','-v, --verbose',
  '-n, --no-system-configs','--tier=transaction|step|request','--compare'];
const runOptions=['--executor','--portable','--correlate','--save-recordings','--approve-correlation','--accept-correlation',
  '--repair','--accept-ambiguous','--runtime-budget','--explain','--check-free','--show-guidance','--directive','--preview',
  '--step','--until','--changed','--only','--ask','--live','--evaluate-runtime','--suggest-pages','--no-share-page','--share-page',
  '--progress','--scenario','--browsers','--tunnel','--tunnel-token','--browser-endpoint','--browser-cdp','--expose','--profile',
  '--worker-partition','--frozen','--strict-replay','--deterministic','--baseline','--update-baseline','--project-revision',
  '--provider','--compile-provider','--runtime-provider','--judge-provider','--model','--endpoint','--api-key-env',
  '--api-key-header','--stream','--compile-stream','--runtime-stream','--secret','--env','--allow-generated','--trust-tools',
  '--break','--allow-monitor','--output','--plain','--json'];

test('every command and option of 0.1.15 is still in the help',()=>{
  const all=help(...full);
  for(const command of commands)assert.ok(all.includes('miniperf '+command),'command '+command);
  for(const option of options)assert.ok(all.includes(option),'option '+option);
  const run=help('run','--help');
  for(const option of runOptions)assert.ok(run.includes(option),'run option '+option);
});
