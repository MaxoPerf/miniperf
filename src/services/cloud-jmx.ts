import {SaxesParser} from 'saxes';

const inputs=new Set(['File.path','filename','BeanShellSampler.filename']);
const listeners=new Set(['kg.apc.jmeter.jmxmon.JMXMonCollector','JSR223Listener',
  'kg.apc.jmeter.vizualizers.CorrectedResultCollector','kg.apc.jmeter.reporters.FlexibleFileWriter','BSFListener',
  'kg.apc.jmeter.dbmon.DbMonCollector','BeanShellListener','MailerResultCollector','kg.apc.jmeter.perfmon.PerfMonCollector',
  'ResultCollector','kg.apc.jmeter.vizualizers.CompositeResultCollector','kg.apc.jmeter.reporters.LoadosophiaUploader']);

type Resource={start:number;end:number;path:string;include:boolean};
type Element={name:string;inactive:boolean;lastChildInactive:boolean;property?:Resource};

/** Record source offsets so scripts, comments, CDATA and unrelated identical string values retain their bytes. */
export function jmxResourceProperties(source:string):Resource[] {
  const parser=new SaxesParser(), stack:Element[]=[], resources:Resource[]=[];
  parser.on('error',()=>{throw Error('Invalid authored JMeter XML');});
  parser.on('doctype',()=>{throw Error('JMeter upload does not accept XML document type declarations');});
  parser.on('xmldecl',decl=>{
    if(decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw Error('JMeter upload requires UTF-8 XML');
  });
  parser.on('opentag',tag=>{
    const parent=stack.at(-1);
    if(!parent && tag.name!=='jmeterTestPlan') throw Error('Expected a JMeter test plan');
    if(parent?.property) throw Error('JMeter resource property contains nested elements');
    const inactive=!!parent?.inactive || tag.attributes.enabled==='false' || listeners.has(tag.name) ||
      tag.name==='hashTree' && !!parent?.lastChildInactive;
    const field=tag.attributes.name;
    const include=field==='IncludeController.includepath' && parent?.name==='IncludeController';
    const node:Element={name:tag.name,inactive,lastChildInactive:false};
    if(tag.name==='stringProp' && !inactive && (inputs.has(field) || include)) {
      node.property={start:parser.position,end:0,path:'',include};
    }
    stack.push(node);
  });
  const value=(text:string)=>{const property=stack.at(-1)?.property;if(property) property.path+=text;};
  parser.on('text',value);parser.on('cdata',value);
  parser.on('closetag',()=>{
    const node=stack.pop()!;
    const parent=stack.at(-1);
    if(parent) parent.lastChildInactive=node.name!=='hashTree' && node.inactive;
    const prop=node.property;
    if(prop?.path && !/\$\{.+\}/.test(prop.path)) {
      prop.end=source.lastIndexOf('<',parser.position-1);
      resources.push(prop);
    }
  });
  parser.write(source).close();
  return resources;
}

export async function flattenJmx(input:Blob, map:(path:string,include:boolean)=>Promise<string>) {
  let source:string;
  try {source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await input.arrayBuffer());}
  catch {throw Error('JMeter upload requires UTF-8 XML');}
  const pieces:string[]=[];
  let previous=0;
  for(const field of jmxResourceProperties(source)) {
    const name=await map(field.path,field.include);
    if(name===field.path) continue;
    const escaped=name.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    pieces.push(source.slice(previous,field.start),escaped);
    previous=field.end;
  }
  if(!pieces.length) return input;
  pieces.push(source.slice(previous));
  return new Blob(pieces,{type:input.type});
}
