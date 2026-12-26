import {createRequire} from 'node:module';

// Page code that a model wrote runs on the page of the customer, and later in every run of the saved line.
// It is parsed, and only known-safe parts pass: reading, scrolling, clicking, events and the value of a field.
// Everything unknown is refused, so a new way to send page text to another host does not pass by being new.
const requireParser=createRequire(import.meta.url);

type Node={type:string;[key:string]:any};
class Refused extends Error{}
const refuse=(what:string):never=>{throw new Refused('a script may not use '+what+': it may only read the page, scroll, click, send events and set the value of a field');};

const words=(text:string)=>new Set(text.split(/\s+/).filter(Boolean));
// Names that a script may read or call on an element, a list, a string, a number or a date.
const members=words(`length item at children childNodes childElementCount parentElement parentNode nextElementSibling previousElementSibling firstElementChild lastElementChild
  textContent innerText value checked selectedIndex selected options disabled hidden id className name tagName nodeName title placeholder dataset classList style
  scrollTop scrollLeft scrollHeight scrollWidth clientHeight clientWidth offsetHeight offsetWidth offsetTop offsetLeft innerHeight innerWidth outerHeight outerWidth scrollX scrollY pageXOffset pageYOffset
  rows cells rowIndex cellIndex elements form forms body documentElement activeElement readyState
  x y top left right bottom width height index
  querySelector querySelectorAll getElementById getElementsByClassName getElementsByTagName getElementsByName closest matches contains
  getAttribute hasAttribute setAttribute removeAttribute scrollIntoView scrollTo scrollBy scroll click focus blur dispatchEvent getBoundingClientRect getComputedStyle getPropertyValue
  add remove toggle includes indexOf lastIndexOf startsWith endsWith trim trimStart trimEnd toLowerCase toUpperCase slice substring split join replace replaceAll match test padStart padEnd repeat concat charAt localeCompare normalize
  toString toFixed map filter reduce every some find findIndex findLast forEach flat flatMap sort reverse push pop keys values entries
  display visibility opacity color backgroundColor fontWeight textDecoration offsetParent checkVisibility alt naturalWidth naturalHeight complete validity valid checkValidity ariaLabel has size
  getTime getFullYear getMonth getDate getDay getHours getMinutes getSeconds toISOString`);
// The members of that list that are methods. A method is only called: read as a value, it could be called later with a name that the script built.
const methods=words(`item at querySelector querySelectorAll getElementById getElementsByClassName getElementsByTagName getElementsByName closest matches contains
  getAttribute hasAttribute setAttribute removeAttribute scrollIntoView scrollTo scrollBy scroll click focus blur dispatchEvent getBoundingClientRect getComputedStyle getPropertyValue
  add remove toggle includes indexOf lastIndexOf startsWith endsWith trim trimStart trimEnd toLowerCase toUpperCase slice substring split join replace replaceAll match test padStart padEnd repeat concat charAt localeCompare normalize
  toString toFixed map filter reduce every some find findIndex findLast forEach flat flatMap sort reverse push pop keys values entries checkVisibility checkValidity has
  getTime getFullYear getMonth getDate getDay getHours getMinutes getSeconds toISOString`);
