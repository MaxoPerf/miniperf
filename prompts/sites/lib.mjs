// Shared helper for the demo sites: one server per instance on 127.0.0.1, state in memory, GET /__state.
import {createServer} from 'node:http';

export const esc=value=>String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
export const text=(body,type='text/plain; charset=utf-8',status=200,headers={})=>({status,body,headers:{'content-type':type,...headers}});
export const json=(data,status=200,headers={})=>text(JSON.stringify(data),'application/json',status,headers);
export const redirect=(to,headers={})=>({status:303,headers:{location:to,...headers},body:''});

/** A whole page. Everything is inline, so it works without outside network. */
export const page=(title,body,{lang='en',dir='ltr',css='',script=''}={})=>
  '<!doctype html><html lang="'+lang+'" dir="'+dir+'"><head><meta charset="utf-8"><title>'+esc(title)+'</title><link rel="icon" href="data:,">'+
  '<style>body{font:15px sans-serif;margin:24px;max-width:860px}button,input,select,textarea{font:inherit;margin:2px}td,th{padding:4px 10px}'+css+'</style></head>'+
  '<body>'+body+(script?'<script>'+script+'</script>':'')+'</body></html>';

/** One labelled control. type: any input type, "select" (with options) or "textarea". */
export function field(label,{name,type='text',value='',options=[],id=name}){
  const attrs=' id="'+esc(id)+'" name="'+esc(name)+'"';
  const control=type==='select'?'<select'+attrs+'>'+options.map(o=>'<option'+(o===value?' selected':'')+'>'+esc(o)+'</option>').join('')+'</select>':
    type==='textarea'?'<textarea'+attrs+'>'+esc(value)+'</textarea>':'<input type="'+type+'"'+attrs+(value===''?'':' value="'+esc(value)+'"')+'>';
  return '<p><label for="'+esc(id)+'">'+esc(label)+'</label> '+control+'</p>';
}
export const form=(action,inner,{submit='Save',method='post',upload=false}={})=>
  '<form action="'+action+'" method="'+method+'"'+(upload?' enctype="multipart/form-data"':'')+'>'+inner+'<p><button>'+esc(submit)+'</button></p></form>';

// Form fields by name. A repeated name gives a list, a file gives {filename,size,text}.
async function readBody(req){
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  const raw=Buffer.concat(chunks),type=req.headers['content-type']??'',out={raw:raw.toString(),form:{},json:undefined};
  if(/json/.test(type))try{out.json=JSON.parse(out.raw);}catch{}
  else if(/form-data|x-www-form-urlencoded/.test(type)){
    for(const [name,value] of await new Response(raw,{headers:{'content-type':type}}).formData()){
      const item=typeof value==='string'?value:{filename:value.name,size:value.size,text:await value.text()};
      out.form[name]=name in out.form?[out.form[name],item].flat():item;
    }
  }
  return out;
}

/**
 * setup(variant, options) returns {state, routes}. A route key is "GET /path" or "GET /prefix/*".
 * A handler gets {state, variant, method, path, query, form, json, raw, headers, cookies} and returns
 * an HTML string, a reply from text/json/redirect, or nothing for 404.
 */
export async function serve(options={},setup){
  const {state,routes}=setup(options.variant,options);
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://site'),key=req.method+' '+url.pathname;
      const handler=url.pathname==='/__state'?()=>json(state):routes[key]??
        Object.entries(routes).filter(([k])=>k.endsWith('*')&&key.startsWith(k.slice(0,-1))).sort((a,b)=>b[0].length-a[0].length)[0]?.[1];
      const cookies=Object.fromEntries((req.headers.cookie??'').split(/;\s*/).filter(Boolean).map(c=>c.split(/=(.*)/s).slice(0,2)));
      let reply=await handler?.({state,variant:options.variant,method:req.method,path:url.pathname,
        query:Object.fromEntries(url.searchParams),headers:req.headers,cookies,...await readBody(req)});
      if(typeof reply==='string')reply=text(reply,'text/html; charset=utf-8');
      reply??=text('Not found','text/plain',404);
      res.writeHead(reply.status,{'cache-control':'no-store',...reply.headers});
      res.end(reply.body);
    }catch(error){res.writeHead(500);res.end(String(error?.message));}
  });
  await new Promise((done,fail)=>server.once('error',fail).listen(options.port??0,'127.0.0.1',done));
  return {base:'http://127.0.0.1:'+server.address().port,state:()=>structuredClone(state),
    close:()=>new Promise(done=>{server.close(done);server.closeAllConnections();})};
}
