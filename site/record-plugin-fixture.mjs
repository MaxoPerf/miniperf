// Recorder fixture for the `miniperf plugin` clips: a signed plugin tarball, a trusted key, a registry index and
// npm registry metadata, all written to the current folder and served by `python3 -m http.server 8789`.
import {mkdirSync,writeFileSync} from 'node:fs';
import {generateKeyPairSync,sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {pluginDigest,pluginSignatureFile} from '../dist/plugin-trust.js';

const name='checkout-asserts',version='0.1.0',base='http://127.0.0.1:8789';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
writeFileSync('key.pem',publicKey.export({type:'spki',format:'pem'}));
const src=resolve('plugin-src/package');mkdirSync(src,{recursive:true});
writeFileSync(join(src,'package.json'),JSON.stringify({name,version,main:'index.js',keywords:['miniperf-plugin'],
  miniperfPlugin:{capabilities:['results:read'],optionalCapabilities:[],kinds:['hooks']}}));
writeFileSync(join(src,'index.js'),'export default {};\n');
writeFileSync(join(src,pluginSignatureFile),JSON.stringify({signature:sign(null,await pluginDigest(src),privateKey).toString('base64')}));
const tgz=JSON.parse(execFileSync('npm',['pack','--json','--ignore-scripts','--pack-destination','.'],{cwd:src,encoding:'utf8'}))[0].filename;
execFileSync('mv',[join(src,tgz),tgz]);
writeFileSync(name,JSON.stringify({name,'dist-tags':{latest:version},versions:{[version]:{name,version,dist:{tarball:`${base}/${tgz}`}}}}));
writeFileSync('index.json',JSON.stringify({schemaVersion:'1.0.0',generated:'2026-12-20T00:00:00Z',plugins:[
  {name,package:name,publisher:'acme',summary:'Assertion hooks for checkout funnels.',kinds:['hooks'],capabilities:['results:read'],compatible:'*',deprecated:false}]}));
writeFileSync('package.json','{"name":"shop-tests","version":"1.0.0","private":true}');
