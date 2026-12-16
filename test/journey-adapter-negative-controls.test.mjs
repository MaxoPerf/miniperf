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
  ['offline',fail('getaddrinfo ENOTFOUND api.example.invalid'),'unavailable'],
  ['malformed output',`process.stdout.write('this is not json');`,'invalid_response'],
  ['rate limit',fail('API error 429: rate limit reached private-detail'),'rate_limited'],
  ['expired credential',fail('401 authentication failed private-detail'),'unauthorized'],
  ['disconnect after dispatch',`process.kill(process.pid,'SIGKILL');`,'unavailable'],
];

for(const [name,binary] of [['codex','codex'],['claude','claude'],['agy','agy'],['cursor','cursor-agent']]){
  test(name+' adapter negative controls return typed failures after one dispatch',{skip:process.platform==='win32'},async t=>{
    const root=await mkdtemp(resolve('.controls-agent-'));
    const saved={PATH:process.env.PATH,HOME:process.env.HOME};
    t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
    Object.assign(process.env,{PATH:root,HOME:root});
    const compile=()=>createProvider({provider:name,signal:AbortSignal.timeout(20000)}).compile('click #order');
    const failure=code=>error=>error.code===code&&!String(error.message).includes('private-detail');
    await assert.rejects(compile(),failure('unavailable'),'unavailable binary');
    const launches=join(root,'launches');
    for(const [control,body,code] of controls){
      await rm(launches,{force:true});
      await writeFile(join(root,binary),stub(launches,body),{mode:0o700});
      await assert.rejects(compile(),failure(code),control);
      assert.equal(await readFile(launches,'utf8'),'x',control+' dispatches once');
    }
  });
}

test('only Claude Code is given a bounded retry count, so its failures keep their cause',{skip:process.platform==='win32'},async t=>{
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
