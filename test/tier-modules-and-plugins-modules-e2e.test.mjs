// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {chmod,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';

const posix=process.platform==='win32'&&'needs POSIX shell commands';
/** Runs a small imported workload with this configuration. */
async function run(t,config,{files={},args=['-n']}={}) {
  const dir=await mkdtemp(join(tmpdir(),'module-run-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'data.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,25,cart,200,OK,true\n');
  for(const [name,text] of Object.entries(files)) {
    await mkdir(dirname(join(dir,name)),{recursive:true});
    await writeFile(join(dir,name),text);
    await chmod(join(dir,name),0o755);
  }
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},execution:[{executor:'external-results-loader','data-file':'data.jtl'}],...config}));
  const {code,text}=await new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),...args,'run.json'],
    {cwd:dir,timeout:45000,env:{...process.env,HOME:dir,DISPLAY:''}},(error,stdout,stderr)=>done({code:error?error.code:0,text:stdout+stderr})));
  return {code,text,read:name=>readFile(join(dir,name),'utf8').then(value=>value.trim(),()=>undefined)};
}

// feature: modules/screenshoter modules/capturehar
test('a local run with a hosted capture service warns and measures as usual, a hosted one is refused',async t=>{
  const services=['screenshoter','capturehar'];
  const local=await run(t,{services});
  assert.equal(local.code,0,local.text);
  assert.match(local.text,/Completed · 1 samples/);
  // A provider that runs the workload elsewhere.
  const files={'package.json':'{}','node_modules/farm/package.json':'{"name":"farm","version":"1.0.0","type":"module","exports":"./index.js"}',
    'node_modules/farm/index.js':`export default {manifest:{id:'farm',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
      contributions:{provisioners:{remote:{create:()=>({check:()=>true})}}}};`};
  for(const name of services) {
    assert.match(local.text,new RegExp(`WARNING: ${name} requires hosted capture; no capture was produced`));
    const hosted=await run(t,{settings:{plugins:['farm']},provisioning:'farm:remote',services:[name]},{files,args:['-n','--allow-unsigned-plugin']});
    assert.equal(hosted.code,1,hosted.text);
    assert.match(hosted.text,new RegExp('Hosted capture is unavailable for '+name));
  }
});

const display=spawnSync('Xvfb',['-help']).error||spawnSync('xdpyinfo',['-version']).error;
// feature: modules/virtual-display
test('virtual-display gives the commands of a run a screen of the chosen size',{skip:display&&'needs Xvfb and xdpyinfo'},async t=>{
  const shell={module:'shellexec',startup:'xdpyinfo > during.txt; echo "$DISPLAY" > name.txt'};
  const shown=await run(t,{services:[{module:'virtual-display',width:800,height:600},shell]});
  assert.equal(shown.code,0,shown.text);
  assert.match(await shown.read('name.txt'),/^:\d+$/);
  assert.match(await shown.read('during.txt'),/dimensions: +800x600 pixels/);
  // The run stopped the server that it started.
  assert.notEqual(spawnSync('xdpyinfo',['-display',await shown.read('name.txt')]).status,0);

  const without=await run(t,{services:[{...shell,startup:'echo "[$DISPLAY]" > name.txt'}]});
  assert.equal(await without.read('name.txt'),'[]',without.text);
  const missing=await run(t,{modules:{'virtual-display':{path:'./no-xvfb'}},services:['virtual-display',shell]});
  assert.equal(missing.code,1,missing.text);
  assert.match(missing.text,/Xvfb failed/);
  assert.equal(await missing.read('name.txt'),undefined);
});

// feature: modules/appium
test('appium runs its server during the workload and fails the run when it cannot start',{skip:posix},async t=>{
  const probe=createServer();
  await new Promise(done=>probe.listen(0,'127.0.0.1',done));
  const {port}=probe.address();
  await new Promise(done=>probe.close(done));
  // Stands in for the listener of Appium 1.x: the same arguments, announcement and status route.
  const files={appium:`#!${process.execPath}
const arg=name=>process.argv[process.argv.indexOf(name)+1];
require('node:http').createServer((req,res)=>res.end(JSON.stringify({status:0,value:{build:{version:'1.22.3'},path:req.url}})))
  .listen(Number(arg('--port')),arg('--address'),()=>console.log('Appium REST http interface listener started on '+arg('--address')+':'+arg('--port')));`,
  broken:'#!/bin/sh\necho "no driver" >&2\nexit 4\n',
  'ask.mjs':`const url='http://127.0.0.1:${port}/wd/hub/status';console.log(await fetch(url).then(reply=>reply.text(),()=>'closed'));`};
  const ask=`"${process.execPath}" ask.mjs`;
  const services=['appium',{module:'shellexec',startup:ask+' > during.txt','post-process':ask+' > after.txt'}];
  const started=await run(t,{modules:{appium:{path:'./appium',port}},services},{files});
  assert.equal(started.code,0,started.text);
  assert.equal(JSON.parse(await started.read('during.txt')).value.path,'/wd/hub/status');
  assert.equal(await started.read('after.txt'),'closed');
  const broken=await run(t,{modules:{appium:{path:'./broken',port}},services},{files});
  assert.equal(broken.code,1,broken.text);
  assert.match(broken.text,/Appium exited 4: no driver/);
  assert.equal(await broken.read('during.txt'),undefined);
});

// feature: modules/local
test('local runs entries side by side, or one after another when a setting or flag says so',{skip:posix},async t=>{
  const files={'job.sh':'#!/bin/sh\necho "+$1" >> order.txt\nsleep 0.5\necho "-$1" >> order.txt\n'};
  const execution=['a','b'].map(name=>({executor:'external',cmdline:'./job.sh '+name,iterations:1}));
  // The flag is an alias of the default configuration, which -n leaves out.
  const order=async(local,...args)=>{
    const result=await run(t,{modules:{local},execution},{files,args});
    assert.equal(result.code,0,result.text);
    return (await result.read('order.txt'))?.replaceAll('\n','');
  };
  assert.match(await order({}),/^\+[ab]\+[ab]-[ab]-[ab]$/);
  assert.equal(await order({capacity:1}),'+a-a+b-b');
  assert.equal(await order({},'-sequential'),'+a-a+b-b');
  const wrong=await run(t,{modules:{local:{capacity:1.5}}});
  assert.equal(wrong.code,1,wrong.text);
  assert.match(wrong.text,/Local execution capacity must be a positive whole number/);
});
