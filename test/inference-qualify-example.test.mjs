// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {copyFile,mkdir,mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// TASK-1941: developer example for provider qualification, through an enterprise-style gateway header.
async function run(script,env,...args){
  const child=spawn(process.execPath,[script,...args],{env:{PATH:process.env.PATH,...env}});
  let out='';child.stdout.on('data',c=>{out+=c;});child.stderr.resume();
  const code=await new Promise(r=>child.once('close',r));
  return {code,rows:out.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};
}

test('the qualification example passes only a certified check and keeps the gateway credential in its header',async t=>{
  const seen=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=Buffer.concat(chunks).toString();
    seen.push({header:req.headers['api-key'],authorization:req.headers.authorization,body});
    if(req.headers['api-key']!=='synthetic-key'){res.writeHead(401).end();return;}
    const text=JSON.parse(body).messages[1].content;
    const css=text.match(/#probe-[0-9a-f]+/)?.[0]??JSON.parse(text).instruction.split(' ').at(-1);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css}}]})}}]}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  // The example has its own package.json, so it resolves MiniPerf as an installed dependency. Lay it out that way.
  const consumer=await mkdtemp(join(tmpdir(),'qualify-'));
  t.after(()=>rm(consumer,{recursive:true,force:true}));
  await mkdir(join(consumer,'node_modules/@maxoperf'),{recursive:true});
  await symlink(process.cwd(),join(consumer,'node_modules/@maxoperf/miniperf'),'junction');
  const script=join(consumer,'qualify.mjs');
  await copyFile('examples/ai/inference-provider/qualify.mjs',script);
  const env={MODEL:'m',ENDPOINT:'http://127.0.0.1:'+server.address().port,KEY_HEADER:'api-key',API_KEY:'synthetic-key'};
  const good=await run(script,env,'local','compile');
  assert.equal(good.code,0,JSON.stringify(good.rows));
  assert.equal(good.rows[0].status,'passed');
  assert.equal(seen[0].authorization,undefined);
  assert.ok(!seen[0].body.includes('synthetic-key'));
  const bad=await run(script,{...env,API_KEY:'expired'},'local','compile');
  assert.equal(bad.code,1);
  assert.equal(bad.rows[0].status,'unauthorized');
  assert.equal((await run(script,env)).code,2);
});
