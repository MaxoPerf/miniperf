// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {isTest} from '../scripts/test-affected.mjs';

// CI proves that every test ran by its record. A test that is not even defined without its tool leaves no record.
// Define it always, with {skip:!tool&&'Set MINIPERF_…'}.
// These files choose a fixed set of cases per engine or per CI job, not per installed tool.
const fixedSets=['test/api-intent-engines.test.mjs','test/control-native-extensions.test.mjs','test/control-parity.test.mjs',
  'test/install-matrix.test.mjs'];

/** Lines that define a test only under a condition, or in a loop over a list that depends on the machine. */
function conditional(source) {
  const file=ts.createSourceFile('x.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  const values=new Map(),found=[];
  const {AmpersandAmpersandToken:And,BarBarToken:Or}=ts.SyntaxKind;
  const bind=(name,value)=>{
    if(ts.isIdentifier(name))values.set(name.text,value);
    else for(const item of name.elements)if(item.name)bind(item.name,value);
  };
  const collect=node=>{
    if(ts.isVariableDeclaration(node)&&node.initializer)bind(node.name,node.initializer);
    if(ts.isFunctionDeclaration(node)&&node.name)values.set(node.name.text,node);
    ts.forEachChild(node,collect);
  };
  collect(file);
  /** True when the value depends on a variable or a file of this machine. A platform check does not. */
  const local=(node,seen=new Set())=>{
    if(ts.isPropertyAccessExpression(node))return node.getText(file)==='process.env'||local(node.expression,seen);
    if(ts.isIdentifier(node)){
      if(node.text==='existsSync')return true;
      if(seen.has(node.text)||!values.has(node.text))return false;
      return local(values.get(node.text),seen.add(node.text));
    }
    return !!ts.forEachChild(node,child=>local(child,seen));
  };
  const platform=node=>/\bprocess\.(?:platform|arch)\b/.test(node.getText(file))&&!local(node);
  /** True when the machine decides which entries the list has. An entry may still carry its own skip reason. */
  const varies=(node,seen=new Set())=>{
    const next=child=>varies(child,seen);
    if(ts.isIdentifier(node)){
      if(seen.has(node.text)||!values.has(node.text))return false;
      seen.add(node.text);
      return next(values.get(node.text));
    }
    if(ts.isConditionalExpression(node))return local(node.condition)||next(node.whenTrue)||next(node.whenFalse);
    if(ts.isBinaryExpression(node)&&[And,Or].includes(node.operatorToken.kind))return local(node.left)||next(node.right);
    if(ts.isArrayLiteralExpression(node))return node.elements.some(item=>ts.isSpreadElement(item)&&next(item.expression));
    if(ts.isCallExpression(node)){
      const {expression,arguments:args}=node;
      if(!ts.isPropertyAccessExpression(expression))return false;
      if(expression.name.text==='filter'&&args.some(arg=>local(arg)))return true;
      return next(expression.expression)||args.some(next);
    }
    return ts.isParenthesizedExpression(node)&&next(node.expression);
  };
  const holds=node=>{
    for(let child=node,parent=node.parent;parent;child=parent,parent=parent.parent){
      if(ts.isIfStatement(parent)&&child!==parent.expression&&!platform(parent.expression))return true;
      if(ts.isConditionalExpression(parent)&&child!==parent.condition&&!platform(parent.condition))return true;
      if(ts.isBinaryExpression(parent)&&[And,Or].includes(parent.operatorToken.kind)&&child===parent.right&&!platform(parent.left))return true;
      if(ts.isForOfStatement(parent)&&child===parent.statement&&varies(parent.expression))return true;
      if(ts.isCallExpression(parent)&&ts.isPropertyAccessExpression(parent.expression)&&parent.expression.name.text==='forEach'&&varies(parent.expression.expression))return true;
    }
    return false;
  };
  const visit=node=>{
    if(ts.isCallExpression(node)&&/^(?:test|it|describe|suite)(?:\.(?:only|skip|todo))?$/.test(node.expression.getText(file))&&holds(node))
      found.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line+1);
    ts.forEachChild(node,visit);
  };
  visit(file);
  return found;
}

test('no test is defined only on some machines',()=>{
  const files=execFileSync('git',['ls-files'],{encoding:'utf8',cwd:fileURLToPath(new URL('..',import.meta.url)),maxBuffer:16*1024*1024})
    .split('\n').filter(file=>isTest(file)&&!fixedSets.includes(file));
  assert.ok(files.length>900,'found '+files.length+' test files');
  const read=file=>{
    const url=new URL('../'+file,import.meta.url);
    return existsSync(url)?readFileSync(url,'utf8'):'';
  };
  assert.deepEqual(files.flatMap(file=>conditional(read(file)).map(line=>file+':'+line)),[]);
});

const tool="const tool=process.env.TOOL,skip=!tool&&'Set TOOL';\n";
for(const [name,source,lines] of [
  ['if','if(tool)\n  test("a",run);',[3]],
  ['else','if(!tool) log();\nelse test("a",run);',[3]],
  ['a block with two tests','if(tool){\n  test("a",run);\n  test("b",run);\n}',[3,4]],
  ['&&','tool&&test("a",run);',[2]],
  ['? :','tool?test("a",run):test("b",run);',[2,2]],
  ['an if that also checks the platform','if(process.platform==="linux"&&tool)test("a",run);',[2]],
  ['a spread with ? :','for(const x of ["a",...(tool?["b"]:[])])\n  test(x,run);',[3]],
  ['a spread with &&','for(const x of ["a",...(existsSync("/b")&&["b"]||[])])test(x,run);',[2]],
  ['a named list','const all=tool?["a"]:[];\nfor(const x of all)test(x,run);',[3]],
  ['a filter','for(const x of ["a"].filter(name=>process.env[name]))test(x,run);',[2]],
  ['a filter with a helper','const has=name=>existsSync(name);\nfor(const x of ["a"].filter(has))for(const y of [1])test(x+y,run);',[3]],
  ['forEach','["a"].filter(()=>tool).forEach(x=>test(x,run));',[2]],
])test('a test under '+name+' is reported',()=>assert.deepEqual(conditional(tool+source),lines));

for(const [name,source] of [
  ['a skip','test("a",{skip},run);'],
  ['a list entry with its skip reason','for(const [x,skip] of [["a",!tool&&"Set TOOL"],["b",tool?false:"Set TOOL"]])test(x,{skip},run);'],
  ['a platform check','if(process.platform!=="win32")test("a",run);\nfor(const x of process.platform==="linux"?["a"]:[])test(x,run);'],
  ['a condition inside the test','test("a",t=>{if(!tool)return t.skip("Set TOOL");run();});'],
  ['a fixed filter','for(const x of ["a","b"].filter(name=>name!=="b"))test(x,run);'],
])test(name+' is fine',()=>assert.deepEqual(conditional(tool+source),[]));
