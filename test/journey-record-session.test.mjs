// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'yaml';
import {recordCommand} from '../dist/journey/record.js';
import {parseProject} from '../dist/journey/project.js';
import {inferVersion} from '../dist/schemas/index.js';

async function setup(t,name,input) {
  const dir=await mkdtemp(join(process.cwd(),'.recordsession-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,name),typeof input==='string'?input:JSON.stringify(input));
  return dir;
}
const css=css=>({css});

test('record --from session saves the steps a live recording of the same events saves',async t=>{
  const dir=await setup(t,'s.json',{url:'https://shop.example.com/',events:[
    {kind:'click',target:css('#go'),intent:{summary:'Open the cart',role:'button',label:'Cart'}},
    {kind:'type',target:css('#q'),value:'a'},{kind:'type',target:css('#q'),value:'ab'},
    {kind:'type',target:css('#pw'),secret:'PASSWORD'},{kind:'type',target:css('#pw'),secret:'PASSWORD'},
    {kind:'type',target:css('#note'),value:'cost ${HOME}'},
    {kind:'select',target:css('#s'),values:['x']},{kind:'select',target:css('#s'),values:['x','y']},
    {kind:'click',target:css('#d')},{kind:'click',target:css('#d')},{kind:'doubleClick',target:css('#d')},
    {kind:'press',target:css('#q'),key:'Enter'},
    {kind:'upload',target:css('#f'),count:2},
    {kind:'click',target:{testId:'pick'}},{kind:'upload',target:{testId:'pick'},count:1,chooser:true},
    {kind:'click',target:css('#del')},{kind:'dialog',target:css('#del'),mode:'accept',value:'yes'}
  ]});
  const out=join(dir,'s.yaml');
  assert.equal(await recordCommand(['--from','session',join(dir,'s.json'),'--output',out]),0);
  const text=await readFile(out,'utf8');
  const {steps}=parse(text).scenarios.recorded;
  assert.deepEqual(steps,[
    {go:'https://shop.example.com/'},
    {click:{css:'#go'},intent:{summary:'Open the cart',role:'button',label:'Cart'}},
    {type:{css:'#q',value:'ab'}},
    {type:{css:'#pw',value:'${secret.PASSWORD_1}'}},
    {type:{css:'#note',value:'cost $${HOME}'}},
    {select:{css:'#s',value:['x','y']}},
    {doubleClick:{css:'#d'}},
    {press:{css:'#q',key:'Enter'}},
    {upload:{css:'#f',files:['${secret.UPLOAD_FILE_2}','${secret.UPLOAD_FILE_3}']}},
    {upload:{testId:'pick',chooser:true,files:['${secret.UPLOAD_FILE_4}']}},
    {dialog:{mode:'accept',prompt:'yes'}},{click:{css:'#del'}}
  ]);
  parseProject(text,out);
  assert.equal(inferVersion('journey-project',parse(text)),'1.29.0');
});

test('record --from session rejects invalid files, unknown fields and a bad start url',async t=>{
  const dir=await setup(t,'bad.json','nope');
  const run=(file)=>recordCommand(['--from','session',join(dir,file),'--output',join(dir,'o.yaml')]);
  await assert.rejects(run('bad.json'),/not a session file/i);
  await writeFile(join(dir,'u.json'),JSON.stringify({url:'ftp://x/',events:[{kind:'click',target:css('#a')}]}));
  await assert.rejects(run('u.json'),/http\(s\)/);
  await writeFile(join(dir,'e.json'),JSON.stringify({url:'https://x/',events:[{kind:'click',target:css('#a'),extra:1}]}));
  await assert.rejects(run('e.json'),/not a session file/i);
});