// The few members that a global object offers.
const onGlobal:Record<string,Set<string>>={
  document:words('querySelector querySelectorAll getElementById getElementsByClassName getElementsByTagName getElementsByName body documentElement forms title activeElement readyState scrollingElement'),
  window:words('scrollTo scrollBy scroll scrollX scrollY pageXOffset pageYOffset innerHeight innerWidth outerHeight outerWidth getComputedStyle'),
  Math:words('floor ceil round trunc min max abs pow sqrt sign PI'),
  Array:words('from isArray of'),
  Number:words('parseFloat parseInt isNaN isInteger isFinite'),
  Date:words('now UTC parse'),
};
const globalCalls=words('parseFloat parseInt isNaN isFinite String Number Boolean getComputedStyle');
const globalValues=words('undefined NaN Infinity');
// Plain conversions may be handed on, as in .map(Number).
const globalFunctions=words('String Number Boolean parseFloat parseInt isNaN isFinite');
const newable=words('Event MouseEvent KeyboardEvent InputEvent FocusEvent PointerEvent WheelEvent Date RegExp Set');
// What may be set: the value of a field and the scroll position. Never an address, and never the text of an element: a <style> or <script> runs its text.
const assignable=words('value checked selectedIndex selected scrollTop scrollLeft title indeterminate');
const objectKeys=words('top left behavior block inline bubbles cancelable composed key code clientX clientY button buttons detail inputType data deltaX deltaY');
// The attributes that may be set, read or removed by name. Never one that holds an address or code.
const plainAttribute=/^(?:data-[\w-]+|aria-[\w-]+|class|title|value|checked|selected|disabled|hidden|open|tabindex|name|id|type|role|placeholder)$/;
const addressAttribute=/^(?:data-?|src|href|action|formaction|srcset|srcdoc|poster|ping|background|xlink:href|on.*|style)$/i;
// A form gives its field named "style" or "dataset" in place of its own style or dataset, so what is set there may land on an
// element. Only these styles are set, and a style or a data attribute takes only a literal of plain characters: never an address.
const styles=words('color backgroundColor display visibility opacity zIndex position top right bottom left width height minWidth minHeight maxWidth maxHeight margin marginTop marginRight marginBottom marginLeft padding paddingTop paddingRight paddingBottom paddingLeft border borderColor borderWidth borderStyle outline overflow overflowX overflowY transform transition animation pointerEvents userSelect cursor fontSize fontWeight fontStyle fontFamily lineHeight textAlign textDecoration textTransform whiteSpace scrollBehavior float clear flex flexDirection order gap boxSizing');
const plainLiteral=(node:Node|undefined):boolean=>node!==undefined&&(['NumericLiteral','BooleanLiteral'].includes(node.type)||(node.type==='UnaryExpression'&&node.operator==='-'&&node.argument.type==='NumericLiteral')||(node.type==='StringLiteral'&&/^[\w .,%()#+-]*$/.test(node.value)));
// What only an element has. Never read through a style or a dataset, because it may be a field of the form.
const elementOnly=/^(?:(?:get|set|has|remove|toggle)Attribute|(?:inner|outer|get|set)HTML|insertAdjacent|(?:ownerDocument|constructor|__proto__)$)/;
const addressCss=/url|image|src|expression|var\(|attr\(|env\(|element\(|@/i;

function nameOf(node:Node):string|undefined{
  if(node.type==='Identifier')return node.name;
  if(node.type==='StringLiteral')return node.value;
  return undefined;
}

/** The names that one scope declares: a block its own let, const and function names, a function also every var inside it. */
function declaredIn(body:Node[],whole:boolean){
  const names=new Set<string>();
  const pattern=(node:Node|null|undefined):void=>{
    if(!node)return;
    if(node.type==='Identifier')names.add(node.name);
    else if(node.type==='ArrayPattern')node.elements.forEach(pattern);
    else if(node.type==='ObjectPattern')node.properties.forEach((property:Node)=>pattern(property.type==='RestElement'?property.argument:property.value));
    else if(node.type==='AssignmentPattern')pattern(node.left);
    else if(node.type==='RestElement')pattern(node.argument);
  };
  const vars=(node:unknown):void=>{
    if(Array.isArray(node)){node.forEach(vars);return;}
    if(typeof node!=='object'||node===null)return;
    const here=node as Node;
    if(/Function/.test(String(here.type)))return;
    if(here.type==='VariableDeclaration'&&here.kind==='var')for(const declarator of here.declarations)pattern(declarator.id);
    for(const [key,value] of Object.entries(here))if(key!=='loc')vars(value);
  };
  for(const node of body){
    if(node.type==='VariableDeclaration'&&node.kind!=='var')for(const declarator of node.declarations)pattern(declarator.id);
    else if(node.type==='FunctionDeclaration')pattern(node.id);
    else if(!node.type.endsWith('Declaration')&&!node.type.endsWith('Statement'))pattern(node);
  }
  if(whole)vars(body);
  return names;
}

export function scriptRefusal(text:string):string|undefined{
  let program:Node;
  try{
    const parser:typeof import('@babel/parser')=requireParser('@babel/parser');
    program=parser.parse(text,{sourceType:'script',allowReturnOutsideFunction:true}).program as unknown as Node;
  }catch{return 'a script may not hold text that is not valid JavaScript';}
  // A name counts as the script's own only inside the scope that declares it. Outside, the same name is the one of the page.
  const scopes:Set<string>[]=[];
  const locals={has:(name:string)=>scopes.some(names=>names.has(name))};
  const scope=(body:Node[],whole:boolean,check:()=>void):void=>{scopes.push(declaredIn(body,whole));check();scopes.pop();};
  const func=(node:Node):void=>{
    if(node.async||node.generator)refuse('"async" or a generator');
    const block=node.body.type==='BlockStatement';
    scope([...node.params,...(node.type==='FunctionExpression'&&node.id?[node.id]:[]),...(block?node.body.body:[])],true,()=>{
      node.params.forEach(pattern);
      if(block)node.body.body.forEach(statement);else expression(node.body);
    });
  };
  const styled=(node:Node)=>node.type.endsWith('MemberExpression')&&!node.computed&&node.property.type==='Identifier'&&['style','dataset'].includes(node.property.name);

  // A member of a global object, or of a value. Computed names pass only as a number or a listed word.
  const member=(node:Node,called=false):void=>{
    const object=node.object as Node;
    const key=node.property as Node;
    let name:string|undefined;
    if(node.computed){
      if(key.type==='NumericLiteral')name='0';
      else if(key.type==='StringLiteral')name=key.value;
      else refuse('a computed name (use .item(i), .at(i) or for...of)');
    }else if(key.type==='Identifier')name=key.name;
    else refuse('a private name');
    // The style and the dataset of an element are read by any plain name, except the whole text of a style.
    const plain=!called&&styled(object)&&name!=='cssText'&&name!=='setProperty'&&name!=='0'&&!elementOnly.test(name!);
    if(!called&&methods.has(name!)&&!plain)refuse('"'+name+'" as a value (call it directly)');
    if(object.type==='Identifier'&&Object.hasOwn(onGlobal,object.name)&&!locals.has(object.name)){
      if(!onGlobal[object.name].has(name!))refuse('"'+object.name+'.'+name+'"');
    }else{
      if(!plain&&name!=='0'&&!members.has(name!))refuse('"'+name+'"');
      expression(object);
    }
  };
  const pattern=(node:Node|null):void=>{
    if(!node)return;
    switch(node.type){
      case 'Identifier':if(!locals.has(node.name))refuse('"'+node.name+'" as a name to set');return;
      case 'AssignmentPattern':pattern(node.left);expression(node.right);return;
      case 'RestElement':pattern(node.argument);return;
      case 'ArrayPattern':node.elements.forEach(pattern);return;
      case 'ObjectPattern':
        for(const property of node.properties as Node[]){
          if(property.type==='RestElement'){pattern(property);continue;}
          const name=property.computed?undefined:nameOf(property.key);
          if(name===undefined||!members.has(name)||methods.has(name))refuse('a computed name, an unlisted name or a method in a pattern');
          pattern(property.value);
        }
        return;
      default:refuse('this form of name');
    }
  };
  const call=(node:Node):void=>{
    const callee=node.callee as Node;
    if(callee.type==='Identifier'){
      if(!locals.has(callee.name)&&!globalCalls.has(callee.name))refuse('"'+callee.name+'"');
    }else if(callee.type.endsWith('MemberExpression')){
      member(callee,true);
      const name=callee.computed?(callee.property.type==='StringLiteral'?callee.property.value:undefined):callee.property.name;
      if(name&&/^(?:get|has|remove|set)Attribute$/.test(name)){
        const first=node.arguments[0] as Node|undefined;
        const attribute=first?.type==='StringLiteral'?first.value:undefined;
        if(attribute===undefined||addressAttribute.test(attribute)||(/^(?:set|remove)/.test(name)&&!plainAttribute.test(attribute)))refuse('this attribute');
        if(name==='setAttribute'&&/^data-/i.test(attribute!)&&!plainLiteral(node.arguments[1]))refuse('a data attribute that is not a plain literal');
      }
    }else if(callee.type==='ArrowFunctionExpression'||callee.type==='FunctionExpression')expression(callee);
    else refuse('this call');
    node.arguments.forEach(expression);
  };
  const assignment=(node:Node):void=>{
    const target=node.left as Node;
    if(target.type==='Identifier'){
      if(!locals.has(target.name))refuse('"'+target.name+'" as a name to set');
    }else if(target.type.endsWith('MemberExpression')){
      const name=target.computed?(target.property.type==='NumericLiteral'?'0':undefined):target.property.name;
      if(name===undefined)refuse('a computed name');
      if(styled(target.object)){
        // x.style.color = 'red', x.dataset.state = 'on'. Not cssText, and neither holds an address or page text.
        const style=target.object.property.name==='style';
        if(style?!styles.has(name!):elementOnly.test(name!))refuse('"'+target.object.property.name+'.'+name+'"');
        if(!plainLiteral(node.right)||(style&&addressCss.test(String(node.right.value))))refuse('a style or a data attribute that is not a plain literal');
        expression(target.object);
      }else{
        if(name!=='0'&&!assignable.has(name!))refuse('"'+name+'" as a name to set');
        member(target);
      }
    }else refuse('this form of assignment');
    expression(node.right);
  };
  function expression(node:Node|null):void{
    if(!node)return;
    switch(node.type){
      case 'NumericLiteral':case 'BooleanLiteral':case 'NullLiteral':case 'RegExpLiteral':case 'BigIntLiteral':return;
      case 'StringLiteral':
        if(/url\(|image-set/i.test(node.value))refuse('an address in text');
        if(node.value.includes('${'))refuse('a name in ${...} form');
        return;
      case 'Identifier':
        if(locals.has(node.name)||globalValues.has(node.name)||globalFunctions.has(node.name))return;
        refuse('"'+node.name+'"');
        return;
      case 'MemberExpression':case 'OptionalMemberExpression':member(node);return;
      case 'CallExpression':case 'OptionalCallExpression':call(node);return;
      case 'NewExpression':
        if(node.callee.type!=='Identifier'||!newable.has(node.callee.name)||locals.has(node.callee.name))refuse('this "new"');
        node.arguments.forEach(expression);
        return;
      case 'AssignmentExpression':assignment(node);return;
      case 'BinaryExpression':case 'LogicalExpression':expression(node.left);expression(node.right);return;
      case 'UnaryExpression':
        if(node.operator==='delete')refuse('"delete"');
        expression(node.argument);return;
      case 'UpdateExpression':
        if(node.argument.type==='Identifier'&&locals.has(node.argument.name))return;
        refuse('this change');return;
      case 'ConditionalExpression':expression(node.test);expression(node.consequent);expression(node.alternate);return;
      case 'SequenceExpression':node.expressions.forEach(expression);return;
      case 'SpreadElement':expression(node.argument);return;
      case 'ArrayExpression':node.elements.forEach(expression);return;
      case 'ObjectExpression':
        for(const property of node.properties as Node[]){
          const name=property.type==='ObjectProperty'&&!property.computed?nameOf(property.key):undefined;
          if(name===undefined||!objectKeys.has(name))refuse('an object with this key');
          expression(property.value);
        }
        return;
      case 'ArrowFunctionExpression':case 'FunctionExpression':
        func(node);return;
      default:refuse(node.type==='ThisExpression'?'"this"':node.type==='TemplateLiteral'?'template text':'this form');
    }
  }
  function statement(node:Node|null):void{
    if(!node)return;
    switch(node.type){
      case 'Program':case 'BlockStatement':scope(node.body,node.type==='Program',()=>node.body.forEach(statement));return;
      case 'EmptyStatement':case 'BreakStatement':case 'ContinueStatement':return;
      case 'ExpressionStatement':expression(node.expression);return;
      case 'ReturnStatement':expression(node.argument);return;
      case 'IfStatement':expression(node.test);statement(node.consequent);statement(node.alternate);return;
      case 'VariableDeclaration':
        for(const declarator of node.declarations as Node[]){pattern(declarator.id);expression(declarator.init);}
        return;
      case 'FunctionDeclaration':
        func(node);return;
      case 'ForOfStatement':case 'ForInStatement':
        if(node.await)refuse('"await"');
        expression(node.right);
        scope(node.left.type==='VariableDeclaration'?[node.left]:[],false,()=>{if(node.left.type==='VariableDeclaration')statement(node.left);else pattern(node.left);statement(node.body);});
        return;
      case 'ForStatement':
        scope(node.init?.type==='VariableDeclaration'?[node.init]:[],false,()=>{
          if(node.init?.type==='VariableDeclaration')statement(node.init);else expression(node.init);
          expression(node.test);expression(node.update);statement(node.body);
        });
        return;
      case 'WhileStatement':expression(node.test);statement(node.body);return;
      default:refuse('this statement');
    }
  }
  try{statement(program);}catch(error){if(error instanceof Refused)return error.message;throw error;}
  return undefined;
}
