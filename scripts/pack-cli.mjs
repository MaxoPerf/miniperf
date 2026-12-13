// Keep the scoped library and the unscoped CLI on the same built files.
// The SDK ships inside the CLI, so first install needs no private registry.
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {x} from 'tar';

const root=fileURLToPath(new URL('../',import.meta.url));
const out=resolve(root,'release');
mkdirSync(out,{recursive:true});
const tmp=mkdtempSync(join(out,'.pack-'));
const read=dir=>JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
function pack(cwd,dest){
  const [result]=JSON.parse(execFileSync(process.execPath,[process.env.npm_execpath,'pack','--ignore-scripts','--workspaces=false','--json','--pack-destination',dest],{cwd,encoding:'utf8',maxBuffer:32*1024*1024}));
  return join(dest,result.filename);
}
try {
  const stage=join(tmp,'cli');
  const sdk=join(stage,'node_modules/@maxoperf/miniperf-sdk');
  mkdirSync(sdk,{recursive:true});
  for(const [dir,cwd] of [[root,stage],[join(root,'packages/sdk'),sdk]]){
    await x({file:pack(dir,tmp),cwd,strip:1,strict:true});
  }
  const pkg=read(stage);
  const local=read(sdk);
  if(pkg.dependencies[local.name]!==local.version) throw Error('SDK version mismatch');
  // npm considers the entire SDK dependency tree bundled. Copy its locked
  // production dependencies too, or npm can silently omit shared modules.
  const copied=new Set();
  function includeDependencies(dir){
    for(const name of Object.keys(read(dir).dependencies??{})){
      const source=join(root,'node_modules',name);
      if(copied.has(name)) continue;
      copied.add(name);
      cpSync(source,join(stage,'node_modules',name),{recursive:true});
      includeDependencies(source);
    }
  }
  includeDependencies(sdk);
  if(pkg.name!=='@maxoperf/miniperf') throw Error('Unexpected package scope');
  pkg.bundleDependencies=[local.name];
  pkg.publishConfig={access:'public',registry:'https://registry.npmjs.org/'};
  for(const field of ['workspaces','scripts','devDependencies']) delete pkg[field];
  for(const name of [pkg.name,'miniperf']){
    writeFileSync(join(stage,'package.json'),JSON.stringify({...pkg,name},null,2)+'\n');
    console.log(pack(stage,out));
  }
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
