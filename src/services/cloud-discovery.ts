import {providerWorkloadType, displayNames} from '../display-names.js';
type Row=Record<string,unknown>;
type Reader=(path:string)=>Promise<Row>;
type Workspace={account:Row; workspace:Row};
const isRow=(v:unknown):v is Row=>!!v && typeof v==='object' && !Array.isArray(v);
function rows(value:unknown,kind:string):Row[] {
  if(!Array.isArray(value) || !value.every(isRow)) throw Error(`Invalid provider ${kind} list`);
  return value;
}
function id(row:Row):string {
  if(typeof row.id==='number' && (!Number.isSafeInteger(row.id) || row.id<0)) throw Error('Invalid provider identifier');
  const value=String(row.id ?? '');
  if(!/^[a-zA-Z0-9_-]+$/.test(value)) throw Error('Invalid provider identifier');
  return value;
}
async function pages(read:Reader,path:string,params:Record<string,string>) {
  const found:Row[]=[];
  for(let skip=0;skip<100000;skip+=100) {
    const query=new URLSearchParams({...params,limit:'100',skip:String(skip)});
    const page=await read(path+'?'+query), items=rows(page.result,path);
    if(items.length>100) throw Error('Invalid provider page size');
    found.push(...items);
    if(page.total===undefined) return found;
    if(!Number.isSafeInteger(page.total) || Number(page.total)<0) throw Error('Invalid provider pagination total');
    if(skip+100>=Number(page.total)) return found;
    if(!items.length) throw Error('Provider pagination ended before its reported total');
  }
  throw Error('Provider discovery page limit exceeded');
}
function selected(items:Row[],selector:unknown,kind:string,numericText=false) {
  const byId=typeof selector==='number' || numericText && typeof selector==='string' && /^\d+$/.test(selector);
  const matches=items.filter(x=>byId ? id(x)===String(selector) : x.name===selector);
  if(matches.length!==1) throw Error(matches.length ? `Ambiguous provider ${kind}` : `No matching provider ${kind}`);
  return matches[0]!;
}
async function detail(read:Reader,path:string,wanted:unknown):Promise<Row> {
  const key=id({id:wanted}),value=(await read(path+'/'+key)).result;
  if(!isRow(value) || id(value)!==key) throw Error('Provider returned an unexpected resource');
  return value;
}
async function locations(read:Reader,workspace:Row) {
  const resolved=workspace.locations!==undefined ? workspace : await detail(read,'/api/v4/workspaces',id(workspace));
  const result=rows(resolved.locations,'location');
  for(const item of result) if(typeof item.title!=='string') throw Error('Invalid provider location title');
  return result;
}
function defaultLocation(locations:Map<string,Row>,configured:unknown) {
  if(typeof configured==='string' && locations.has(configured)) return configured;
  const ids=[...locations.keys()].sort();
  const fallback=ids.find(key=>{
    const loc=locations.get(key)!;
    return loc.sandbox===true && !(isRow(loc.purposes) && loc.purposes.functional===true);
  }) ?? ids[0];
  if(!fallback) throw Error('No eligible location available');
  return fallback;
}
const visible=(value:unknown)=>displayNames(String(value??'')).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');

async function inventory(read:Reader) {
  const accounts=rows((await read('/api/v4/accounts')).result,'account');
  const enabled:Workspace[]=[];
  for(const account of accounts) {
    for(const workspace of await pages(read,'/api/v4/workspaces',{accountId:id(account),enabled:'true'})) {
      if(workspace.enabled===true && (workspace.accountId===undefined || String(workspace.accountId)===id(account))) enabled.push({account,workspace});
    }
  }
  if(!enabled.length) throw Error('Your account has no active workspaces');
  return {accounts,enabled};
}

