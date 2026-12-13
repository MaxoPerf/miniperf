import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, symlink} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createTools} from '../dist/journey/tools.js';

async function workspace(t) {
  const root = await mkdtemp(join(process.cwd(), '.journey-tools-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}

test('direct exports and page objects share the caller page and isolate different pages', async t => {
  const root = await workspace(t);
  await writeFile(join(root,'shop.mjs'),`
    export const create = ({email},ctx) => ({email,who:ctx.user.id});
    export class Cart {
      constructor(page) { this.page = page; this.count = 0 }
      add(name) { this.page.product = name; return ++this.count }
    }
  `);
  const registry = createTools({tools:{
    shop:'./shop.mjs',
    cart:{module:'./shop.mjs',class:'Cart',inject:['page'],functions:{add:{parameters:['name']}}}
  }},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.deepEqual(await registry.call('shop.create',{email:'abc'},{user:{id:42}}),{email:'abc',who:42});
  const page = {};
  assert.equal(await registry.call('cart.add',{name:'dress'},{page}),1);
  assert.equal(page.product,'dress');
  const lazy={};
  assert.equal(await registry.call('cart.add',{name:'hat'},{getPage:async()=>lazy}),1);
  assert.equal(lazy.product,'hat');
  assert.equal(await registry.call('cart.add',{name:'shoe'},{page}),2);
  assert.equal(await registry.call('cart.add',{name:'sock'},{page:{}}),1);
  await assert.rejects(registry.call('cart.add',{name:'hat'},{}),/page/);
  await assert.rejects(registry.call('cart.constructor',{}, {page}));
  await assert.rejects(registry.call('shop.toString',{}, {}));
  await registry.close();
  await assert.rejects(registry.call('shop.create',{}, {}));
});

test('rejects workspace escape and interrupts an outstanding tool',async t=>{
  const root=await workspace(t);
  const c=new AbortController();
  await writeFile(join(root,'wait.mjs'),'export async function wait(){return new Promise(()=>{})}');
  await symlink(join(process.cwd(),'package.json'),join(root,'external.mjs'));
  const registry=createTools({tools:{shop:'./wait.mjs',other:'./external.mjs'}},root,c.signal);
  t.after(()=>registry.close());
  await assert.rejects(registry.call('other.run',{},{}),/workspace/);
  const pending=registry.call('shop.wait',{},{});
  setTimeout(()=>c.abort(),50);
  await assert.rejects(pending,/abort/i);
});

test('MCP stdio server calls return structured values and error results fail the step', async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'server.mjs'),`
    import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
    import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
    const server=new McpServer({name:'fixture',version:'1'});
    server.registerTool('quantity',{},()=>({structuredContent:{count:7},content:[]}));
    server.registerTool('image',{},()=>({content:[{type:'image',data:'eA==',mimeType:'image/png'}]}));
    server.registerTool('private',{},()=>({content:[{type:'text',text:'key value xyzzy'}]}));
    server.registerTool('denied',{},()=>({isError:true,content:[{type:'text',text:'private details'}]}));
    await server.connect(new StdioServerTransport());
  `);
  const registry=createTools({tools:{stock:{mcp:'local',functions:{quantity:{ai:true},image:{ai:true},private:{ai:true},denied:{}}}},mcp:{servers:{local:{command:process.execPath,args:['server.mjs']}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.deepEqual(await registry.call('stock.quantity',{},{}),{count:7});
  const access=registry.aiAccess(['stock.quantity'],{});
  assert.deepEqual(await access.call('stock.quantity',{}),{count:7});
  const unsafe=registry.aiAccess(['stock.image','stock.private'],{},['xyzzy']);
  await assert.rejects(unsafe.call('stock.image',{}),/AI/);
  await assert.rejects(unsafe.call('stock.private',{}),/AI/);
  assert.throws(()=>registry.aiAccess(['stock.denied'],{}),/AI/);
  await assert.rejects(registry.call('stock.denied',{},{}), error=>/stock.denied/.test(error.message)&&!error.message.includes('private details'));
});

test('MCP streamable HTTP sends configured auth and structured arguments',async t=>{
  const server=new McpServer({name:'http',version:'1'});
  let reads=0;
  server.registerResource('stock','stock://books/current',{},async uri=>{
    reads++;
    return {contents:[{uri:uri.href,text:'3 books'}]};
  });
  server.registerResource('wrong','stock://books/wrong',{},async()=>({
    contents:[{uri:'stock://books/other',text:'wrong data'}]
  }));
  server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>({content:[{type:'text',text:word}]}));
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
  await server.connect(transport);
  let deleted=false;
  const listener=createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer fixture'){ res.writeHead(403).end(); return }
    if(req.method==='DELETE') deleted=true;
    void transport.handleRequest(req,res);
  });
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const registry=createTools({tools:{remote:{mcp:'api',functions:{echo:{ai:true},reference:{resource:'stock://books/current',ai:true},
    wrong:{resource:'stock://books/wrong'}}}},mcp:{servers:{api:{
    url:'http://127.0.0.1:'+listener.address().port+'/mcp',headers:{Authorization:'Bearer fixture'}
  }}}},process.cwd(),new AbortController().signal);
  t.after(async()=>{ await registry.close(); await server.close(); listener.close(); listener.closeAllConnections() });
  assert.equal(await registry.call('remote.echo',{word:'abc'},{}),'abc');
  const access=registry.aiAccess(['remote.echo','remote.reference'],{});
  await assert.rejects(access.call('remote.reference',{uri:'stock://books/other'}));
  assert.equal(reads,0);
  assert.equal(await registry.call('remote.reference',{},{}),'3 books');
  assert.equal(await access.call('remote.reference',{}),'3 books');
  assert.equal(await access.call('remote.reference',{}),'3 books');
  assert.equal(reads,2);
  await assert.rejects(registry.call('remote.wrong',{},{}),/MCP tool/);
  assert.throws(()=>registry.aiAccess(['remote.wrong'],{}),/denied/);
  assert.equal(await access.call('remote.echo',{word:'ready'}),'ready');
  await assert.rejects(access.call('remote.echo',{word:'Bearer fixture'}),/AI/);
  await registry.close();
  assert.equal(deleted,true);
});

test('AI access needs an explicit method grant and a per-step request, with no replay on retry',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.mjs'),`
    export const update=({n},ctx)=>({count:++ctx.state.count,id:ctx.user.id,n});
    export function fail(_,ctx){ctx.state.count++; throw Error('private data')}
    export const hidden=()=>true;
  `);
  const registry=createTools({tools:{
    shop:{module:'shop.mjs',functions:{update:{ai:true},fail:{ai:true,parameters:[]},hidden:{ai:false},ignored:{}}},
    other:'shop.mjs'
  }},root,new AbortController().signal);
  t.after(()=>registry.close());
  for(const name of ['shop','*.update','shop.*','shop.hidden','shop.ignored','shop.nope','other.update','shop.toString','shop.constructor']) {
    assert.throws(()=>registry.aiAccess([name],{}),/AI/);
  }
  const state={count:0};
  const context={state,user:{id:5}};
  assert.throws(()=>registry.aiAccess(['shop.update'],context,['shop.update']),/AI/);
  const access=registry.aiAccess(['shop.update','shop.update'],context);
  assert.deepEqual(access.names,['shop.update']);
  access.names.push('shop.fail');
  await assert.rejects(access.call('shop.fail',{}),/AI/);
  assert.equal(state.count,0);
  const a=access.call('shop.update',{n:2,x:1});
  const b=access.call('shop.update',{x:1,n:2});
  const result=await a;
  assert.deepEqual(result,{count:1,id:5,n:2});
  result.id=42;
  assert.deepEqual(await b,{count:1,id:5,n:2});
  assert.equal((await access.call('shop.update',{n:3})).count,2);
  const second=registry.aiAccess(['shop.fail'],context);
  await assert.rejects(second.call('shop.fail',{extra:true}),/AI/);
  assert.equal(state.count,2);
  for(let i=0;i<2;i++) await assert.rejects(second.call('shop.fail',{}),e=>/AI/.test(e.message)&&!e.message.includes('private'));
  assert.equal(state.count,3);
  assert.equal(await registry.call('shop.hidden',{},{}),true);
  await registry.close();
  await assert.rejects(access.call('shop.update',{n:3}),/abort/i);
});

test('AI boundary rejects unsafe data without reading getters, executing invalid calls or leaking errors',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'answer.mjs'),`
    export function read(_,ctx){ctx.state.count++;return ctx.state.value}
  `);
  const registry=createTools({tools:{shop:{module:'answer.mjs',functions:{read:{ai:true}}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  const state={count:0};
  const access=registry.aiAccess(['shop.read'],{state},['private']);
  const denied=e=>/AI/.test(e.message)&&!e.message.includes('private');
  for(const args of [null,[],{input:'private'},JSON.parse('{"__proto__":{}}'),{password:'value'}]) {
    await assert.rejects(access.call('shop.read',args),denied);
  }
  assert.equal(state.count,0);
  let read=false;
  const cyclic={};
  cyclic.self=cyclic;
  await assert.rejects(access.call('shop.read',{text:'x'.repeat(8192)}),RangeError);
  const invalid=[{nested:[{apiKey:'s'}]},'text private','Bearer abc','{"token":"abc"}','https://a.com/?key=abc',
    Buffer.from('blob'),1n,Infinity,undefined,cyclic,{get x(){read=true}},'x'.repeat(100000)];
  for(const [index,value] of invalid.entries()) {
    state.value=value;
    await assert.rejects(access.call('shop.read',{index}),denied);
    await assert.rejects(access.call('shop.read',{index}),denied);
  }
  assert.equal(state.count,invalid.length);
  assert.equal(read,false);
});

test('tool catalog lists approved signatures offline and contacts only a trusted selected MCP server',async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {readFile}=await import('node:fs/promises');
  const root=await workspace(t);
  const cli=(...args)=>promisify(execFile)(process.execPath,[join(process.cwd(),'dist/cli.js'),'project','tools','--json',...args],{cwd:root,timeout:15000});
  await writeFile(join(root,'server.mjs'),`
    import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
    import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
    import {writeFileSync} from 'node:fs';
    import {z} from 'zod';
    writeFileSync('started','yes');
    const server=new McpServer({name:'fixture',version:'1.2.3'});
    server.registerTool('quantity',{description:'never-print-this',inputSchema:{sku:z.string().describe('never-print-this')}},()=>{
      writeFileSync('called','yes');return {content:[]};
    });
    server.registerTool('hidden',{},()=>({content:[]}));
    server.registerResource('reference','stock://books/never-print-this',{},async uri=>{
      writeFileSync('called','yes');return {contents:[{uri:uri.href,text:'3 books'}]};
    });
    await server.connect(new StdioServerTransport());
  `);
  const config={tools:{stock:{mcp:'local',functions:{quantity:{ai:true},missing:{},reference:{resource:'stock://books/never-print-this',ai:true}}},custom:'./never-print-this.mjs'},
    mcp:{servers:{local:{'expected-version':'1.2.3',command:process.execPath,args:['server.mjs'],env:{PRIVATE:'never-print-this'}}}},
    scenarios:{demo:{steps:[{call:'stock.quantity'}]}}};
  await writeFile(join(root,'miniperf.yaml'),JSON.stringify(config));
  const result=await cli();
  assert.equal(JSON.parse(result.stdout).connected,false);
  assert.doesNotMatch(result.stdout,/never-print-this/);
  await assert.rejects(cli('--connect','stock'),/trust-tools/);
  await assert.rejects(cli('--connect','custom','--trust-tools'),/MCP/);
  await assert.rejects(readFile(join(root,'started')),{code:'ENOENT'});
  const mismatch=await cli('--connect','stock','--trust-tools').then(()=>assert.fail(),e=>e);
  assert.equal(mismatch.code,1);
  assert.doesNotMatch(mismatch.stdout+mismatch.stderr,/never-print-this/);
  const {server}=JSON.parse(mismatch.stdout);
  assert.equal(server.version,'1.2.3');
  assert.deepEqual(server.missing,['stock.missing']);
  assert.deepEqual(server.resources,['stock.reference']);
  assert.deepEqual(JSON.parse(result.stdout).tools[1].methods.find(m=>m.name==='stock.reference'),
    {name:'stock.reference',parameters:[],resource:true,ai:true});
  assert.deepEqual(server.methods.map(m=>[m.name,m.allowed,m.ai]),[['stock.hidden',false,false],['stock.quantity',true,true]]);
  assert.deepEqual(server.methods[1].inputs,[{name:'sku',type:'string',required:true}]);
  delete config.tools.stock.functions.missing;
  await writeFile(join(root,'miniperf.yaml'),JSON.stringify(config));
  assert.deepEqual(JSON.parse((await cli('--connect','stock','--trust-tools')).stdout).server.missing,[]);
  assert.equal(await readFile(join(root,'started'),'utf8'),'yes');
  await assert.rejects(readFile(join(root,'called')),{code:'ENOENT'});
});

test('tool catalog follows authenticated HTTP pages once and tears down on repeated cursors',async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {Server}=await import('@modelcontextprotocol/sdk/server/index.js');
  const {ListToolsRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
  const root=await workspace(t);
  for(const mode of ["normal","repeat","echo"]){
    const repeat=mode==="repeat";
    const calls=[];
    const server=new Server({name:'remote',version:'2.3.0'},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,async ({params})=>{
      const second=params?.cursor==='second';
      calls.push(second?'second':'first');
      return {tools:[{name:second?'read':mode==='echo'?'echo-do-not-print':'write',description:'do-not-print',inputSchema:{type:'object',
        properties:{id:{type:'integer',default:99989}}}}],...(!second||repeat?{nextCursor:'second'}:{})};
    });
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
    await server.connect(transport);
    let stopped=false;
    const listener=createServer((req,res)=>{
      if(req.headers.authorization!=='Bearer do-not-print'){res.writeHead(401).end();return;}
      if(req.method==='DELETE') stopped=true;
      void transport.handleRequest(req,res);
    });
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    try{
      const data={scenarios:{demo:{steps:[{call:'shop.read'}]}},tools:{shop:{mcp:'api'}},mcp:{servers:{
        api:{url:'http://127.0.0.1:'+listener.address().port+'/mcp',headers:{Authorization:'Bearer do-not-print'}}
      }}};
      await writeFile(join(root,'miniperf.yaml'),JSON.stringify(data));
      const result=await promisify(execFile)(process.execPath,[join(process.cwd(),'dist/cli.js'),
        'project','tools','--connect','shop','--trust-tools','--json'],{cwd:root,timeout:15000}).catch(e=>e);
      assert.doesNotMatch(result.stdout+result.stderr,/do-not-print|99989|127\.0\.0\.1/);
      if(mode==='echo'){
        assert.equal(result.code,1);
        assert.match(result.stderr,/Cannot inspect tools/);
      }else if(repeat){
        assert.equal(result.code,1);
        assert.match(result.stderr,/MCP discovery failed/);
      }else{
        const {server:remote}=JSON.parse(result.stdout);
        assert.deepEqual(remote.methods.map(m=>[m.name,m.allowed,m.ai]),[['shop.read',true,false],['shop.write',true,false]]);
      }
      assert.equal(stopped,true);
      assert.deepEqual(calls,['first','second']);
    }finally{
      listener.close();
      listener.closeAllConnections();
      await server.close();
    }
  }
});

test('resource declarations require a fixed URI, no parameters and an MCP transport',async()=>{
  const {toolSchema}=await import('../dist/journey/tools.js');
  const spec={resource:'rules://shop/reference'};
  const valid=(item,source={mcp:'local'})=>toolSchema.safeParse({...source,functions:{lookup:item}}).success;
  assert.equal(valid(spec),true);
  assert.equal(valid(spec,{module:'rules.mjs'}),false);
  assert.equal(valid({...spec,parameters:['uri']}),false);
  for(const resource of ['relative','https://user:pass@shop.io/path','stock://a/${id}','stock://a/b?key=x','stock://a/b#item'])
    assert.equal(valid({resource}),false);
});

test('SDK inspects resource aliases without opening the configured MCP server',async()=>{
  const {inspectJourneyTools}=await import('@maxoperf/miniperf');
  const input={scenarios:{demo:{steps:[{call:'shop.rules'}]}},tools:{shop:{mcp:'reference',
    functions:{rules:{resource:'shop://private/guide',ai:true}}}},mcp:{servers:{reference:{
      command:'never-run-this-command','expected-version':'1.2.0'}}}};
  const result=inspectJourneyTools(JSON.stringify(input));
  assert.equal(result.connected,false);
  assert.equal(result.tools[0].expectedVersion,'1.2.0');
  assert.deepEqual(result.tools[0].methods,[{name:'shop.rules',parameters:[],resource:true,ai:true}]);
  assert.doesNotMatch(JSON.stringify(result),/private|guide|never-run/);
});

test('a project MCP tunnel resolves only the selected alias and preserves the exact path',async t=>{
  const {planJourney,runJourney,inspectJourneyTools}=await import('../dist/index.js');
  const root=await workspace(t), file=join(root,'inventory.yaml');
  const yaml=`version: 1
mcp:
  servers:
    stock: {tunnel: warehouse, path: /store/mcp, expected-version: '1'}
    unused: {tunnel: other, path: /mcp}
tools:
  inventory: {mcp: stock, functions: {echo: {ai: true}}}
  extra: {mcp: unused}
scenarios:
  check:
    steps:
      - call: inventory.echo
        with: {word: book}
        save: result
      - assert: {expression: "result === 'book'"}
`;
  await writeFile(file,yaml);
  assert.deepEqual(planJourney(file,{explain:true})[0].tunnels,['warehouse']);
  assert.equal(inspectJourneyTools(yaml).tools.find(v=>v.namespace==='inventory').source,'mcp-tunnel');
  const options={signal:t.signal,trustTools:true,directory:join(root,'out')};
  await assert.rejects(runJourney(file,options),/Missing tunnel warehouse/);
  await writeFile(file,yaml.replace('/store/mcp','//other'));
  let opens=0;
  await assert.rejects(runJourney(file,{...options,tunnels:{warehouse(){opens++}}}),/Invalid MCP tunnel/);
  assert.equal(opens,0);
  await writeFile(file,yaml);
  const server=new McpServer({name:'inventory',version:'1'});
  let calls=0;
  server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>{
    calls++;
    return {content:[{type:'text',text:word}]};
  });
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
  await server.connect(transport);
  const listener=createServer((req,res)=>{
    assert.equal(req.url,'/store/mcp');
    assert.equal(req.headers.authorization,undefined);
    void transport.handleRequest(req,res);
  });
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(async()=>{listener.close();listener.closeAllConnections();await server.close()});
  const warehouse='http://127.0.0.1:'+listener.address().port;
  await runJourney(file,{...options,tunnels:{warehouse}});
  assert.equal(calls,1);
});

test('MCP tunnel declarations cannot redirect the binding or attach credentials',async()=>{
  const {serverSchema}=await import('../dist/journey/tools.js');
  const base={tunnel:'stock',path:'/mcp'};
  assert.ok(serverSchema.safeParse(base).success);
  for(const path of ['//host','/a/../mcp','/./mcp','/%2F','/a?x','/a#x','/\\host','https://other/mcp','/a\n']){
    assert.ok(!serverSchema.safeParse({...base,path}).success,path);
  }
  for(const other of [{url:'https://other'},{headers:{Authorization:'secret'}},{tunnel:'constructor'}])
    assert.ok(!serverSchema.safeParse({...base,...other}).success);
});

test('one tunnel project works through CLI discovery, frozen replay and SDK AI compilation',async t=>{
  const {spawn,execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {readFile}=await import('node:fs/promises');
  const {compileJourney}=await import('../dist/index.js');
  const root=await workspace(t), file=join(root,'shop.yaml');
  const service=spawn(process.execPath,['examples/journey/warehouse-http.mjs'],{env:{...process.env,PORT:'0'},stdio:['ignore','pipe','inherit']});
  t.after(()=>service.kill());
  const [line]=await once(service.stdout,'data',{signal:AbortSignal.timeout(10000)});
  const address=String(line).trim();
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,['dist/cli.js',...args,'--json'],{
    env:{...process.env,STOCK:address},timeout:15000
  })).stdout);
  const yaml=await readFile('examples/journey/mcp-tunnel.yaml','utf8');
  await writeFile(file,yaml);
  const connect=['project','tools',file,'--connect','inventory','--trust-tools'];
  await assert.rejects(cli(...connect),/Missing tunnel stock/);
  const catalog=await cli(...connect,'--tunnel','stock=STOCK');
  assert.deepEqual(catalog.server.resources,['inventory.policy']);
  assert.ok(!JSON.stringify(catalog).includes(address));
  await cli('compile',file);
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const plan=await inspectFrozenPlan(file,t.signal);
  assert.deepEqual(plan.permissions,['tools']);
  assert.deepEqual(plan.executions[0].tunnels,['stock']);
  await assert.rejects(cli('run',file,'--frozen','--tunnel','stock=STOCK'),/trust-tools/);
  const result=await cli('run',file,'--frozen','--trust-tools','--tunnel','stock=STOCK','--output',join(root,'out'));
  assert.equal(result.completed,1);
  const source=join(root,'compiler.yaml');
  await writeFile(source,yaml.split('    steps:')[0]+'    steps:\n      - ai: {instruction: Check book availability, tools: [inventory.policy]}\n');
  let calls=0;
  const compiler={async compile(_,access){
    assert.equal(await access.call('inventory.policy',{}),'Reserve only books in stock.');
    calls++;
    return [{assertText:{css:'h1',expected:'Books'}}];
  }};
  await compileJourney(source,{compileProvider:compiler,trustTools:true,signal:t.signal,tunnels:{stock:address}});
  assert.equal(calls,1);
  assert.ok(!(await readFile(join(root,'compiler.lock.yaml'),'utf8')).includes(address));
});

test('tunneled MCP refuses redirects even on the same origin',async t=>{
  const paths=[];
  const listener=createServer((req,res)=>{
    paths.push(req.url);
    if(req.url==='/mcp')res.writeHead(307,{Location:'/other'}).end();
    else res.writeHead(404).end();
  });
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const registry=createTools({mcp:{servers:{api:{tunnel:'stock',path:'/mcp'}}}},
    process.cwd(),t.signal,{stock:'http://127.0.0.1:'+listener.address().port});
  t.after(async()=>{listener.close();listener.closeAllConnections();await registry.close()});
  await assert.rejects(registry.discover('api',3000));
  assert.deepEqual(paths,['/mcp']);
});
