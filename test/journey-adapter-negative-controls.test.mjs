// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createProvider} from '../dist/journey/provider.js';

// TASK-1941 AC4: the six negative controls for each installed-agent adapter. A stub client proves the
// adapter's typed outcome and that one dispatch happens with no retry or fallback; it certifies no live service.
const stub=(launches,body)=>'#!'+process.execPath+`
process.getBuiltinModule('fs').appendFileSync(${JSON.stringify(launches)},'x');
process.stdin.resume();process.stdin.on('end',()=>{${body}});
`;
const fail=text=>`process.stderr.write(${JSON.stringify(text)},()=>process.exit(1));`;
const controls=[
  ['offline',fail('getaddrinfo ENOTFOUND api.example.invalid'),'unavailable',-32603],
  ['malformed output',`process.stdout.write('this is not json\\n');`,'invalid_response'],
  ['rate limit',fail('API error 429: rate limit reached private-detail'),'rate_limited',429],
  ['expired credential',fail('401 authentication failed private-detail'),'unauthorized',401],
  ['disconnect after dispatch',`process.kill(process.pid,'SIGKILL');`,'unavailable'],
];

// Cursor and agy exchange visual requests over ACP. Fail only after the actual prompt.
const acpStub=(launches,body,errorCode)=>'#!'+process.execPath+`
process.getBuiltinModule('readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line);
  const send=message=>console.log(JSON.stringify({jsonrpc:'2.0',id,...message}));
  if(method==='initialize')return send({result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}});
  if(method==='session/new')return send({result:{sessionId:'session'}});
  if(method!=='session/prompt')process.exit(1);
  process.getBuiltinModule('fs').appendFileSync(${JSON.stringify(launches)},'x');
  ${errorCode===undefined?body:`send({error:{code:${errorCode},message:'private-detail'}});`}
});`;

const requests={
  compile:client=>client.compile('click #order'),
  runtime:client=>client.decide('Check status',{observationId:'obs1',pngBase64:'iVBORw0KGgo='}),
};
for(const [name,binary] of [['codex','codex'],['claude','claude'],['agy','agy'],['cursor','cursor-agent']]){
  for(const [role,request] of Object.entries(requests)){
    test(name+' '+role+' negative controls return typed failures after one dispatch',{skip:process.platform==='win32'},async t=>{
      const root=await mkdtemp(resolve('.controls-agent-'));
      const saved={PATH:process.env.PATH,HOME:process.env.HOME};
      t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
      Object.assign(process.env,{PATH:root,HOME:root});
      const run=()=>request(createProvider({provider:name,inheritAgentKey:false,signal:AbortSignal.timeout(20000)}));
      const failure=code=>error=>{
        assert.equal(error.code,code);
        assert.doesNotMatch(error.message,/private-detail/);
        return true;
      };
      await assert.rejects(run(),failure('unavailable'),'unavailable binary');
      const launches=join(root,'launches');
      const script=role==='runtime'&&(name==='agy'||name==='cursor')?acpStub:stub;
      for(const [control,body,code,errorCode] of controls){
        await rm(launches,{force:true});
        await writeFile(join(root,binary),script(launches,body,errorCode),{mode:0o700});
        await assert.rejects(run(),failure(code),control);
        assert.equal(await readFile(launches,'utf8'),'x',control+' dispatches once');
      }
    });
  }
}

for(const [role,request] of Object.entries(requests)){
  test('codex '+role+' distinguishes a refused connection from an unanswered request',{skip:process.platform==='win32'},async t=>{
    const root=await mkdtemp(resolve('.controls-agent-'));
    const saved={PATH:process.env.PATH,HOME:process.env.HOME};
    t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
    Object.assign(process.env,{PATH:root,HOME:root});
    const launches=join(root,'launches');
    const run=()=>request(createProvider({provider:'codex',inheritAgentKey:false,signal:AbortSignal.timeout(15000),timeoutMs:2000}));
    // Codex waited indefinitely for the network even with provider retries set to zero.
    // Only the per-call setting lets it surface the refusal before MiniPerf's deadline.
    await writeFile(join(root,'codex'),stub(launches,`
      const at=process.argv.indexOf('features.unbounded_connection_retries=false');
      if(at>0 && process.argv[at-1]==='-c'){${fail('ERROR: Connection failed: error sending request')}}
      else setInterval(()=>{},1000);
    `),{mode:0o700});
    await assert.rejects(run(),{code:'unavailable'});
    await writeFile(join(root,'codex'),stub(launches,'setInterval(()=>{},1000);'),{mode:0o700});
    await assert.rejects(run(),{code:'timeout'});
    assert.equal(await readFile(launches,'utf8'),'xx');
  });
}

test('the Claude Code retry count stays scoped to that adapter',{skip:process.platform==='win32'},async t=>{
  const root=await mkdtemp(resolve('.controls-agent-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
  Object.assign(process.env,{PATH:root,HOME:root});
  const seen=join(root,'retries');
  for(const [name,expected] of [['claude','2'],['codex','unset']]){
    await writeFile(join(root,name),stub(join(root,'launches'),
      `process.getBuiltinModule('fs').writeFileSync(${JSON.stringify(seen)},process.env.CLAUDE_CODE_MAX_RETRIES??'unset');process.stdout.write('{"steps":[]}');`),{mode:0o700});
    await createProvider({provider:name,signal:AbortSignal.timeout(20000)}).compile('click #order').catch(()=>{});
    assert.equal(await readFile(seen,'utf8'),expected,name);
  }
});
