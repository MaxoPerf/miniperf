import {SaxesParser} from 'saxes';

interface Element {
  tag:string;
  start:number;
  group?:boolean;
  controller?:boolean;
  replacement?:string;
  valueStart?:number;
  ramp?:number;
  ctg?:Map<string,boolean>;
  unitStart?:number;
}

/**
 * Patch the main loop of enabled standard groups, and the schedule properties of Concurrency Thread Groups. Nested workload loops keep their own counts.
 * A ramp or hold in seconds sets the group schedule; without iterations the loop then runs until it ends.
 */
export function jmeterIterations(source:string, iterations?:number, ramp?:number, hold?:number):string {
  const parser=new SaxesParser();
  const controller='<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop Controller">' +
    '<boolProp name="LoopController.continue_forever">false</boolProp>' +
    `<stringProp name="LoopController.loops">${iterations ?? -1}</stringProp></elementProp>`;
  // A hold bounds the group; a ramp bounds it only when no iteration count does.
  const scheduled=hold!==undefined || (ramp!==undefined && iterations===undefined);
  const stack:Element[]=[], edits:{start:number;end:number;text:string}[]=[];
  let start=0, groups=0;
  parser.on('doctype',()=>{throw new Error('JMeter load overrides require a test plan without a document type declaration');});
  parser.on('xmldecl',decl=>{
    if(decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw new Error('JMeter load overrides require UTF-8 XML');
  });
  parser.on('opentagstart',()=>{start=source.lastIndexOf('<',parser.position-1);});
  parser.on('opentag',tag=>{
    const node:Element={tag:tag.name,start}, parent=stack.at(-1);
    const topLevel=stack.length===3 && stack[0]?.tag==='jmeterTestPlan' && stack[1]?.tag==='hashTree' && parent?.tag==='hashTree';
    if(topLevel && tag.attributes.enabled!=='false' && tag.name.endsWith('ThreadGroup') && !['SetupThreadGroup','PostThreadGroup'].includes(tag.name)) {
      if(tag.name==='com.blazemeter.jmeter.threads.concurrency.ConcurrencyThreadGroup' && !tag.isSelfClosing) {
        node.ctg=new Map();
        groups++;
        stack.push(node);
        return;
      }
      if(tag.name!=='ThreadGroup' || tag.isSelfClosing) throw new Error(`Unsupported thread group for a JMeter load override: ${tag.name}`);
      node.group=true;
      groups++;
    }
    if(parent?.ctg && ['RampUp','Hold','Iterations','Unit'].includes(tag.attributes.name)) {
      const key=tag.attributes.name;
      if(parent.ctg.has(key)) throw new Error(`Duplicate JMeter concurrency property: ${key}`);
      parent.ctg.set(key,true);
      if(key==='Unit') node.unitStart=parser.position;
      const value={RampUp:ramp,Hold:hold,Iterations:iterations}[key];
      if(value!==undefined) node.replacement=`<stringProp name="${key}">${value}</stringProp>`;
    }
    if(parent?.group && tag.attributes.name==='ThreadGroup.main_controller') {
      if(tag.attributes.elementType!=='LoopController') throw new Error('JMeter load overrides require a standard main loop controller');
      node.replacement=controller;
      parent.controller=true;
    }
    if(parent?.group) {
      if(tag.attributes.name==='ThreadGroup.scheduler') node.replacement='';
      if(tag.attributes.name==='ThreadGroup.duration' && scheduled) node.replacement='';
      if(tag.attributes.name==='ThreadGroup.ramp_time') {
        if(ramp!==undefined) node.replacement='';
        else node.valueStart=parser.position;
      }
    }
    stack.push(node);
  });
  parser.on('closetag',()=>{
    const node=stack.pop()!;
    if(node.valueStart!==undefined && hold!==undefined) {
      const text=source.slice(node.valueStart,source.lastIndexOf('<',parser.position-1)).trim();
      if(!/^\d*$/.test(text)) throw new Error('A JMeter hold override requires a numeric ramp-up in every thread group');
      stack.at(-1)!.ramp=Number(text);
    }
    if(node.replacement!==undefined) edits.push({start:node.start,end:parser.position,text:node.replacement});
    if(node.unitStart!==undefined && (ramp!==undefined || hold!==undefined) &&
        source.slice(node.unitStart,source.lastIndexOf('<',parser.position-1)).trim()!=='S')
      throw new Error('JMeter concurrency schedule overrides require seconds');
    if(node.ctg) {
      const end=source.lastIndexOf('<',parser.position-1);
      const timed=ramp!==undefined || hold!==undefined;
      // Without a unit the plugin counts in minutes.
      if(timed && !node.ctg.has('Unit') && (ramp===undefined && node.ctg.has('RampUp') || hold===undefined && node.ctg.has('Hold')))
        throw new Error('JMeter concurrency schedule overrides require seconds');
      for(const [key,value] of Object.entries({RampUp:ramp,Hold:hold,Iterations:iterations,Unit:timed ? 'S' : undefined}))
        if(value!==undefined && !node.ctg.has(key)) edits.push({start:end,end,text:`<stringProp name="${key}">${value}</stringProp>`});
    }
    if(node.group) {
      const end=source.lastIndexOf('<',parser.position-1);
      const added=(node.controller?'':controller) + `<boolProp name="ThreadGroup.scheduler">${scheduled}</boolProp>` +
        (scheduled?`<stringProp name="ThreadGroup.duration">${(ramp ?? node.ramp ?? 0)+(hold ?? 0)}</stringProp>`:'') +
        (ramp===undefined?'':`<stringProp name="ThreadGroup.ramp_time">${ramp}</stringProp>`);
      edits.push({start:end,end,text:added});
    }
  });
  parser.write(source).close();
  if(!groups) throw new Error('JMeter load overrides require an enabled standard thread group');
  const chunks:string[]=[];
  let cursor=0;
  for(const edit of edits) {
    chunks.push(source.slice(cursor,edit.start),edit.text);
    cursor=edit.end;
  }
  return chunks.join('')+source.slice(cursor);
}
