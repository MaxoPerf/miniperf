// tier: e2e
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const help=(...args)=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8'});
/** The arguments that print every command. */
const full=['--help','--all'];

// Every command and option of 0.1.15. A line here is a promise to users: add, never remove.
const commands=['sdk scaffold|check','cloud push|pull|diff|sync|upload-results','cloud share|unshare|claim|evidence',
  'cloud review','cloud sources','cloud compile|compile-status','cloud cancel','cloud status','cloud register|run','cloud run FILE',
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

// Each command of 0.1.15 once, with harmless arguments. A lost command answers like `frobnicate` in its place.
const target=['--origin','https://127.0.0.1:1','--account','a','--project','p','--token-env','NOT_SET'],named=[...target,'--name','n'];
const compile=[...named,'--revision','0'.repeat(64),'--test','t','--output','o','--max-calls','1','--key','k'];
const invocations=[
  ...['push','pull','diff','sync','cancel','status','register','run','compile-status','compile'].map(name=>
    [['cloud',name],name.startsWith('compile')?compile:named]),
  ...['upload-results','share','unshare','claim','evidence'].map(name=>[['cloud',name],['x',...named]]),
  [['cloud','review'],[...named,'--test','t']],[['cloud','sources'],target],
  ...[['schema'],['import-ai'],['import-mcp'],['tools'],['pin-flows','--scenario','s'],['freeze'],['pack'],['inspect','x'],['diff','x','y'],['unpack']]
    .map(([name,...args])=>[['project',name],args]),
  [['sdk','scaffold'],['extension']],[['sdk','check'],['x.js']],[['ai','discover']],[['ai','probe']],
  [['browser','list']],[['browser','install'],['nosuchbrowser']],[['browser','serve'],['nosuchbrowser']],[['browser','sessions'],['fleet','list']],
  [['secret','set']],[['secret','list']],[['secret','rm']],[['flow','extract'],['x.yaml','--scenario','s','--steps','1-2','--name','f']],
  [['runtime','serve'],['--frozen','x.yaml','--export','d','--allow-generated']],[['monitor','replay'],['x.json']],
  ...['init','doctor','record','plan','compile','run','connect','check','watch','lsp','inspect','assistant','tool','mcp'].map(name=>[[name],['--help']]),
  [['inspect','--formats'],['--help']],
];

test('every command of 0.1.15 still exists',{timeout:120000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'commands-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env:{PATH:'',HOME:dir,XDG_CONFIG_HOME:dir},timeout:30000},
    (error,stdout,stderr)=>done({killed:error?.killed,output:stdout+stderr})));
  const check=async([command,args=[]])=>{
    const label=[...command,...args].join(' ');
    const [lost,result]=[await run([...command.slice(0,-1),'frobnicate',...args]),await run([...command,...args])];
    assert.ok(!result.killed,label);
    assert.doesNotMatch(result.output,/Unknown command|Error reading configuration/i,label);
    assert.notEqual(result.output,lost.output.replaceAll('frobnicate',command.at(-1)),label+'\n'+result.output);
  };
  for(let at=0;at<invocations.length;at+=6)await Promise.all(invocations.slice(at,at+6).map(check));
});

test('alone and with --help: six commands, and nothing is created',t=>{
  const dir=mkdtempSync(join(tmpdir(),'help-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const run=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd:dir,env:{PATH:'',HOME:dir},encoding:'utf8'});
  const short=run();
  assert.equal(run('--help'),short);
  assert.equal(run('-h'),short);
  assert.deepEqual([...short.matchAll(/^  ([a-z]+)/gm)].map(match=>match[1]),['run','check','init','compile','inspect','cloud']);
  assert.ok(short.includes('  run FILE|URL     Run a test file, or send requests to a URL\n'),short);
  assert.ok(short.includes('  cloud            Run reviewed projects on MaxoPerf\n'),short);
  assert.ok(short.includes('miniperf cloud run FILE   Run a file on MaxoPerf after one approval\n'),short);
  assert.match(help('cloud','--help'),/^miniperf cloud run FILE [\s\S]*MAXOPERF_REGION/);
  assert.ok(short.endsWith('Example: miniperf run https://demo.maxoperf.com --users 10 --duration 30s\nIn CI: miniperf ci\n'+
    'English steps use AI. MiniPerf finds your provider the first time. Change it: miniperf ai use\nMore: miniperf --help --all\n'),short);
  assert.deepEqual(readdirSync(dir),[]);
});

test('--help --all names every command and ends with the two page links',()=>{
  const all=help('--help','--all');
  for(const command of ['run URL','ci','ai use','bench','judge','import','plugin'])assert.ok(all.includes('miniperf '+command),command);
  assert.ok(all.includes('miniperf inspect [DIR] [--compare [DIR]] [--html FILE]'));
  assert.ok(all.endsWith('https://miniperf.io/library/docs-journey-syntax.html\nFailure criteria: https://miniperf.io/library/docs-failure-criteria.html\n'),all.slice(-200));
});
