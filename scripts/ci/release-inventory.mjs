// Run from the repository root after pack:cli. Only local npm cache reads.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {licenseTexts,releaseBom} from './release-bom.mjs';

const read=file=>JSON.parse(readFileSync(file,'utf8'));
const out=resolve('release');
const tmp=mkdtempSync(join(out,'.inventory-'));
try{
  const cwd=join(tmp,'runtime');
  execFileSync(process.execPath,['scripts/locked-runtime.mjs',cwd],{stdio:'inherit'});
  const receipt=read(join(cwd,'runtime.json'));
  const {name,version}=read('package.json');
  const record=receipt.packages[name];
  assert.equal(record.version,version);
  const digest=createHash('sha256').update(readFileSync(join(out,record.file))).digest('hex');
  assert.equal(digest,record.sha256,'Packaged CLI differs from the offline installation');
  const installed=read(join(cwd,'node_modules/.package-lock.json')).packages;
  const raw=JSON.parse(execFileSync('npm',['sbom','--sbom-format=cyclonedx','--offline','--omit=dev','--ignore-scripts'],
    {cwd,encoding:'utf8',maxBuffer:16*1024*1024}));
  const bom=releaseBom(raw,installed,digest);
  const text=JSON.stringify(bom,null,2)+'\n';
  assert.ok(!text.includes(cwd)&&!text.includes('file:/'),'Inventory contains a local path');
  const notes=[name+'@'+version,'Archive SHA-256 '+digest,'Source lock SHA-256 '+receipt.sourceLockSha256];
  // Read from the installed archive, so a tarball without these texts fails here.
  const vendored=join(cwd,'node_modules',name,'third-party-licenses');
  for(const path of Object.keys(installed).sort()){
    const dir=join(cwd,path);
    const pkg=read(join(dir,'package.json'));
    notes.push('',path+'@'+pkg.version+' ('+pkg.license+')',...licenseTexts(dir,pkg,vendored));
  }
  writeFileSync(join(out,'runtime.cdx.json'),text);
  writeFileSync(join(out,'runtime-notices.txt'),notes.join('\n')+'\n');
  console.log('Verified',Object.keys(installed).length,'installations and',bom.components.length+1,'components for',digest);
}finally{rmSync(tmp,{recursive:true,force:true});}
