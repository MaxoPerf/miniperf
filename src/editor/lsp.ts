// A small stdio language server. Full document sync keeps it stateless.
import {readFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import type {Readable,Writable} from 'node:stream';
import {parseDocument} from 'yaml';
import {controlHover,diagnoseProject,flowNames,flowPath,projectEditor,usedFlows} from './project.js';
import type {Position} from './service.js';

export async function serveLanguage(input:Readable=process.stdin,output:Writable=process.stdout):Promise<number>{
  const documents=new Map<string,string>();
  let shutdown=false;
  const send=(message:object)=>{
    const body=JSON.stringify({jsonrpc:'2.0',...message});
    output.write('Content-Length: '+Buffer.byteLength(body)+'\r\n\r\n'+body);
  };
  const path=(uri:string)=>uri.startsWith('file:')?fileURLToPath(uri):uri;
  // Leave clearly legacy files (`requests` or `script`, never `steps`) and YAML
  // without scenarios, such as flow files, to other tooling. MiniPerf writes the saved locks itself. Anything else is
  // checked, so a misspelled `steps` is reported as `miniperf check` would.
  const journey=(text:string,uri:string)=>{
    if(/\.lock\.ya?ml$/.test(uri)||!/^["']?scenarios["']?\s*:/m.test(text))return false;
    const doc=parseDocument(text,{prettyErrors:false});
    if(doc.errors.length)return true;
    let scenarios:unknown;
    try{scenarios=(doc.toJS({maxAliasCount:50}) as {scenarios?:unknown}|null)?.scenarios;}
    catch{return true;}
    const bodies=Object.values(scenarios??{}).filter(item=>!!item&&typeof item==='object') as object[];
    return bodies.some(item=>'steps' in item)||!bodies.some(item=>'requests' in item||'script' in item);
  };
  function publish(uri:string){
    const text=documents.get(uri);
    send({method:'textDocument/publishDiagnostics',params:{uri,diagnostics:text!==undefined&&journey(text,uri)
      ?diagnoseProject(text,path(uri)).map(({at:_,...item})=>({severity:1,...item,source:'miniperf'})):[]}});
  }
  const kinds={key:10,value:12,variable:6};
  function answer(method:string,params:any):unknown{
    if(method==='initialize')return {capabilities:{textDocumentSync:1,completionProvider:{triggerCharacters:['{',':',' ']},
      hoverProvider:true,definitionProvider:true,referencesProvider:true,renameProvider:true},serverInfo:{name:'miniperf'}};
    if(method==='shutdown'){shutdown=true;return null;}
    const uri:string=params.textDocument.uri,at:Position=params.position;
    const text=documents.get(uri)??'',editor=projectEditor();
    if(method==='textDocument/hover')return controlHover(text,path(uri),at);
    if(method==='textDocument/completion')return editor.completions(text,at,flowNames(path(uri)))
      .map(item=>({label:item.label,kind:kinds[item.kind],...item.detail&&{detail:item.detail}}));
    if(method==='textDocument/references')return editor.references(text,at).map(item=>({uri,range:item.range}));
    if(method==='textDocument/definition'){
      const target=editor.symbolAt(text,at);
      if(target?.kind==='flow'){
        const file=flowPath(path(uri),target.name);
        try{readFileSync(file);}catch{return [];}
        const start={line:0,character:0};
        return [{uri:pathToFileURL(file).href,range:{start,end:start}}];
      }
      return editor.references(text,at).filter(item=>item.definition).map(item=>({uri,range:item.range}));
    }
    if(method==='textDocument/rename')return {changes:{[uri]:editor.rename(text,at,params.newName,usedFlows(text,path(uri)))}};
    throw Object.assign(Error('Unsupported method '+method),{code:-32601});
  }
  let buffer=Buffer.alloc(0);
  for await(const chunk of input){
    buffer=Buffer.concat([buffer,chunk as Buffer]);
    for(;;){
      const end=buffer.indexOf('\r\n\r\n');
      if(end<0)break;
      const length=Number(/content-length: *(\d+)/i.exec(buffer.subarray(0,end).toString('ascii'))?.[1]);
      if(!Number.isSafeInteger(length)||length>16*1024*1024)throw Error('Invalid language server frame');
      if(buffer.length<end+4+length)break;
      const body=buffer.subarray(end+4,end+4+length).toString('utf8');
      buffer=buffer.subarray(end+4+length);
      let message:any;
      try{message=JSON.parse(body);}
      catch{send({id:null,error:{code:-32700,message:'Invalid JSON'}});continue;}
      const {id,method,params}=message;
      if(method==='exit')return shutdown?0:1;
      try{
        if(method==='textDocument/didOpen'){documents.set(params.textDocument.uri,params.textDocument.text);publish(params.textDocument.uri);}
        else if(method==='textDocument/didChange'){documents.set(params.textDocument.uri,params.contentChanges.at(-1).text);publish(params.textDocument.uri);}
        else if(method==='textDocument/didClose'){documents.delete(params.textDocument.uri);publish(params.textDocument.uri);}
        else if(id!==undefined&&method!==undefined)send({id,result:answer(method,params)});
      }catch(error){
        if(id!==undefined)send({id,error:{code:(error as {code?:number}).code??-32803,message:(error as Error).message}});
      }
    }
  }
  return 0;
}
