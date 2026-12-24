// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {recordCommand} from '../dist/journey/record.js';
import {parseProject} from '../dist/journey/project.js';

const doc={openapi:'3.0.3',info:{title:'Shop',version:'1'},servers:[{url:'https://{env}.shop.example.com/v1',variables:{env:{default:'api'}}}],
  components:{examples:{Created:{value:{sku:'a${b}',qty:2}}}},
  paths:{
    '/orders/{id}':{get:{operationId:'getOrder',summary:'Fetch an order',
      parameters:[{name:'id',in:'path',required:true,schema:{type:'string'},examples:{fetch_ok:{value:'o 1'}}},
        {name:'expand',in:'query',schema:{type:'string'},examples:{fetch_ok:{value:'items'}}},
        {name:'Authorization',in:'header',schema:{type:'string'},examples:{fetch_ok:{value:'Bearer SECRET'}}}]}},
    '/orders':{post:{operationId:'createOrder',requestBody:{content:{'application/json':{examples:{checkout_201:{$ref:'#/components/examples/Created'}}}}}},
      get:{operationId:'listOrders',parameters:[{name:'q',in:'query',examples:{dup:{value:1}}}]}},
    '/carts':{get:{operationId:'listCarts',parameters:[{name:'q',in:'query',examples:{dup:{value:2}}}]}}
  }};
async function setup(t) {
  const dir=await mkdtemp(join(process.cwd(),'.recordopenapi-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'o.json'),JSON.stringify(doc));
  return dir;
}
const run=(dir,...args)=>recordCommand(['--from','openapi',join(dir,'o.json'),'--output',join(dir,'out.yaml'),...args]);

// feature: cliFlags/example
test('record --from openapi turns the named example into one request step with intent',async t=>{
  const dir=await setup(t);
  assert.equal(await run(dir,'--example','checkout_201'),0);
  const text=await readFile(join(dir,'out.yaml'),'utf8');
  assert.deepEqual(parse(text).scenarios.recorded.steps,[{request:{url:'https://api.shop.example.com/v1/orders',method:'POST',
    json:{sku:'a$${b}',qty:2},headers:{'content-type':'application/json'}},intent:{summary:'createOrder'}}]);
  parseProject(text,join(dir,'out.yaml'));
});

test('record --from openapi fills path and query parameters and never keeps credentials',async t=>{
  const dir=await setup(t);
  await run(dir,'--example','fetch_ok');
  const text=await readFile(join(dir,'out.yaml'),'utf8');
  const [step]=parse(text).scenarios.recorded.steps;
  assert.equal(step.request.url,'https://api.shop.example.com/v1/orders/o%201?expand=items');
  assert.deepEqual(step.intent,{summary:'Fetch an order'});
  assert.doesNotMatch(text,/SECRET|authorization/i);
});

test('record --from openapi names the problem for missing, ambiguous or absent examples',async t=>{
  const dir=await setup(t);
  await assert.rejects(run(dir,'--example','nope'),/no operation has an example named nope/i);
  await assert.rejects(run(dir,'--example','dup'),e=>/more than one/.test(e.message)&&/listOrders/.test(e.message)&&/listCarts/.test(e.message));
  await assert.rejects(run(dir),/--example/);
  await assert.rejects(recordCommand(['--from','har','x','--example','a','--output','y']),/--example only applies/);
});
