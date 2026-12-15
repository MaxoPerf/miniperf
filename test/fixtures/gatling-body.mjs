import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function bodyFixture(root) {
  const configDir = join(root,'project');
  const extraDir = join(root,'shared inputs');
  await Promise.all([mkdir(configDir),mkdir(extraDir)]);
  await writeFile(join(extraDir,'payload.txt'),'café ${sku}\r\nnext\rtemplate=${not_a_session_key}\n','utf8');
  await writeFile(join(root,'priority.txt'),'current directory');
  await writeFile(join(configDir,'priority.txt'),'config directory');
  await writeFile(join(configDir,'bom.txt'),'\uFEFFsnowman ☃\r\n');
  await writeFile(join(extraDir,'bad.txt'),Buffer.from([0xff,0xff]));
  const seen = [];
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push([req.method,req.url,Buffer.concat(chunks).toString('utf8')]);
    if (req.url === '/body-template') res.end('from URL: ${sku}\r\nline two');
    else if (req.url === '/not-found') { res.writeHead(404); res.end(); }
    else if (req.url === '/seed') { res.setHeader('content-type','application/json'); res.end('{"sku":"blue"}'); }
    else res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url,bodyFile,overrides={}) => ({url,method:'POST','body-file':bodyFile,...overrides});
  const scenarios = {
    journey:{'default-address':base,requests:[
      {url:'/seed', 'extract-jsonpath':{sku:{jsonpath:'sku',default:'missing'}}},
      {'include-scenario':'submit'},
    ]},
    submit:{requests:[
      post('/file','payload.txt'),
      post('/cwd','priority.txt'),
      post('/absolute',join(configDir,'bom.txt')),
      post('/inline',base+'/unused-input',{body:'kept'}),
      post('/empty', 'payload.txt',{body:{}}),
      post('/url',base+'/body-template'),
    ]},
    unused:{requests:[post('/unused','missing-file')]},
  };
  return {configDir,extraDir,base,seen,scenarios,close:()=>new Promise(resolve=>server.close(resolve))};
}

export const expectedBodies = [
  ['GET','/body-template',''],['GET','/seed',''],
  ['POST','/file','café blue\nnext\ntemplate=${not_a_session_key}\n'],['POST','/cwd','current directory'],
  ['POST','/absolute','\uFEFFsnowman ☃\n'],['POST','/inline','kept'],
  ['POST','/empty','café blue\nnext\ntemplate=${not_a_session_key}\n'],['POST','/url','from URL: blue\nline two'],
];

export const referenceBodies = [
  ['GET','/seed',''],['POST','/file',''],['POST','/cwd',''],['POST','/absolute',''],
  ['POST','/inline','kept'],['POST','/empty',''],['POST','/url',''],
];
