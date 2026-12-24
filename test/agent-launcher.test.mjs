// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {cliLauncher,pathExecutable} from '../dist/native-tools.js';

// The text npm writes into NAME.cmd, ending with the line that starts the program.
const shim=command=>'@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n'+command+'\r\n';
const script=target=>shim('IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n'+
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\'+target+'" %*');

test('a Windows npm shim starts its own program without a shell',async t=>{
  const root=await mkdtemp(resolve('.launcher-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=async(name,text)=>{
    await mkdir(dirname(join(root,name)),{recursive:true});
    await writeFile(join(root,name),text,{mode:0o700});
    return join(root,name);
  };
  const find=name=>cliLauncher(name,'"'+join(root,'empty')+'";'+root,'win32');
  await t.test('a Node entry point runs under this Node with arguments intact',async()=>{
    const target=await file('node_modules/@openai/codex/bin/codex.js','console.log(JSON.stringify(process.argv.slice(2)))');
    await file('codex.cmd',script('node_modules\\@openai\\codex\\bin\\codex.js'));
    const launch=await find('codex');
    assert.deepEqual(launch,{command:process.execPath,args:[target]});
    const args=['--tools','','a & echo injected','"%PATH%"'];
    const {stdout}=await promisify(execFile)(launch.command,[...launch.args,...args]);
    assert.deepEqual(JSON.parse(stdout),args);
  });
  await t.test('a packaged executable runs directly',async()=>{
    const target=await file('node_modules/@anthropic-ai/claude-code/bin/claude.exe','');
    await file('claude.cmd',shim('"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*'));
    assert.deepEqual(await find('claude'),{command:target,args:[]});
  });
  await t.test('a native executable beside a shim wins',async()=>{
    const target=await file('agy.exe','');
    await file('agy.cmd',script('missing.js'));
    assert.deepEqual(await find('agy'),{command:target,args:[]});
  });
  await t.test('an unrecognized or dangling shim is not an installed CLI',async()=>{
    for(const text of ['@echo off\r\npowershell -File cursor-agent.ps1 %*\r\n',script('gone.js'),shim('"%dp0%\\cursor-agent.ps1" %*')]){
      await file('cursor-agent.cmd',text);
      await file('cursor-agent.ps1','');
      assert.equal(await find('cursor-agent'),undefined);
    }
    assert.equal(await find('absent'),undefined);
  });
  for(const [label,text] of [['unrecognized','@echo off\r\n'],['dangling',script('gone.js')],['unsupported target',shim('"%dp0%\\tool.ps1" %*')]]) {
    await t.test('a later executable is found past an '+label+' shim',async()=>{
      await file('broken/tool.cmd',text);
      await file('broken/tool.ps1','');
      const target=await file('later/tool.exe','');
      assert.deepEqual(await cliLauncher('tool',join(root,'broken')+';'+join(root,'later'),'win32'),{command:target,args:[]});
    });
  }
});

test('a program in the current directory is never taken from PATH',async t=>{
  const root=await mkdtemp(resolve('.launcher-cwd-'));
  const previous=process.cwd();
  t.after(async()=>{process.chdir(previous);await rm(root,{recursive:true,force:true});});
  await mkdir(join(root,'sub'));
  await mkdir(join(root,'empty'));
  for(const name of ['codex.exe','codex','sub/codex.exe','sub/codex']) await writeFile(join(root,name),'',{mode:0o700});
  await writeFile(join(root,'claude.cmd'),shim('"%dp0%\\sub\\codex.exe"   %*'));
  process.chdir(root);
  const empty=join(root,'empty');
  for(const [label,entry] of [['a trailing separator',''],['a dot entry','.'],['a relative entry','sub'],['a quoted empty entry','""']]) {
    await t.test('Windows with '+label,async()=>{
      assert.equal(await cliLauncher('codex',empty+';'+entry,'win32'),undefined);
      assert.equal(await cliLauncher('claude',empty+';'+entry,'win32'),undefined);
      assert.equal(await pathExecutable('codex',empty+';'+entry,'win32'),undefined);
    });
  }
  for(const [label,entry] of [['a trailing separator',''],['a dot entry','.'],['a relative entry','sub']]) {
    await t.test('POSIX with '+label,{skip:process.platform==='win32'},async()=>{
      assert.equal(await cliLauncher('codex',empty+':'+entry,'linux'),undefined);
      assert.equal(await pathExecutable('codex',empty+':'+entry,'linux'),undefined);
    });
  }
});
