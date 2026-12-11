import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {once} from 'node:events';
const execFileAsync=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

test('approved built-in assistant request reaches a real local model over loopback',{skip:!process.env.MINIPERF_LLAMA_SERVER||!process.env.MINIPERF_LLAMA_MODEL,timeout:60000},async t=>{
 const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const child=spawn(process.env.MINIPERF_LLAMA_SERVER,['-m',process.env.MINIPERF_LLAMA_MODEL,'--host','127.0.0.1','--port',String(port),'-t','2','-c','1024','-n','48','--no-webui'],{stdio:'ignore'});let exited=false;child.once('exit',()=>{exited=true});
 t.after(async()=>{if(!exited){child.kill('SIGTERM');await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,5000))]);if(!exited)child.kill('SIGKILL');}});
 const endpoint=`http://127.0.0.1:${port}/v1`;let ready=false;
 for(let i=0;i<200&&!ready;i++){if(exited)throw new Error('Local inference server exited before ready');try{ready=(await fetch(`http://127.0.0.1:${port}/health`,{signal:AbortSignal.timeout(500)})).ok;}catch{}if(!ready)await new Promise(r=>setTimeout(r,100));}
 assert.equal(ready,true,'local model server did not start');
 const args=['assistant','explain','--endpoint',endpoint,'--model','local','--prompt','Reply with the single word HELLO.'];const first=await execFileAsync(process.execPath,[cli,...args],{timeout:10000});
 const preview=JSON.parse(first.stdout).preview;assert.ok(preview.digest.startsWith('sha256:'));
 const second=await execFileAsync(process.execPath,[cli,...args,'--send','--approve-digest',preview.digest],{timeout:30000});
 const newline=second.stdout.indexOf('\n');assert.ok(newline>0);const answer=second.stdout.slice(newline+1).trim();assert.ok(answer.length>0, 'model returned no streamed text');t.diagnostic(`Local model emitted ${answer.length} characters`);
});
