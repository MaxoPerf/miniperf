import {pagePredicateSchema,predicateSchema,type PageView,type Predicate} from './predicate.js';

type Test=Extract<Predicate,{version:2}>['cases'][number]['test'];
/** One rule of one test, as the oldest reader that can read it: version 1 when it uses nothing newer. */
export function rule(test:Test):Predicate {
  const old=test.kind==='text'&&!test.not||test.kind==='element'&&!test.not&&(test.is===undefined||test.is==='visible');
  return old?predicateSchema.parse({version:1,domain:'browser',cases:[{test:test.kind==='element'?{kind:'element',role:test.role,name:test.name}:test,value:true}]}):
    pagePredicateSchema.parse({version:2,domain:'browser',cases:[{test,value:true}]});
}
/** The same rule with the oldest version that can hold it. */
export function simplest(predicate:Predicate):Predicate {
  if(predicate.version!==2||predicate.cases.length!==1||predicate.cases[0].value!==true)return predicate;
  const parsed=rule(predicate.cases[0].test);
  return parsed;
}

const squash=(text:string)=>text.replace(/\s+/g,' ').trim();
const plain=(text:string)=>squash(text).toLowerCase().replace(/[“”„"'‘’`]/g,'');
const unquote=(text:string)=>{
  const found=/^["“„'‘`](.*)["”“'’`]$/.exec(squash(text));
  return found?squash(found[1]):squash(text);
};
const stateWords:Record<string,{is:'visible'|'present'|'enabled'|'checked';not?:true}>={
  visible:{is:'visible'},shown:{is:'visible'},displayed:{is:'visible'},showing:{is:'visible'},available:{is:'visible'},'on the page':{is:'visible'},
  hidden:{is:'visible',not:true},present:{is:'present'},there:{is:'present'},enabled:{is:'enabled'},active:{is:'enabled'},disabled:{is:'enabled',not:true},
  checked:{is:'checked'},ticked:{is:'checked'},selected:{is:'checked'},unchecked:{is:'checked',not:true},unticked:{is:'checked',not:true},
};
const nouns:Record<string,string[]>={button:['button'],link:['link'],field:['textbox','combobox','select'],input:['textbox'],textbox:['textbox'],checkbox:['checkbox'],
  heading:['heading'],box:['checkbox','textbox'],dropdown:['select','combobox'],radio:['radio'],tab:['tab']};
const plurals:Record<string,string>={buttons:'button',links:'link',headings:'heading',fields:'textbox',inputs:'textbox',checkboxes:'checkbox',boxes:'checkbox'};
const same=(text:string)=>{
  const op=/^(?:contains?|includes?|has|have|mentions?|says?|reads?)$/i.test(text)?'contains':/^(?:is|are|equals?|matches)$/i.test(text)?'equals':/^(?:starts? with|begins? with)$/i.test(text)?'startsWith':/^ends? with$/i.test(text)?'endsWith':undefined;
  return op;
};
const OPS='contains?|includes?|has|have|mentions?|says?|reads?|is|are|equals?|matches|starts? with|begins? with|ends? with';
const NOT='(?:does not|doesn\'t|doesnt|do not|don\'t|did not|is not|isn\'t|isnt|are not|aren\'t|has no|have no|not)';

/** The elements of a page view, as {role,name,state}. A view line is `[7] button "Name" disabled in "context"`. */
export function viewElements(page:PageView):{role:string;name:string}[] {
  const rows:{role:string;name:string}[]=[];
  for(const text of page.elements){
    const found=/^\[\d+\] (?:\(in a frame\) )?([^"]+?) "(.*?)"(?= (?:hidden|checked|unchecked|disabled|selected|current|pressed|not pressed|expanded|collapsed|options:|in ")|$)/.exec(text);
    if(found&&!found[2].endsWith('…'))rows.push({role:found[1],name:found[2]});
  }
  return rows;
}

/**
 * A condition with one clear reading, as a fixed rule, without a model: a text on the page, the address, the title, a number of elements, or
 * an element of the page view that the sentence names exactly. Anything else, or any doubt, is no answer (`undefined`).
 */
export function readCondition(question:string,page?:PageView):Predicate|undefined {
  const text=squash(question).replace(/^if\s+/i,'').replace(/[?!.]+$/,'').trim();
  if(!text||text.length>400)return;
  let found:RegExpExecArray|null;
  // The title or the address, with every usual verb, also negated.
  found=new RegExp('^(?:the\\s+)?(?:page\\s+)?(url|address|web address|page address|location|title)\\s+(?:of\\s+(?:the|this)\\s+page\\s+)?(?:('+NOT+')\\s+)?('+OPS+')\\s+(?:(not)\\s+)?(.+)$','i').exec(text);
  if(found){
    const op=same(found[3].toLowerCase()),want=unquote(found[5]);
    if(op&&want&&want.length<=512)
      return rule({kind:'page',field:/title/i.test(found[1])?'title':'url',op,text:want,...(found[2]||found[4])&&{not:true}});
  }
  found=new RegExp('^(?:the\\s+)?(?:page|screen|site|content)\\s+(?:('+NOT+')\\s+)?(?:contains?|includes?|shows?|has|says?|displays?|mentions?|reads?)\\s+(?:no\\s+)?(.+)$','i').exec(text);
  if(found&&found[2].length<=512&&!/^(?:a|an|any|more|less|no|the|it|so|that|this|something|anything|nothing)(?:\s|$)/i.test(found[2])){
    const no=!!found[1]||/\b(?:has|shows|contains|includes|displays)\s+no\s/i.test(text);
    // "says" and "has" take a quoted text: "the page says so" and "the page has a cart" name no text.
    const verb=/^(?:the\s+)?(?:page|screen|site|content)\s+(?:\S+\s+)?(?:\S+\s+)?(says?|has|reads?)\s/i.exec(text);
    // "The page shows Add to cart" with that name on one control of the view asks about the control. Quotes and "contains" ask about text.
    const shown=/\b(?:shows?|displays?)\s+[^"“'‘]/i.test(text)&&page?(()=>{
      const rows=new Map(viewElements(page).filter(row=>plain(row.name)===plain(found![2])).map(row=>[row.role+'\0'+row.name,row]));
      return rows.size===1?[...rows.values()][0]:undefined;
    })():undefined;
    if(shown)return rule({kind:'element',role:shown.role,name:shown.name,...no&&{not:true}});
    if(!verb||/^["“'‘]/.test(found[2]))return rule({kind:'text',contains:unquote(found[2]),...no&&{not:true}});
  }
  // A quoted text that is (not) on the page.
  found=new RegExp('^(?:the\\s+)?text\\s+(["“\'][^"”\']+["”\'])\\s+(?:is|appears|exists)(?:\\s+(not))?(?:\\s+(?:shown|visible|displayed|present|on the page))?(?:\\s+on the page)?$','i').exec(text);
  if(found)return rule({kind:'text',contains:unquote(found[1]),...found[2]&&{not:true}});
  found=/^(?:there (?:are|is)|the page (?:has|shows|contains)|(?:we )?(?:see|have))\s+(more than|at least|fewer than|less than|at most|no more than|exactly|only)?\s*(\d{1,4})\s+(buttons|links|headings|fields|inputs|checkboxes)(?:\s+on the page)?$/i.exec(text);
  if(found){
    const ops:Record<string,'>'|'>='|'<'|'<='|'=='>={'more than':'>','at least':'>=','fewer than':'<','less than':'<','at most':'<=','no more than':'<=',exactly:'==',only:'=='};
    return rule({kind:'count',role:plurals[found[3].toLowerCase()],op:ops[(found[1]??'exactly').toLowerCase()],n:Number(found[2])});
  }
  if(!page)return;
  // A named element and its state: "the Accept all cookies button is visible".
  const states=Object.keys(stateWords).sort((a,b)=>b.length-a.length).join('|');
  found=new RegExp('^(?:the\\s+)?(.+?)(?:\\s+(button|link|field|input|textbox|checkbox|heading|box|dropdown|radio|tab))?\\s+(?:is|are)\\s+(not\\s+)?('+states+')$','i').exec(text);
  if(!found)return;
  const name=plain(unquote(found[1])),noun=found[2]?.toLowerCase(),state=stateWords[found[4].toLowerCase()];
  const matches=viewElements(page).filter(row=>plain(row.name)===name&&(!noun||nouns[noun].some(role=>row.role.startsWith(role))));
  const unique=new Map(matches.map(row=>[row.role+'\0'+row.name,row]));
  if(unique.size!==1)return;
  const [{role,name:exact}]=[...unique.values()];
  const not=(found[3]?true:false)!==(state.not===true);
  return rule({kind:'element',role,name:exact,is:state.is,...not&&{not:true}});
}

/** Why a rule that names an element cannot be used, or nothing when every name is on the page or in the words of the author. */
export function unknownElement(predicate:Predicate,page:PageView|undefined,said:readonly string[]):string|undefined {
  if(!page||predicate.version===3||predicate.version!==2&&predicate.cases.every(item=>item.test.kind!=='element'))return;
  const known=viewElements(page),spoken=plain(said.join(' '));
  for(const {test} of predicate.cases){
    if(!('name' in test)||test.name===undefined)continue;
    if(known.some(row=>row.role===test.role&&row.name===test.name)||spoken.includes(plain(test.name)))continue;
    return test.role+' "'+test.name+'"';
  }
}
