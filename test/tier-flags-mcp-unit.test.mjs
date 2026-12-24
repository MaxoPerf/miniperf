// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMcpOptions} from '../dist/mcp.js';

const sha='a'.repeat(64);
const scope=['--allow-cloud','--origin','https://cloud.example','--account','acc-1','--project','prj-1','--name','shop','--token-env','TOKEN'];
const debug=['--allow-browser-debug','https://shop.example'],http=['--http-port','8123','--http-token-env','MCP_TOKEN'];

// feature: cliFlags/workspace cliFlags/plugin cliFlags/allow-writes cliFlags/allow-evidence-details cliFlags/allow-local-run
// feature: cliFlags/allow-http-ai cliFlags/allow-free-check cliFlags/allow-cloud cliFlags/allow-cloud-run cliFlags/allow-cloud-cancel
// feature: cliFlags/allow-browser-debug cliFlags/allow-browser-scripts cliFlags/allow-browser-ai cliFlags/debug-asset
// feature: cliFlags/http-port cliFlags/http-token-env
test('each assistant MCP flag grants only what it names and refuses a wrong or incomplete value',async t=>{
  const parse=(...args)=>parseMcpOptions(['--workspace','/work',...args]);
  const none=parse();
  for(const [flag,args,read,expected,...bad] of [
    ['workspace',[],o=>o.workspace,'/work',['--workspace','/other']],
    ['plugin',['--plugin','one','--plugin','two'],o=>o.plugins,['one','two'],['--plugin'],['--plugin','--allow-writes']],
    ['allow-writes',['--allow-writes'],o=>o.allowWrites,true,['--allow-writes=yes']],
    ['allow-evidence-details',['--allow-evidence-details'],o=>o.allowEvidenceDetails,true,['--allow-evidence-details=yes']],
    ['allow-local-run',['--allow-local-run','http://127.0.0.1:3000'],o=>o.allowLocalRun,'http://127.0.0.1:3000',['--allow-local-run'],
      ['--allow-local-run','http://127.0.0.1:1','--allow-local-run','http://127.0.0.1:2']],
    ['allow-http-ai',['--allow-local-run','http://127.0.0.1:3000','--allow-http-ai','https://ai.example','model-1'],o=>o.httpAi,
      {origin:'https://ai.example',model:'model-1'},['--allow-http-ai','https://ai.example','model-1'],['--allow-local-run','http://127.0.0.1:3000','--allow-http-ai','https://ai.example']],
    ['allow-free-check',['--allow-free-check','https://cloud.example'],o=>o.allowFreeCheck,'https://cloud.example',['--allow-free-check']],
    ['allow-cloud',scope,o=>o.cloud,{origin:'https://cloud.example',account:'acc-1',project:'prj-1',name:'shop','token-env':'TOKEN'},
      ['--allow-cloud'],scope.slice(1),scope.slice(0,-2)],
    ['allow-cloud-run',[...scope,'--allow-cloud-run',sha],o=>o.allowCloudRun,sha,[...scope,'--allow-cloud-run','abc'],['--allow-cloud-run',sha]],
    ['allow-cloud-cancel',[...scope,'--allow-cloud-cancel'],o=>o.allowCloudCancel,true,['--allow-cloud-cancel']],
    ['allow-browser-debug',debug,o=>o.allowBrowserDebug,'https://shop.example',['--allow-browser-debug'],[...debug,...debug]],
    ['allow-browser-scripts',[...debug,'--allow-browser-scripts'],o=>o.browserScripts,[],['--allow-browser-scripts']],
    ['debug-asset',[...debug,'--allow-browser-scripts','--debug-asset','/probe.js'],o=>o.browserScripts,['/probe.js'],
      [...debug,'--debug-asset','/probe.js'],[...debug,'--allow-browser-scripts','--debug-asset','/../probe.js']],
    ['allow-browser-ai',[...debug,'--allow-browser-ai','https://ai.example','model-1'],o=>o.debugAI,{origin:'https://ai.example',model:'model-1'},
      ['--allow-browser-ai','https://ai.example','model-1'],[...debug,'--allow-browser-ai','https://ai.example']],
    ['http-port',http,o=>o.http?.port,8123,['--http-port','70000','--http-token-env','MCP_TOKEN'],['--http-port','8123']],
    ['http-token-env',http,o=>o.http?.tokenEnv,'MCP_TOKEN',['--http-port','8123','--http-token-env','not a name'],['--http-token-env','MCP_TOKEN']],
  ])await t.test('--'+flag,()=>{
    assert.deepEqual(read(parse(...args)),expected);
    if(flag!=='workspace')assert.notDeepEqual(read(none),expected,'off without the flag');
    for(const wrong of bad)assert.throws(()=>parse(...wrong),{name:'CliArgumentError'},wrong.join(' '));
  });
  assert.throws(()=>parseMcpOptions(debug),{name:'CliArgumentError'},'browser debugging needs a workspace');
});
