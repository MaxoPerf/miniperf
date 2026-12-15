import {SaxesParser} from 'saxes';

interface Element {
  tag:string;
  start:number;
  group?:boolean;
  controller?:boolean;
  replacement?:string;
}

/** Patch the main loop of enabled standard groups. Nested workload loops keep their own counts. */
export function jmeterIterations(source:string, iterations:number):string {
  const parser=new SaxesParser();
  const controller='<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop Controller">' +
    '<boolProp name="LoopController.continue_forever">false</boolProp>' +
    `<stringProp name="LoopController.loops">${iterations}</stringProp></elementProp>`;
  const stack:Element[]=[], edits:{start:number;end:number;text:string}[]=[];
  let start=0, groups=0;
  parser.on('doctype',()=>{throw new Error('JMeter iteration overrides require a test plan without a document type declaration');});
  parser.on('xmldecl',decl=>{
    if(decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw new Error('JMeter iteration overrides require UTF-8 XML');
  });
  parser.on('opentagstart',()=>{start=source.lastIndexOf('<',parser.position-1);});
  parser.on('opentag',tag=>{
    const node:Element={tag:tag.name,start}, parent=stack.at(-1);
    const topLevel=stack.length===3 && stack[0]?.tag==='jmeterTestPlan' && stack[1]?.tag==='hashTree' && parent?.tag==='hashTree';
    if(topLevel && tag.attributes.enabled!=='false' && tag.name.endsWith('ThreadGroup') && !['SetupThreadGroup','PostThreadGroup'].includes(tag.name)) {
      if(tag.name!=='ThreadGroup' || tag.isSelfClosing) throw new Error(`Unsupported thread group for a JMeter iteration override: ${tag.name}`);
      node.group=true;
      groups++;
    }
    if(parent?.group && tag.attributes.name==='ThreadGroup.main_controller') {
      if(tag.attributes.elementType!=='LoopController') throw new Error('JMeter iteration overrides require a standard main loop controller');
      node.replacement=controller;
      parent.controller=true;
    }
    if(parent?.group && tag.attributes.name==='ThreadGroup.scheduler') node.replacement='<boolProp name="ThreadGroup.scheduler">false</boolProp>';
    stack.push(node);
  });
  parser.on('closetag',()=>{
    const node=stack.pop()!;
    if(node.replacement) edits.push({start:node.start,end:parser.position,text:node.replacement});
    if(node.group && !node.controller) {
      const end=source.lastIndexOf('<',parser.position-1);
      edits.push({start:end,end,text:controller});
    }
  });
  parser.write(source).close();
  if(!groups) throw new Error('JMeter iteration overrides require an enabled standard thread group');
  const chunks:string[]=[];
  let cursor=0;
  for(const edit of edits) {
    chunks.push(source.slice(cursor,edit.start),edit.text);
    cursor=edit.end;
  }
  return chunks.join('')+source.slice(cursor);
}
