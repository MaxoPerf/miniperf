// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {createMcpServer} from '../dist/mcp.js';
import {pluginDigest,pluginSignatureFile,pluginTrustEnv} from '../dist/plugin-trust.js';

const example=resolve('examples/integrations/mcp-result-tools');
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'mcp-default-'));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const keyFile=join(dir,'key.pem');await writeFile(keyFile,publicKey.export({type:'spki',format:'pem'}));
  const prev=process.env[pluginTrustEnv];process.env[pluginTrustEnv]=keyFile;
  delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS;
  t.after(async()=>{if(prev===undefined)delete process.env[pluginTrustEnv];else process.env[pluginTrustEnv]=prev;await rm(dir,{recursive:true,force:true});});
  const nm=join(dir,'node_modules');await mkdir(nm,{recursive:true});
  // One signed copy of the example plugin; one unsigned copy under another package name.
  for(const [name,signed] of [['signed-latency',true],['unsigned-latency',false]]){
    const d=join(nm,name);await cp(example,d,{recursive:true,filter:s=>!s.includes('node_modules')});
    const pj=JSON.parse(await (await import('node:fs/promises')).readFile(join(d,'package.json'),'utf8'));pj.name=name;await writeFile(join(d,'package.json'),JSON.stringify(pj));
    if(signed)await writeFile(join(d,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(d),privateKey).toString('base64')}));
  }
  return dir;
}
async function tools(options){
  const server=await createMcpServer(options);const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'t',version:'1'});await Promise.all([server.connect(a),client.connect(b)]);
  const names=(await client.listTools()).tools.map(x=>x.name).filter(n=>n.startsWith('plugin.'));
  await client.close();return names;
}
test('plugins undefined offers only signed installed plugin tools',async t=>{
  const dir=await setup(t);
  const names=await tools({workspace:dir});
  assert.ok(names.length>0,'signed plugin tool offered');
  const explicitSigned=await tools({workspace:dir,plugins:['signed-latency']});
  assert.deepEqual(names,explicitSigned);
});
test('plugins: [] explicitly offers none even with signed plugins installed',async t=>{
  const dir=await setup(t);
  assert.deepEqual(await tools({workspace:dir,plugins:[]}),[]);
});
