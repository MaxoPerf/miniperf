// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {packagesWithoutLicense} from '../scripts/ci/image-licenses.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));

test('a package needs its own license file or a shipped text for its exact version',t=>{
  const work=mkdtempSync(join(tmpdir(),'image-licenses-'));
  t.after(()=>rmSync(work,{recursive:true,force:true}));
  const write=(path,body)=>{mkdirSync(dirname(join(work,path)),{recursive:true});writeFileSync(join(work,path),body);};
  const pkg=(path,name,version)=>write(path+'/package.json',JSON.stringify({name,version}));
  pkg('modules/own','own','1.0.0'); write('modules/own/LICENSE','terms');
  pkg('modules/@scope/shipped','@scope/shipped','2.0.0'); write('texts/@scope+shipped@2.0.0.LICENSE','terms');
  pkg('modules/own/node_modules/nested','nested','3.0.0');
  pkg('modules/stale','stale','2.0.0'); write('texts/stale@1.0.0.LICENSE','terms');
  pkg('modules/empty','empty','1.0.0'); write('texts/empty@1.0.0.LICENSE','');
  assert.deepEqual(packagesWithoutLicense([join(work,'modules')],join(work,'texts')),
    ['empty@1.0.0','nested@3.0.0','stale@2.0.0']);
});

test('the standalone image ships both license directories and its qualification checks them',()=>{
  const dockerfile=readFileSync(join(root,'Dockerfile'),'utf8');
  assert.match(dockerfile,/^COPY third-party-licenses image-licenses \/opt\/licenses\/third-party\/$/m);
  const ignore=readFileSync(join(root,'.dockerignore'),'utf8');
  assert.match(ignore,/^!image-licenses\/\*\*$/m);
  const texts=readdirSync(join(root,'image-licenses'));
  assert.ok(texts.length);
  for(const file of texts) assert.ok(statSync(join(root,'image-licenses',file)).size>0,file);
  assert.match(readFileSync(join(root,'scripts/ci/qualify-standalone.py'),'utf8'),/image-licenses\.mjs/);
});
