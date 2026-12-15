import {readFileSync,lstatSync} from 'node:fs';
import {parseDocument,isMap} from 'yaml';
import {hashBytes} from './flow-storage.js';
import {replaceProject} from './pin-flows.js';

const schema='miniperf.page-map/1';
export interface SharedPageMap {schema:typeof schema;url:string;title:string;elements:Record<string,Record<string,unknown>>}
export interface PageMapRead extends SharedPageMap {revision:string}
const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);

function elementName(name:string){
  // A target is page.element, so an element name cannot contain a dot.
  if(typeof name!=='string'||!name||name.length>128||name.includes('.')) throw Error('Invalid page element name');
}
function locator(name:string,value:unknown){
  if(!record(value)||!Object.keys(value).length||Object.keys(value).length>20) throw Error(`Element ${name} needs a locator mapping`);
  if(JSON.stringify(value).length>4096) throw Error(`Element ${name} locator is too large`);
}
function checkMatch(url:unknown,title:unknown){
  if(typeof url!=='string'||!url||url.length>2048) throw Error('Page map url must be a non-empty string of at most 2048 characters');
  if(title!==undefined&&(typeof title!=='string'||title.length>300)) throw Error('Page map title must be a string of at most 300 characters');
}
function load(file:string){
  if(!lstatSync(file).isFile()) throw Error('Page map must be a regular file');
  const bytes=readFileSync(file);
  if(bytes.length>1048576) throw Error('Page map is larger than 1 MiB');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const doc=parseDocument(text,{prettyErrors:false});
  if(doc.errors.length) throw Error('Invalid YAML in page map');
  const data=doc.toJS({maxAliasCount:0}) as unknown;
  if(!record(data)||!record(data.match)||!record(data.elements)) throw Error('Expected a page map with match and elements');
  checkMatch(data.match.url,data.match.title);
  for(const [name,value] of Object.entries(data.elements)){elementName(name);locator(name,value);}
  return {bytes,text,doc,data,revision:hashBytes(bytes)};
}

/** Read one shared page map. The revision guards later edits. */
export function readPageMap(file:string):PageMapRead {
  const {data,revision}=load(file);
  const match=data.match as Record<string,unknown>;
  return {schema,revision,url:match.url as string,title:(match.title as string|undefined)??'',elements:data.elements as SharedPageMap['elements']};
}

export interface PageMapEdit {
  url?:string;title?:string;
  /** A mapping replaces or adds the element's locator. `null` removes it. */
  elements?:Record<string,Record<string,unknown>|null>;
}
/** Edit the URL, title and locators of a page map in place, keeping comments and order. Fails when the file changed since `revision`. */
export function editPageMap(file:string,revision:string,edit:PageMapEdit):PageMapRead {
  const state=load(file);
  if(revision!==state.revision) throw Error('Page map changed. Read it again before editing.');
  const {doc}=state;
  if(edit.url!==undefined||edit.title!==undefined) checkMatch(edit.url??(state.data.match as Record<string,unknown>).url,edit.title);
  if(edit.url!==undefined) doc.setIn(['match','url'],edit.url);
  if(edit.title!==undefined) doc.setIn(['match','title'],edit.title);
  const elements=doc.get('elements',true);
  if(!isMap(elements)||elements.anchor||elements.tag) throw Error('Page map elements must be an editable mapping');
  for(const [name,value] of Object.entries(edit.elements??{})){
    elementName(name);
    if(value===null){
      if(!doc.hasIn(['elements',name])) throw Error(`Unknown page element ${name}`);
      doc.deleteIn(['elements',name]);
    }else{locator(name,value);doc.setIn(['elements',name],doc.createNode(value));}
  }
  const updated=doc.toString();
  const check=parseDocument(updated).toJS() as {elements:Record<string,unknown>};
  if(!Object.keys(check.elements).length) throw Error('A page map keeps at least one element');
  replaceProject(file,updated,state.bytes,()=>readFileSync(file));
  return readPageMap(file);
}

/** A portable copy of the map, or only the named elements, for review or for another project. */
export function exportPageMap(file:string,only?:readonly string[]):SharedPageMap {
  const {revision:_,...map}=readPageMap(file);
  if(only===undefined) return map;
  const elements:SharedPageMap['elements']={};
  for(const name of only){
    if(!Object.hasOwn(map.elements,name)) throw Error(`Unknown page element ${name}`);
    elements[name]=map.elements[name];
  }
  return {...map,elements};
}

/** Apply a shared map or locator repair. Only its elements change; the URL and title change when `match` is set. */
export function importPageMap(file:string,revision:string,shared:SharedPageMap,options:{match?:boolean}={}):PageMapRead {
  if(!record(shared)||shared.schema!==schema||!record(shared.elements)) throw Error('Not a miniperf page map export');
  checkMatch(shared.url,shared.title);
  return editPageMap(file,revision,{...(options.match?{url:shared.url,title:shared.title}:{}),elements:shared.elements});
}
