// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {reader} from './helpers-reader.mjs';

test('managed compiled branch reports only executed reviewed effect indices',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'effects-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"status":"confirmed"}'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const request=path=>({request:{url:origin+path,status:200}});
  const file=join(dir,'project.yaml'),manifestPath=join(dir,'manifest.json'),directory=join(dir,'out');
  await writeFile(file,JSON.stringify({execution:[{executor:'http',driver:'k6',scenario:'shop'}],scenarios:{shop:{steps:[request('/status'),{if:{mode:'compiled',ai:'Confirmed?',directives:['Compare the JSON field $.status to the string confirmed.']},then:[request('/receipt')],else:[request('/pending')]}]}}}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  await compileJourney(file,{directory,signal:t.signal,compileProvider:reader});
  const publicRows=[];
  await runJourney(file,{directory,signal:t.signal,frozen:true,assignment:{runId:'run',runnerId:'worker',manifestPath,nativeApiEngine:'k6'},onRuntimeReceipt:r=>publicRows.push(r)});
  const trace=(await readdir(directory)).find(name=>name.endsWith('-native-control.operations.jsonl'));
  const rows=(await readFile(join(directory,trace),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.find(r=>r.event==='control-effects').executedEffects,[0]);
  assert.ok(publicRows.every(r=>!('executedEffects' in r)));
});
