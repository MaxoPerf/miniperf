// Read option declarations without executing any CLI command or provider.
import ts from 'typescript';
import {readFileSync} from 'node:fs';
const registry={};
for(const [file,commands] of Object.entries({
  cli:['plan compile run'],starter:['init'],record:['record'],doctor:['ai discover','doctor'],
  probe:['ai probe'],cloud:['cloud'],exchange:['project'],'import-ai':['project import-ai'],
  'import-mcp':['project import-mcp'],libraries:['project add-library'],'tool-catalog':['project tools']
})){
  const src=ts.createSourceFile(file+'.ts',readFileSync('../src/journey/'+file+'.ts','utf8'),ts.ScriptTarget.Latest,true);
  const defs=new Map();
  function fields(expr){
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
console.log(JSON.stringify({registry,executors,builtinAliases}));
