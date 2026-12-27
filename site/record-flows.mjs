// Rebuild the Lab's store journeys from the reviewed examples and their recorded locks.
//   node site/record-flows.mjs [name ...]      (needs dist/, Chrome and, for sign-in, SHOPPER_EMAIL and SHOPPER_PASSWORD)
// Each example is compiled once with a real agent into site/assets/flows/<name>.lock.yaml. This script expands
// the lock into the pinned project shown in the Lab, replays the very same actions in Chrome against the public
// demo store with a screenshot after each scene, and writes site/assets/flows/<name>.json plus shop/<name>-N.jpg.
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parse,stringify} from 'yaml';

const root=new URL('../',import.meta.url).pathname;
const SIGN_IN_SECRETS=['SHOPPER_EMAIL','SHOPPER_PASSWORD'];
// `after` is the index of the flattened action (the go step is 0) that ends the scene.
const FLOWS={
  'sign-in':{noun:'sign-in',intent:'Sign in and out of an existing account',steps:['Sign in','Details','Signed in','Signed out'],replayNote:'Run one command at a time from the directory containing examples/. Confirm that both stored names list only the sign-in project.',scenes:[
    {after:0,title:'Open the sign-in page',detail:'Start on the empty sign-in form.'},
    {after:2,title:'Fill in the account',detail:'Both values come from named secrets and never reach the saved plan.'},
    {after:4,title:'Signed in',detail:'Submit the form and wait for the Logout button.'},
    {after:5,title:'Signed out',detail:'Click Logout to return to the guest header.'}]},
  browse:{noun:'browse',intent:'Browse Books and open the first product',steps:['Catalog','Books','Count','Product'],scenes:[
    {after:0,title:'Open the catalog',detail:'Start on the full product list.'},
    {after:2,title:'Choose Books',detail:'Pick the Books category and check the heading.'},
    {after:3,title:'Count the products',detail:'A live check looks for at least 6 products on screen.'},
    {after:5,title:'Open the first product',detail:'Open the first book and check its title.'}]}
};

const flat=lock=>lock.flatMap(step=>step.actions);
// Lines that start an action, as the Lab counts them.
const actionLine=/^\s*- (?:go|storeText):|^            - (?!file:)\w+:|^\s*mode: runtime$/;

export function replayCommands(name){
  const file=`examples/api/journey/${name}.yaml`;
  const setup=name==='sign-in'?[
    '# MiniPerf 0.1.1 or later. Run each command separately.',
    '# Use a demo account. Stop if either name already exists.',
    'miniperf secret list',
    ...SIGN_IN_SECRETS.map(key=>`miniperf secret set ${key} --for ${file}`),
    'miniperf secret list',
  ]:[];
  return [...setup,`miniperf compile ${file}`,'# Review the lock before replay.',`miniperf run ${file} --frozen`].join('\n');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  for(const name of process.argv.length>2?process.argv.slice(2):Object.keys(FLOWS))recordFlow(name);
}

function recordFlow(name){
  const flow=FLOWS[name],work=mkdtempSync(join(process.env.TMPDIR??tmpdir(),'flow-'));
  try{
    const source=readFileSync(root+`examples/api/journey/${name}.yaml`,'utf8');
    const lock=parse(readFileSync(root+`site/assets/flows/${name}.lock.yaml`,'utf8')).scenarios[name].steps;
    const project=parse(source),scenario=project.scenarios[name];
    // Pin each AI instruction to its recorded actions.
    const pinned=structuredClone(project);
    const steps=scenario.steps.map(step=>{
      const sentence=typeof step==='string'?step:step.ai;
      if(!sentence)return step;
      const ai=typeof sentence==='string'?{instruction:sentence}:{...sentence};
      if(ai.mode==='runtime')return {ai};
      const entry=lock.find(item=>item.id===`steps[${scenario.steps.indexOf(step)}]`);
      return {ai:{...ai,compiled:entry.actions}};
    });
    pinned.scenarios[name].steps=steps;
    const compiled=stringify(pinned,{lineWidth:0});
    // One entry per line the Lab highlights; a live AI check is `{runtime:true}` and has no browser action.
    const actions=scenario.steps.flatMap((step,i)=>step.go?[{go:step.go}]:step.ai?.mode==='runtime'?[{runtime:true}]:
      lock.find(item=>item.id===`steps[${i}]`).actions);
    const lines=compiled.split('\n'),starts=lines.flatMap((line,i)=>actionLine.test(line)?[i+1]:[]);
    if(starts.length!==actions.length)throw Error(name+': '+starts.length+' action lines for '+actions.length+' actions');
    // Replay the pinned actions as native steps with one screenshot per scene.
    const capture=structuredClone(project);
    capture.browser={name:'chrome',timeout:'15s',viewport:{width:1280,height:800},...project.browser};
    delete capture.scenarios[name].directives;
    capture.scenarios[name].steps=actions.flatMap((action,i)=>[...action.runtime?[]:[action],
      ...flow.scenes.flatMap((item,scene)=>item.after===i?[{pauseFor:'2s'},{screenshot:`${name}-${scene+1}.png`}]:[])]);
    writeFileSync(join(work,'capture.yaml'),stringify(capture));
    execFileSync('node',[root+'dist/cli.js','run',join(work,'capture.yaml'),'--plain','--trust-tools','--output',join(work,'out'),...(name==='sign-in'?SIGN_IN_SECRETS.flatMap(key=>['--secret',key]):[])],
      {stdio:['ignore','ignore','inherit'],env:{...process.env,MAXOPERF_API_KEY:undefined}});
    const shots=new Map();
    const walk=dir=>{for(const entry of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,entry.name);
      if(entry.isDirectory())walk(path);else if(entry.name.endsWith('.png'))shots.set(entry.name,path);}};
    walk(join(work,'out'));
    const scenes=flow.scenes.map((scene,i)=>{
      const png=shots.get(`${name}-${i+1}.png`);
      if(!png)throw Error('missing screenshot '+name+'-'+(i+1));
      execFileSync('python3',['-c','import sys;from PIL import Image;Image.open(sys.argv[1]).convert("RGB").save(sys.argv[2],quality=82,optimize=True)',png,root+`site/assets/shop/${name}-${i+1}.jpg`]);
      return {title:scene.title,image:`../assets/shop/${name}-${i+1}.jpg`,line:starts[scene.after],detail:scene.detail,ai:!!actions[scene.after].runtime};
    });
    const commands=replayCommands(name);
    mkdirSync(root+'site/assets/flows',{recursive:true});
    writeFileSync(root+`site/assets/flows/${name}.json`,JSON.stringify({source,compiled,scenes,commands,steps:flow.steps,noun:flow.noun,replayNote:flow.replayNote,intent:flow.intent},null,2)+'\n');
    console.log(name,scenes.length,'scenes',actions.length,'actions');
  }finally{rmSync(work,{recursive:true,force:true});}
}
