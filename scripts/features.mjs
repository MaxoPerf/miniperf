// The features a user can reach, read from the source that defines them.
import {readFileSync,readdirSync} from 'node:fs';
import ts from 'typescript';
import {catalog} from './agent-tools.mjs';

export const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const list=(dir,suffix)=>readdirSync(new URL('../'+dir,import.meta.url)).filter(f=>f.endsWith(suffix)).sort().map(f=>dir+'/'+f);
export const docs=['README.md','packages/sdk/README.md','agent-skill/SKILL.md',
  ...['docs','site/guides','site/ref'].flatMap(dir=>list(dir,'.md'))];
export const tests=['test','packages/sdk/test'].flatMap(dir=>list(dir,'.mjs'));

const found=(files,pattern)=>[...new Set(files.flatMap(file=>[...read(file).matchAll(pattern)].map(m=>m[1])))];
const sources=(dir='src')=>readdirSync(new URL('../'+dir,import.meta.url),{withFileTypes:true}).flatMap(entry=>
  entry.isDirectory()?sources(dir+'/'+entry.name):entry.name.endsWith('.ts')?[dir+'/'+entry.name]:[]);

/** The option names every `parseArgs` call declares, through spreads and shared objects. */
function cliFlags(files){
  const flags=new Set();
  for(const file of files){
    const source=ts.createSourceFile(file,read(file),ts.ScriptTarget.Latest,true);
    const walk=(node,visit)=>{visit(node);ts.forEachChild(node,child=>walk(child,visit));};
    const declared=new Map();
    walk(source,node=>{
      if(ts.isVariableDeclaration(node)&&node.initializer&&ts.isIdentifier(node.name))
        declared.set(node.name.text,[...declared.get(node.name.text)??[],node.initializer]);
    });
    const collect=(node,seen=new Set())=>{
      if(seen.has(node))return;
      seen.add(node);
      if(ts.isIdentifier(node))for(const value of declared.get(node.text)??[])collect(value,seen);
      else if(ts.isConditionalExpression(node)){collect(node.whenTrue,seen);collect(node.whenFalse,seen);}
      else if(ts.isObjectLiteralExpression(node))for(const property of node.properties){
        if(ts.isSpreadAssignment(property))collect(property.expression,seen);
        else flags.add(property.name.getText().replace(/^['"]|['"]$/g,''));
      }
    };
    walk(source,node=>{
      if(!ts.isCallExpression(node)||node.expression.getText()!=='parseArgs')return;
      const options=node.arguments[0].properties?.find(property=>property.name?.getText()==='options');
      if(options)collect(ts.isShorthandPropertyAssignment(options)?options.name:options.initializer);
    });
  }
  // A camelCase alias of a documented kebab flag is not a second feature.
  return [...flags].filter(name=>name===name.toLowerCase()||
    !flags.has(name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()))).sort();
}

async function workloadKeys(){
  const keys=new Set();
  (function walk(rule){
    if(!rule)return;
    rule.keys?.forEach(key=>keys.add(key));
    for(const [name,child] of Object.entries(rule.fields??{})){keys.add(name);walk(child);}
    walk(rule.values);walk(rule.items);Object.values(rule.byModule??{}).forEach(walk);
  })((await import('../dist/workload-keys.js')).workloadGrammar());
  return [...keys].sort();
}

export async function areas(){
  const schema=JSON.parse(read('schemas/journey-v1.schema.json'));
  // Kebab spellings are aliases of the camelCase keys.
  // A shorthand string beside the object form makes a schema `anyOf`; its keys come from the object variant.
  const props=node=>Object.assign({},node.properties,...(node.anyOf??[]).map(props));
  const keys=node=>Object.keys(props(node)).filter(name=>!name.includes('-'));
  const block=(file,start,end)=>read(file).split(start)[1].split(end)[0];
  const src=sources();
  const executors=Object.keys(JSON.parse(read('site/ref/executors.json')));
  return {
    // Every public binary is a command, not only the ones `src/cli.ts` dispatches.
    commands:[...new Set([...found(['src/cli.ts'],/(?:first|argv\[0\]) === '([a-z]+)'/g),'plan','compile','run',
      ...Object.keys(JSON.parse(read('package.json')).bin).filter(name=>name!=='miniperf')])],
    mcpTools:(await catalog()).names,
    projectKeys:keys(schema),
    ...Object.fromEntries(['execution','scenario','ai','tool'].map(name=>[name+'Keys',keys(schema.$defs[name])])),
    stepActions:[
      ...[...block('src/journey/declarations.ts','controlHandlers = {','}').matchAll(/^\s+'?([a-zA-Z-]+)'?:/gm)].map(m=>m[1]),
      ...[...block('src/journey/declarations.ts','browserActions = [',']').matchAll(/'([a-zA-Z]+)'/g)].map(m=>m[1]),
    ],
    pluginContributions:[...block('packages/sdk/src/index.ts','interface PluginContributions extends EngineContributions {','\n}').matchAll(/^\s+(\w+)\?:/gm)].map(m=>m[1]),
    executors,
    // Every event a plugin hook can subscribe to, taken from the built host list.
    hookEvents:[...(await import('../dist/plugin-hooks.js')).pluginHookEvents],
    // Service and reporting modules. `maxoperf` is matched by its uploader suffix, not by a class name.
    // Every classic workload key the loader accepts in two spellings, plus module sections.
    workloadKeys:await workloadKeys(),
    modules:[...new Set([...[...block('src/builtin-modules.ts','builtinClassNames:Readonly<Record<string,string>> = {','\n};')
      .matchAll(/:'([a-z0-9-]+)'/g)].map(m=>m[1]),'maxoperf'])].filter(name=>!executors.includes(name)),
    // `src/mcp.ts` parses its startup permissions by hand, outside `parseArgs`.
    cliFlags:[...new Set([...cliFlags(src),...read('src/mcp.ts').split('\n').filter(line=>/\bflag\b/.test(line)).flatMap(line=>[...line.matchAll(/'--([a-z-]+)'/g)].map(m=>m[1]))])].sort(),
    errorCodes:[...new Set([
      ...found(src,/(?<![A-Z_])(RUNTIME_AI_[A-Z_]*[A-Z])/g),
      ...found(src,/(?:RuntimeFailure|refuse)\('([A-Z_]+)'\)/g).map(name=>'RUNTIME_AI_'+name),
      ...found(src,/code:'([a-z]+(?:_[a-z]+)+)'/g),
    ])].sort(),
  };
}

/** How a feature has to appear in a heading or code span to count as documented. */
export function mentions(area,name){
  if(area==='commands')return new RegExp((/\d.*yaml$/.test(name)?'':'miniperf ')+name+'(?![\\w-])');
  if(area==='cliFlags')return new RegExp('(?<![\\w-])--?'+name+'(?![\\w-])');
  const spellings=[name,name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()),
    ...area==='workloadKeys'?[name.replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]:[]].join('|');
  return new RegExp('(?<![\\w-])(?:'+spellings+')(?![\\w-])');
}

/** A heading documents a feature only when it names it in code or is nothing but its name and a noun for it. */
const noun='(?:step|action|command|flag|option|key|keys|tool|executor|module|service|reporter|field|setting|code|error)';
function headingDocuments(area,name,heading){
  const title=heading.replace(/^#+\s*/,'').trim();
  if(/`[^`]+`/.test(title))return [...title.matchAll(/`([^`]+)`/g)].some(m=>mentions(area,name).test(m[1]));
  const spellings=[name,name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase())].map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
  return new RegExp('^(?:(?:the|a|an) )?(?:'+spellings+')(?: '+noun+')?$','i').test(title)||
    new RegExp('^'+noun+' (?:'+spellings+')$','i').test(title);
}

/** Headings, anchors and code spans. Words in running text do not document a feature. */
export function documented(area,name,text){
  const fences=[];
  const prose=text.replace(/^ *(```|~~~)[\s\S]*?^ *\1 *$/gm,block=>{fences.push(block);return '';});
  const spans=[...prose.matchAll(/^#{1,6} .*$|<a [^>]*(?:id|name)="[^"]*"|`[^`]+`/gm)].map(m=>m[0]);
  // Commands and flags are often shown only in a shell block, where the full spelling is unambiguous.
  if(area==='commands'||area==='cliFlags')spans.push(...fences);
  return spans.some(span=>span.startsWith('#')?headingDocuments(area,name,span):mentions(area,name).test(span));
}

/** The `feature: area/name` markers that sit directly above a test. */
export function markers(text){
  const lines=text.split('\n'),found=new Set();
  for(let i=0;i<lines.length;i++){
    const marker=/^\s*\/\/ feature: (.+)$/.exec(lines[i]);
    if(!marker)continue;
    let next=i+1;
    while(/^\s*\/\//.test(lines[next]??''))next++;
    if(/^\s*(?:for\s*\(|(?:await )?(?:t\.)?(?:test|live)\()/.test(lines[next]??''))
      for(const item of marker[1].split(/[ ,]+/))found.add(item);
  }
  return found;
}
