// tier: e2e
// A live native JMeter run and the offline import of the JTL it wrote report the same requests (TASK-1956 AC7).
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';

const cli=resolve('dist/cli.js');
for(const [format,captureErrorBodies] of [['jmeter-csv',false],['jmeter-xml',true]])
  test('the JTL of a live native JMeter run imports as '+format+' with the live outcomes, labels and codes',
    {skip:!process.env.MINIPERF_JMETER_PATH && 'requires native JMeter',timeout:150000},async t=>{
    const dir=await realpath(await mkdtemp(join(tmpdir(),'jmeter-parity-')));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const server=createServer((req,res)=>{res.writeHead(req.url==='/unavailable'?503:200);res.end('books');});
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(()=>{server.closeAllConnections();server.close();});
    const url='http://127.0.0.1:'+server.address().port;
    async function run(name,execution,scenario){
      const out=join(dir,name),config=join(dir,name+'.json');
      await writeFile(config,JSON.stringify({settings:{artifactsDir:out,captureErrorBodies},
        execution:[{scenario:'books',...execution}],scenarios:{books:scenario}}));
      await promisify(execFile)(process.execPath,[cli,'-n',config],{cwd:dir,timeout:90000});
      const totals={};
      for(const line of (await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n')){
        const row=JSON.parse(line);
        const sum=totals[[row.label,row.sample_kind,row.outcome].join(' ')]??={count:0,fail:0,codes:{}};
        sum.count+=row.count;sum.fail+=row.fail;
        for(const [code,count] of Object.entries(row.rc??{}))sum.codes[code]=(sum.codes[code]??0)+count;
      }
      return totals;
    }
    const live=await run('live',{executor:'jmeter',iterations:2},{requests:[url+'/ok',url+'/unavailable']});
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    assert.ok(Object.values(live).some(sum=>sum.fail),JSON.stringify(live));
    const jtl=(await readdir(join(dir,'live'),{recursive:true})).find(file=>file.endsWith('samples.jtl'));
    assert.ok(jtl);
    assert.equal((await readFile(join(dir,'live',jtl),'utf8')).startsWith('<?xml'),format==='jmeter-xml');
    assert.deepEqual(await run('saved',{executor:'external-results-loader','data-file':join('live',jtl),'data-format':format},{}),live);
  });
