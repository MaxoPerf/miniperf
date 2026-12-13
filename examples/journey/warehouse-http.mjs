import {createMcpExpressApp} from '@modelcontextprotocol/sdk/server/express.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';

// Local fixture with one read-only resource. Each POST is independent.
const app=createMcpExpressApp();
app.post('/mcp',async(req,res)=>{
  const server=new McpServer({name:'warehouse',version:'1.0.0'});
  server.registerResource('stock-policy','warehouse://books/policy',{},async uri=>({
    contents:[{uri:uri.href,mimeType:'text/plain',text:'Reserve only books in stock.'}],
  }));
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
  res.on('close',()=>server.close());
  await server.connect(transport);
  await transport.handleRequest(req,res,req.body);
});
app.all('/mcp',(_req,res)=>res.sendStatus(405));
const listener=app.listen(Number(process.env.PORT??41419),'127.0.0.1',()=>{
  console.log('http://127.0.0.1:'+listener.address().port);
});
