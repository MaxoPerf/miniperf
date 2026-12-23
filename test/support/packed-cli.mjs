// Packs this checkout the way a release does, installs the archive into a new folder and runs it from there.
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {rmSync} from 'node:fs';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {packCli} from '../../scripts/cli-archive.mjs';

const exec=promisify(execFile);

/** One install per test file. `remove` runs from `after`, and again when the process ends early. */
export async function installPackedCli() {
  // A full installed dependency tree is too large for a memory-backed /tmp.
  const scratch=process.env.MINIPERF_QUAL_TMP??(tmpdir()==='/tmp'?homedir():tmpdir());
  const root=await mkdtemp(join(scratch,'.packed-cli-'));
  const remove=()=>rmSync(root,{recursive:true,force:true});
  process.once('exit',remove);
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{remove();process.kill(process.pid,signal);});
  const [archive]=(await packCli(root)).archives;
  await writeFile(join(root,'package.json'),'{"name":"packed-consumer","private":true}');
  await exec('npm',['install',archive,'--prefer-offline','--ignore-scripts','--no-audit','--no-fund'],{cwd:root,timeout:90000});
  const installed=join(root,'node_modules','@maxoperf','miniperf','dist');
  return {
    root,dist:installed,remove,
    /** Nothing from this account reaches the run: no saved secrets, settings or provider credentials. */
    run:(args,{cwd,env={}}={})=>exec(process.execPath,[join(installed,'cli.js'),...args],
      {cwd,timeout:30000,env:{PATH:process.env.PATH,HOME:root,...env}}),
  };
}

/**
 * Logs each request as lines of request line, headers as sent, an empty line and the body.
 * `respond(request,index)` returns {status,headers,body}.
 */
export async function startLoggingServer(respond=()=>({})) {
  const requests=[];
  const server=createServer((req,res)=>{
    const chunks=[];
    req.on('data',chunk=>chunks.push(chunk));
    req.on('end',()=>{
      const head=req.rawHeaders.flatMap((item,i,all)=>i%2?[]:[item+': '+all[i+1]]);
      requests.push([req.method+' '+req.url+' HTTP/1.1',...head,'',Buffer.concat(chunks).toString('latin1')]);
      const {status=200,headers={},body='ok'}=respond(req,requests.length-1);
      res.writeHead(status,headers).end(body);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  return {
    url:'http://127.0.0.1:'+port,
    /** The log in the form of the golden record. */
    log:()=>requests.map(lines=>['A',...lines.map(line=>line.replaceAll(':'+port,':{A}'))]),
    close(){server.closeAllConnections();server.close();},
  };
}
