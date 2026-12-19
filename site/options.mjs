// Read option declarations without executing any CLI command or provider.
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {browserActions,controlActions} from '../dist/journey/declarations.js';
import {aliasFor} from '../dist/yaml-spelling.js';
import {workloadGrammar} from '../dist/workload-keys.js';
import {pluginHookEvents} from '../dist/plugin-hooks.js';
const registry={};
for(const [file,commands] of Object.entries({
  'runtime-serve':['runtime serve'],
  'provider-defaults':['ai use'],'session-cli':['browser serve'],
  'tool-workbench':['project tools try','project tools add'],
  '../connect':['connect'],'../editor/cli':['check','watch plan','flow extract'],
  cli:['plan compile run'],starter:['init'],record:['record'],doctor:['ai discover','doctor'],
  probe:['ai probe'],cloud:['cloud'],exchange:['project'],'import-ai':['project import-ai'],
  'import-mcp':['project import-mcp'],libraries:['project add-library'],'tool-catalog':['project tools']
})){
  const src=ts.createSourceFile(file+'.ts',readFileSync('../src/journey/'+file+'.ts','utf8'),ts.ScriptTarget.Latest,true);
  const defs=new Map();
  function fields(expr){
    if(ts.isConditionalExpression(expr))return {...fields(expr.whenTrue),...fields(expr.whenFalse)};
    if(ts.isAsExpression(expr))return fields(expr.expression);
    if(ts.isIdentifier(expr)&&defs.has(expr.text))return fields(defs.get(expr.text));
    if(ts.isStringLiteral(expr))return expr.text;
    if(expr.kind===ts.SyntaxKind.TrueKeyword)return true;
    if(!ts.isObjectLiteralExpression(expr))throw Error(file+': '+expr.getText());
    const row={};
    for(const prop of expr.properties){
      if(ts.isSpreadAssignment(prop))Object.assign(row,fields(prop.expression));
      else row[prop.name.text]=fields(prop.initializer);
    }
    return row;
  }
  function visit(node){
    if(ts.isVariableDeclaration(node)&&node.initializer)defs.set(node.name.getText(),node.initializer);
    if(ts.isCallExpression(node)&&node.expression.getText()==='parseArgs'){
      const command=commands.shift();
      if(!command)throw Error('Missing reference for '+file);
      registry[command]=fields(node.arguments[0].properties.find(p=>p.name?.text==='options').initializer);
    }
    ts.forEachChild(node,visit);
  }
  visit(src);
  if(commands.length)throw Error('Unused commands '+commands);
}
const executors={};
for(const name of ['load','functional','classic','remote','replay']){
  const module=await import('../dist/executors/'+name+'.js');
  executors[name]=Object.keys(module[name+'Executors']);
}
const {builtinAliases}=await import('../dist/cli-aliases.js');
// Only grammar-owned keys have alternate spellings. Module IDs and literal maps
// (headers, environment and request bodies) are never rewritten.
const workload={};
function visitGrammar(rule,paths=['']){
  // The spelling grammar omits single-word settings. Keep the parent on
  // controls such as waitFor.text.timeout so unrelated timeouts stay separate.
  for(const [owner,names] of Object.entries(rule.controls??{})){
    for(const name of names){
      const title=owner?owner+'.'+name:name;
      workload[title]={alternate:title,paths:paths.map(prefix=>prefix+name)};
    }
  }
  for(const name of new Set([...(rule.keys??[]),...Object.keys(rule.fields??{})])){
    const alternate=rule.keys?.includes(name)?aliasFor(name):name;
    const field=workload[name]??={alternate,paths:[]};
    const names=alternate===name?[name]:[name,alternate];
    const scoped=paths.flatMap(prefix=>names.map(key=>prefix+key));
    field.paths.push(...scoped);
    if(rule.fields?.[name])visitGrammar(rule.fields[name],scoped.map(key=>key+'.'));
  }
  if(rule.values)visitGrammar(rule.values,paths.map(path=>path+'<name>.'));
  if(rule.items&&!rule.fields)visitGrammar(rule.items,paths);
  for(const [name,child] of Object.entries(rule.byModule??{}))visitGrammar(child,paths.map(path=>path+name+'.'));
}
visitGrammar(workloadGrammar());
// workloadGrammar() is the static snapshot. The parser selects the following
// additional branches only for protocol: rte (see src/workload-keys.ts).
const extract=['match-no','from-variable'];
const extractor={values:{keys:extract}};
const terminal={
  keys:['rte-config'],
  fields:{
    'rte-config':{keys:['terminal-type','connection-timeout'],controls:{rteConfig:['ssl']}},
    requests:{items:{
      controls:{requests:['label','url']},
      keys:['include-scenario','set-variables','rte-action','attention-key','wait-for',
        'extract-cursor-position','extract-field-position','think-time','follow-redirects',
        'extract-regexp','extract-jsonpath','extract-css-jquery','extract-xpath'],
      fields:{
        fields:{items:{controls:{fields:['row','column','label','tabs','text']}}},
        'wait-for':{
          controls:{waitFor:['sync']},
          fields:{
            cursor:{controls:{'waitFor.cursor':['position','timeout']}},
            silent:{keys:['stable-time'],controls:{'waitFor.silent':['timeout']}},
            text:{keys:['search-area'],controls:{'waitFor.text':['regex','timeout']}},
          }
        },
        'extract-cursor-position':{controls:{extractCursorPosition:['varname']}},
        'extract-field-position':{keys:['base-position','field-offset'],controls:{extractFieldPosition:['varname']}},
        'extract-regexp':extractor,'extract-jsonpath':extractor,'extract-css-jquery':extractor,
        'extract-xpath':{values:{keys:[...extract,'validate-xml','ignore-whitespace','use-namespaces','use-tolerant-parser']}},
      }
    }}
  }
};
visitGrammar(terminal,['scenarios.<name>.','execution.scenario.']);
const actions={};
for(const name of [...browserActions,...controlActions]){
  const alias=aliasFor(name);
  actions[name.includes('-')?alias:name]=name.includes('-')?name:alias;
}
console.log(JSON.stringify({registry,executors,builtinAliases,workload,actions,browserActions,pluginHookEvents}));