/** Read-only enumeration and saved-test preflight. These operations have no write transport. */
export async function discoverCloud(read:Reader,settings:Row):Promise<string> {
  if(settings['dump-locations']===true) {
    const {enabled}=await inventory(read);
    const all=new Map<string,Row>();
    for(const {workspace} of enabled) for(const loc of await locations(read,workspace)) all.set(id(loc),loc);
    const lines=[...all.keys()].sort().map(key=>key+'\t'+visible(all.get(key)!.title));
    return ['Available cloud locations','ID\tName',...lines].join('\n');
  }

  const target=await resolveCloudTarget(read,settings,false);
  return `Cloud preflight: account ${id(target.account)}, workspace ${id(target.workspace)}, project ${id(target.project)}, test ${id(target.saved!)} (${visible(target.saved!.name)}), default location ${target.defaultLocation}`;
}
const testLinkPrefix='https://a.blazemeter.com/app/';
export function isProviderLink(value:unknown):value is string {
  return typeof value==='string' && value.startsWith(testLinkPrefix);
}

// Only the route identifies the test. Never use a copied tab or filter as a
// name to search or create, or send a request to the pasted URL.
export function parseProviderTestLink(value:unknown) {
  if(!isProviderLink(value)) return undefined;
  const match=/^#\/accounts\/(\d+)\/workspaces\/(\d+)\/projects\/(\d+)\/tests\/(\d+)(?=[/?#]|$)/.exec(value.slice(testLinkPrefix.length));
  if(!match) throw Error('Invalid provider test link');
  const ids=match.slice(1).map(Number);
  if(!ids.every(Number.isSafeInteger)) throw Error('Invalid provider test link');
  return ids;
}

export async function resolveCloudTarget(read:Reader,settings:Row,upload:boolean) {
  let {account,workspace,project,test}=settings;
  const direct=settings['test-id'];
  if(direct!==undefined && test!==undefined && String(direct)!==String(test)) throw Error('Conflicting provider test selectors');
  test ??= direct ?? 'Taurus Cloud Test';
  const ids=parseProviderTestLink(test);
  if(ids) {
    for(const [index,selector] of [account,workspace,project].entries()) {
      if(selector!==undefined && String(selector)!==String(ids[index])) throw Error('Conflicting provider scope and test link');
    }
    [account,workspace,project,test]=ids;
  }
  const {accounts,enabled}=await inventory(read);
  let defaults:Row={};
  if(account===undefined || workspace===undefined || project===undefined) {
    const user=(await read('/api/v4/user')).result;
    if(!isRow(user) || !isRow(user.defaultProject)) throw Error('Provider default project unavailable');
    defaults=user.defaultProject;
  }
  const acc=selected(accounts,account ?? defaults.accountId,'account',account===undefined);
  const wsp=selected(enabled.filter(x=>id(x.account)===id(acc)).map(x=>x.workspace),workspace ?? defaults.workspaceId,'workspace',workspace===undefined);
  const projectSelector=project ?? defaults.id;
  const proj=typeof projectSelector==='number' || project===undefined ?
    await detail(read,'/api/v4/projects',projectSelector) :
    selected(await pages(read,'/api/v4/projects',{workspaceId:id(wsp),name:String(projectSelector)}),projectSelector,'project');
  if(String(proj.workspaceId)!==id(wsp)) throw Error('Provider project is outside the selected workspace');
  if(typeof test==='string' && /^\d+$/.test(test)) test=BigInt(test).toString();
  let saved:Row|undefined;
  if(direct!==undefined || typeof test==='number' || typeof test==='string' && /^\d+$/.test(test)) {
    saved=await detail(read,'/api/v4/tests',test);
    if(upload && (!isRow(saved.configuration) || saved.configuration.type!==providerWorkloadType)) throw Error('Selected cloud test requires a performance workload configuration');
  } else {
    if(typeof test!=='string' || !test.trim()) throw Error('Invalid provider test name');
    const matches=(await pages(read,'/api/v4/tests',{projectId:id(proj),name:test})).filter(row=>row.name===test &&
      (!upload || isRow(row.configuration) && row.configuration.type===providerWorkloadType));
    if(matches.length || !upload) saved=selected(matches,test,'test');
  }
  if(saved && String(saved.projectId)!==id(proj)) throw Error('Provider test is outside the selected project');
  const available=new Map((await locations(read,wsp)).map(loc=>[id(loc),loc]));
  return {account:acc,workspace:wsp,project:proj,saved,name:String(test),available,
    defaultLocation:defaultLocation(available,settings['default-location'])};
}
