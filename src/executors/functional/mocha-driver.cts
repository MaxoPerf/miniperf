// Loaded as the only test by the selected Mocha CLI. Its own Mocha package
// supplies the programmatic runner, including for a private managed install.
import {readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {EventEmitter} from 'node:events';
import type {FunctionalCase} from './readers.js';

interface Case {
  title:string;
  fullTitle():string;
  duration?:number;
  state?:string;
}

declare function it(name:string, run:(this:{timeout(ms:number):void})=>Promise<void>):void;

it('scheduled suites',async function() {
  this.timeout(0);
  const loaded=require('node:module').createRequire(process.argv[1]!)('mocha');
  // Mocha 12 is an ES module, so requiring it yields a namespace object.
  const Mocha=loaded.default??loaded;
  const dir=process.env.MINIPERF_REPORT_DIR!;
  const {files,iterations,holdMs}=JSON.parse(readFileSync(join(dir,'mocha-iterations.json'),'utf8'));
  const retained=new Set(Object.keys(require.cache));
  const started=performance.now();
  let iteration=0;
  do {
    iteration++;
    // Drop the previous pass's CommonJS dependency graph, retaining the CLI itself.
    for(const key of Object.keys(require.cache)) if(!retained.has(key))delete require.cache[key];
    const rows:FunctionalCase[]=[];
    const starts=new WeakMap<Case,number>();
    const errors=new WeakMap<Case,Error & {code?:string}>();
    class Listener {
      constructor(runner:EventEmitter) {
        runner.on('test',(test:Case)=>starts.set(test,Date.now()));
        runner.on('fail',(test:Case,err:Error)=>errors.set(test,err));
        runner.on('test end',(test:Case)=>{
          const failure=errors.get(test);
          const status=test.state==='pending'?'skipped':test.state;
          if(status!=='passed' && status!=='failed' && status!=='skipped')throw Error('Missing Mocha verdict');
          rows.push({
            label:test.fullTitle(),caseName:test.title,status,
            timestampMs:starts.get(test)??Date.now(),elapsedMs:test.duration??null,
            ...(status==='failed' && {
              failureKind:failure?.name==='AssertionError'||failure?.code==='ERR_ASSERTION'?'assertion':'unknown',
              message:failure?.message,stacktrace:failure?.stack,
            }),
          });
        });
      }
    }
    const engine=new Mocha({reporter:Listener});
    try {
      for(const file of files)engine.addFile(file);
      await engine.loadFilesAsync({esmDecorator:(url:URL)=>url.href+'?iteration='+iteration});
      const failures=await new Promise<number>(done=>engine.run(done));
      if(!rows.length || rows.filter(row=>row.status==='failed').length!==failures)
        throw Error('Empty Mocha pass or failure outside a test');
    } finally { engine.dispose(); }
    const out=join(dir,'pass-'+iteration+'.json');
    const data=JSON.stringify(rows);
    if(Buffer.byteLength(data)>16*1024*1024)throw Error('Mocha pass exceeds 16 MiB');
    writeFileSync(out+'.pending',data,{flag:'wx',mode:0o600});
    renameSync(out+'.pending',out);
  } while((!iterations || iteration<iterations) && (!holdMs || performance.now()-started<holdMs));
  writeFileSync(join(dir,'completed'),String(iteration),{flag:'wx',mode:0o600});
});
