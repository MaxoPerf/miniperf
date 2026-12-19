// Run from the workspace you want to share. Without --apply this only previews.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';

const [action,path,name,flag,...extra]=process.argv.slice(2);
if(!['push','pull','diff','upload-results'].includes(action)||!path||!name||extra.length||
    (flag!==undefined&&(flag!=='--apply'||action==='diff')))
  throw Error('Usage: node cloud-agent.mjs push|pull|diff|upload-results PATH NAME [--apply]');
for(const key of ['MAXOPERF_ORIGIN','ACCOUNT_ID','PROJECT_ID','MAXOPERF_TOKEN'])
  if(!process.env[key])throw Error('Set '+key+' first');
const apply=flag==='--apply';
if(apply&&!process.stdin.isTTY)throw Error('Use an interactive terminal for approval.');
const client=new Client({name:'journey-transfer',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
client.setRequestHandler(ElicitRequestSchema,async ({params})=>{
  if(!apply||params.mode!=='form')return {action:'decline'};
  const prompt=createInterface({input:process.stdin,output:process.stderr});
  try {
    const reply=await prompt.question(params.message+'\nType approve to continue: ');
    return reply==='approve'?{action:'accept',content:{confirm:true}}:{action:'decline'};
  } finally {prompt.close();}
});
const transport=new StdioClientTransport({
  command:process.execPath,
  args:[fileURLToPath(new URL('./cli.js',import.meta.resolve('@maxoperf/miniperf'))),'mcp','--workspace',process.cwd(),
    '--allow-cloud','--origin',process.env.MAXOPERF_ORIGIN,'--account',process.env.ACCOUNT_ID,
    '--project',process.env.PROJECT_ID,'--name',name,'--token-env','MAXOPERF_TOKEN',
    ...(apply?['--allow-writes']:[])],
  env:{MAXOPERF_TOKEN:process.env.MAXOPERF_TOKEN}
});
async function call(name,args){
  const result=await client.callTool({name,arguments:{schemaVersion:'1.0.0',...args}});
  const body=JSON.parse(result.content[0].text);
  if(result.isError)throw Error(body.error??'Transfer failed');
  console.log(JSON.stringify(body,null,2));
  return body;
}
try {
  await client.connect(transport);
  const {previewId}=await call('cloud_preview',{action,path});
  if(apply)await call('cloud_apply',{previewId});
} finally {await client.close();}
