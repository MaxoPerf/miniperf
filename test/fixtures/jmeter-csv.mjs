import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export async function csvFixture(root) {
  const config = join(root,'project');
  const files = join(root,'shared inputs');
  await Promise.all([mkdir(config),mkdir(files)]);
  await Promise.all([
    writeFile(join(files,'orders.csv'),'sku;description\nblue;"two;words"\ngreen;"q""uote"\nred;last\n'),
    writeFile(join(root,'stock.tsv'),'blue\tfirst\ngreen\nred\tthird\n'),
    writeFile(join(config,'stock.tsv'),'wrong\tshadowed\n'),
    writeFile(join(files,'random.csv'),'sku,description\nred,one\nblue,two\ngreen,three\n'),
    writeFile(join(files,'tags.csv'),'tag\n"first"\nsecond\n'),
    writeFile(join(files,'bad.csv'),'sku,description\nblue,good\ngreen,"unterminated\n'),
    writeFile(join(files,'header-only.csv'),'sku,description\n'),
    writeFile(join(files,'invalid.csv'),Buffer.from([0xff,0xff])),
  ]);
  const seen = [];
  const server = createServer(async (req,res)=>{
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    seen.push([req.method,req.url,req.headers['x-worker'] ?? '',Buffer.concat(chunks).toString()]);
    if (req.url==='/input.csv') res.end('sku,description\nblue,first\ngreen,second\n');
    else res.end('ok');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const post=phase=>({method:'POST',url:'/'+phase+'/${sku}',label:phase,headers:{'X-Worker':'${__threadNum}'},body:'${description}'});
  function scenario(mode) {
    const source = ['finite','functional','multi'].includes(mode) ? {'path':'orders.csv',quoted:true,...(mode==='finite' && {loop:false})} :
      mode==='random' ? {path:'random.csv','random-order':true,loop:false} :
      mode==='short' ? {path:'stock.tsv',delimiter:'tab','variable-names':'sku,description'} :
      mode==='malformed' ? {path:'bad.csv',delimiter:',',quoted:true,loop:false} :
      mode==='dynamic' ? {path:'${csv_path}',delimiter:'\\t','variable-names':'sku,description',loop:false} :
      {path:base+'/input.csv',loop:false};
    const scenarios={orders:{'default-address':base,'data-sources':[source],
      ...(mode==='dynamic' && {variables:{csv_path:join(root,'stock.tsv')}}),
      requests:[post('first'),{'include-scenario':'complete'}]},complete:{'default-address':base,requests:[post('second')]}};
    if (mode==='multi') {
      scenarios.orders['data-sources'].push({path:'tags.csv',loop:false});
      scenarios.orders.requests[0].body = '${description}--${tag}';
      scenarios.complete.requests[0].body = '${description}--${tag}';
    }
    if (mode==='included') {
      delete scenarios.orders['data-sources'];
      scenarios.orders.requests=[{'include-scenario':'complete'}];
      scenarios.complete['data-sources']=[source]; scenarios.complete.requests=[post('first'),post('second')];
    }
    return scenarios;
  }
  return {config,files,base,seen,scenario,close:()=>new Promise(resolve=>server.close(resolve))};
}
