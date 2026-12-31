// tier: integration
// What a provider that looks at the page may and may not do in one line: a repeated action, a hint, a picked element, a hidden control of a branch.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {launchBrowser} from '../dist/journey/browser.js';
import {heldRowSelector,pageView} from '../dist/journey/page-look.js';
import {compileLines} from '../dist/compiler/server.js';

async function world(t,html){
  const hits=[];
  const server=createServer((request,response)=>{hits.push(request.url);response.setHeader('content-type','text/html');response.end(html);}).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.closeAllConnections?.();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  await browser.page.goto(base+'/');
  return {base,hits,page:browser.page,signal:control.signal};
}
const line=(lineId,text,more={})=>({lineId,text,...more});
const refOf=(elements,pattern)=>{
  const row=elements.find(item=>pattern.test(item));
  assert.ok(row,'no element '+pattern+' in\n'+elements.join('\n'));
  return Number(/^\[(\d+)\]/.exec(row)[1]);
};
/** A provider that looks at the page and answers each round from the next reply. A reply sees the whole input of the round. */
function scripted(replies,log=[]){
  const queue=[...replies];
  return {replies:2,log,compile:async(...args)=>{
    log.push(args);
    const next=queue.shift();
    if(!next)throw Error('no reply left for '+String(args[0]).split('\n').at(-1));
    return typeof next==='function'?next(args[2]):next;
  }};
}
const compile=(w,lines,provider,extra={})=>compileLines({lines,page:w.page,runtime:{allowed:false},secrets:[],references:[],flows:[],pages:{},signal:w.signal,onEvent(){},provider,...extra});
const add='<title>Shop</title><button id="add" onclick="fetch(\'/hit\')">Add</button>';
const click=pattern=>input=>({click:{ref:refOf(input.view.elements,pattern)}});
const end={done:true,left:[]};

test('a second identical action of a line is not done and not saved, unless the line asks for it',{timeout:90_000},async t=>{
  // The page does not change after the click, and the provider clicks again.
  const w=await world(t,add);
  const again=await compile(w,[line('a','Put it in the basket')],scripted([input=>[click(/button "Add"/)(input),{continue:true}],input=>[click(/button "Add"/)(input),end]]));
  assert.equal(again.lines[0].status,'compiled',again.lines[0].error);
  assert.equal(again.lines[0].steps.length,1);
  assert.equal(w.hits.filter(url=>url==='/hit').length,1,'the page got one click');

  // Twice in one answer.
  const same=await compile(w,[line('a','Put it in the basket')],scripted([input=>[click(/button "Add"/)(input),click(/button "Add"/)(input),end]]));
  assert.equal(same.lines[0].steps.length,1);
  assert.equal(w.hits.filter(url=>url==='/hit').length,2);

  // Only a provider that goes on with it again is refused, loudly.
  const insist=await compile(w,[line('a','Put it in the basket')],scripted([input=>[click(/button "Add"/)(input),{continue:true}],input=>[click(/button "Add"/)(input),{continue:true}],input=>[click(/button "Add"/)(input),{continue:true}]]));
    assert.equal(insist.lines[0].status,'failed');
  assert.match(insist.lines[0].error,/done already, and the line does not ask for it twice/);
  assert.equal(w.hits.filter(url=>url==='/hit').length,3,'one more click, and none for the repeats');

  // The line says it: twice, double, two times, again, 3 times.
  for(const [text,times] of [['Put it in the basket twice',2],['Put it in the basket two times',2],['Put it in the basket again',2],['Put it in the basket 3 times',3]]){
    const before=w.hits.length;
    const asked=await compile(w,[line('a',text)],scripted([input=>[...Array(times).fill(click(/button "Add"/)(input)),end]]));
    assert.equal(asked.lines[0].steps.length,times,text);
    assert.equal(w.hits.length-before,times,text);
  }
});

test('the same action on another element is no repeat, and a repeated check is not either',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button id="a" onclick="fetch(\'/a\')">One</button><button id="b" onclick="fetch(\'/b\')">Two</button><p>Done</p>');
  const out=await compile(w,[line('a','Click One then click Two')],scripted([input=>[click(/button "One"/)(input),click(/button "Two"/)(input),end]]));
  assert.equal(out.lines[0].steps.length,2,out.lines[0].error);
  assert.deepEqual(w.hits.filter(url=>url!=='/'),['/a','/b']);
});

// Bug: the second "Add note" of "add Butter and Jam" was dropped as a repeat, so Jam was typed and never added.
// Fix: the same button after something new was entered is another click.
test('the same button after a new entry is clicked again, and without one it is not',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Notes</title><label>New note <input id="note"></label><button id="add" onclick="fetch(\'/add?\'+document.getElementById(\'note\').value)">Add note</button>');
  const type=value=>input=>({type:{ref:refOf(input.view.elements,/textbox "New note"/),value}}),add=click(/button "Add note"/);
  const two=await compile(w,[line('a','Add Butter and Jam as two separate notes')],scripted([input=>[type('Butter')(input),add(input),type('Jam')(input),add(input),end]]));
  assert.equal(two.lines[0].steps.length,4,two.lines[0].error);
  assert.deepEqual(w.hits.filter(url=>url.startsWith('/add')),['/add?Butter','/add?Jam']);
  // The provider does all of it once more in the next answer: nothing is entered twice.
  w.hits.length=0;
  const again=await compile(w,[line('a','Add Butter and Jam as two separate notes')],scripted([
    input=>[type('Butter')(input),add(input),type('Jam')(input),add(input),{continue:true}],
    input=>[type('Jam')(input),add(input),end]]));
  assert.equal(again.lines[0].steps.length,4,again.lines[0].error);
  assert.deepEqual(w.hits.filter(url=>url.startsWith('/add')),['/add?Butter','/add?Jam']);
});

test('a button is not pressed again because something else was entered since',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button id="buy" onclick="fetch(\'/buy\')">Add mug</button><label>Coupon <input id="code"></label>');
  const buy=click(/button "Add mug"/),code=input=>({type:{ref:refOf(input.view.elements,/textbox "Coupon"/),value:'SAVE10'}});
  const twice=await compile(w,[line('a','Put the mug in the cart and enter SAVE10 as coupon')],scripted([input=>[buy(input),code(input),{continue:true}],input=>[buy(input),code(input),end],()=>[end]]));
  assert.equal(twice.lines[0].steps.length,2,twice.lines[0].error);
  const late=await compile(w,[line('a','Buy the mug and write SAVE10 as coupon')],scripted([input=>[buy(input),{continue:true}],input=>[code(input),buy(input),end]]));
  assert.equal(late.lines[0].steps.length,2,late.lines[0].error);
  assert.equal(w.hits.filter(url=>url==='/buy').length,2,'one click for each line');
});

// Bug: "add the mug" with two mugs on the page was compiled to the first one when the AI did not ask.
// Fix: the line comes back once with the names of the equal controls, and nothing is clicked before that.
test('one of several equal controls is asked back once before it is used',{timeout:90_000},async t=>{
  const item=name=>'<article><h2>'+name+'</h2><button onclick="fetch(\'/add?'+name.split(' ')[0]+'\')">Add to cart</button></article>';
  const w=await world(t,'<title>Shop</title>'+item('Stoneware Mug')+item('Enamel Mug')+item('Linen Apron'));
  const add=name=>click(new RegExp('button "Add to cart" in "'+name));
  const added=()=>w.hits.splice(0).filter(url=>url.startsWith('/add'));
  let note='',before;
  const asked=await compile(w,[line('a','Add the mug to the cart')],scripted([input=>[add('Stoneware')(input),end],input=>{note=JSON.stringify(input);before=added();return [{ask:{question:'Which mug?',choices:['Stoneware Mug','Enamel Mug']}}];}]));
  assert.notEqual(asked.lines[0].status,'compiled');
  assert.deepEqual(before,[],'nothing was clicked before the question');
  assert.match(note,/2 controls are called the same/);assert.match(note,/Stoneware Mug.*Enamel Mug/);assert.doesNotMatch(note,/as well: in[^.]*Linen/);
  // Words such as "the" and "to" in the text of a card settle nothing.
  const cards=await world(t,'<title>Shop</title>'+item('Stoneware Mug Made for the morning, good to hold.')+item('Enamel Mug Blue.'));
  let rounds=0;
  await compile(cards,[line('a','Add the mug to the cart')],scripted([input=>{rounds++;return [add('Stoneware')(input),end];},input=>{rounds++;return [add('Stoneware')(input),end];}]));
  assert.equal(rounds,2);
  // The provider is sure, and says so by giving the same answer again.
  const sure=await compile(w,[line('a','Add the mug to the cart')],scripted([input=>[add('Enamel')(input),end],input=>[add('Enamel')(input),end]]));
  assert.equal(sure.lines[0].status,'compiled',sure.lines[0].error);assert.deepEqual(added(),['/add?Enamel']);
  // Bug: "Click #enamel" was asked back, although the selector in the line names one element.
  const ids=await world(t,'<title>Shop</title>'+['stone','enamel'].map(id=>'<article><h2>'+id+' mug</h2><button id="'+id+'" onclick="fetch(\'/add?'+id+'\')">Add to cart</button></article>').join(''));
  const own=await compile(ids,[line('a','Click #enamel')],scripted([input=>[click(/button "Add to cart" in "enamel/)(input),end]]));
  assert.equal(own.lines[0].status,'compiled',own.lines[0].error);assert.deepEqual(ids.hits.filter(url=>url.startsWith('/add')),['/add?enamel']);
  // A line that says which one costs no second answer.
  for(const text of ['Add the enamel mug to the cart','Click the second Add to cart']){
    const clear=await compile(w,[line('a',text)],scripted([input=>[add('Enamel')(input),end]]));
    assert.equal(clear.lines[0].status,'compiled',clear.lines[0].error);assert.deepEqual(added(),['/add?Enamel']);
  }
});

// Bug: "a thank you message pops up" could never be proved when the message says it in other words and is gone again.
// Fix: a line that names the kind of message takes the words of the page. A line that gives the words keeps to them.
test('a line that names a kind of message takes the words of the message that is gone',{timeout:90_000},async t=>{
  const page=words=>'<title>News</title><button id="go" onclick="const p=document.createElement(\'p\');p.setAttribute(\'role\',\'status\');p.textContent=\''+words+'\';document.body.append(p);setTimeout(()=>p.remove(),150)">Subscribe</button>';
  const run=async(words,text,shown)=>{
    const w=await world(t,page(words));
    const shows=()=>[{shown},end];
    return (await compile(w,[line('a',text)],scripted([input=>[click(/button "Subscribe"/)(input),{continue:true}],shows,shows,shows,shows]))).lines[0];
  };
  const kind=await run('You are on the list','Subscribe and check that a thank you message pops up','You are on the list');
  assert.equal(kind.status,'compiled',kind.error);
  assert.equal(kind.steps.at(-1).wait.message,'You are on the list');
  // A message of two sentences: a run compares one sentence, so the longest is kept.
  const two=await run('Thanks! You are on the list.','Subscribe and see that it worked','Thanks! You are on the list.');
  assert.equal(two.status,'compiled',two.error);
  assert.equal(two.steps.at(-1).wait.message,'You are on the list.');
  // A wait that was guessed first does not keep the line from being done, a failed check of something else does.
  const guess=async(text,css,shown='You are on the list')=>{
    const w=await world(t,page('Thanks! You are on the list.'));
    return (await compile(w,[line('a',text)],scripted([input=>[click(/button "Subscribe"/)(input),{wait:{css,condition:'visible',timeout:'1s'}},end],()=>[{shown},end],()=>[{shown},end],()=>[{shown},end],()=>[{shown},end]]))).lines[0];
  };
  assert.equal((await guess('Subscribe and verify it says You are on the list','p:has-text("You are on the list")')).status,'compiled');
  assert.equal((await guess('Subscribe and check that a confirmation appears','text=Confirmation','Thanks! You are on the list.')).status,'compiled');
  assert.equal((await guess('Subscribe and verify it says You are on the list and it says Total 10','p:has-text("Total 10")')).status,'failed');
  assert.equal((await guess('Subscribe and check that a confirmation appears','.confirmation:has-text("Total 49")','Thanks! You are on the list.')).status,'failed');
  for(const [words,text,shown] of [
    ['You are on the list','Subscribe and check that the message says Paid','You are on the list'],
    ['You are on the list','Subscribe and check that the confirmation "Paid" appears','You are on the list'],
    ['You are on the list','Subscribe and check that no confirmation appears','You are on the list'],
    ['Subscription failed','Subscribe and check that a confirmation appears','Subscription failed'],
    ['You are on the list','Subscribe and check that a confirmation appears','on the list'],
    // A message that denies or is not done yet, and a claim that says more than the kind of the message.
    ['Subscription is not confirmed','Subscribe and check that a confirmation appears','Subscription is not confirmed'],
    ['Thank you. Your card was declined.','Subscribe and check that a thank you message appears','Thank you. Your card was declined.'],
    ['Sending your request','Subscribe and check that a thank you message appears','Sending your request'],
    ['Thanks for joining',"Subscribe and check that a success message doesn't appear",'Thanks for joining'],
    ['Thanks for joining','Subscribe and check that the confirmation never appears','Thanks for joining'],
    ['Order received','Subscribe and check that the confirmation shows the total 49 EUR','Order received'],
    ['Order received','Subscribe and check that the confirmation number ORD-5 is shown','Order received'],
    ['Added to cart','Subscribe and check that the cart total is 10','cart']])
    assert.equal((await run(words,text,shown)).status,'failed',text+' / '+shown);
});

test('the provider may say that the target changes from run to run, and the hint reaches the caller',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Login</title><button id="go" onclick="fetch(\'/hit\')">Sign in</button>');
  const hint={instruction:'Click the sign in button',why:'the label changes'};
  const out=await compile(w,[line('a','Press the button that signs me in, whatever it is called today')],scripted([input=>[{varies:hint},click(/button "Sign in"/)(input),end]]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.deepEqual(out.lines[0].runtimeHint,hint);
  assert.equal(out.lines[0].steps.length,1);
  // No hint, no field. A hint with a credential in it is dropped.
  const none=await compile(w,[line('a','Use the sign in control')],scripted([input=>[click(/button "Sign in"/)(input),end]]));
  assert.equal(none.lines[0].runtimeHint,undefined);
  const secret=await compile(w,[line('a','Use the sign in control')],scripted([input=>[{varies:{instruction:'Sign in with the token sk-abcdefghijklmnopqrstuvwxyz123456',why:'x'}},click(/button "Sign in"/)(input),end]]));
  assert.equal(secret.lines[0].runtimeHint,undefined);
});

test('a hidden control that a branch names is listed for the branch, and never for a line outside it',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Home</title><h1>Welcome</h1><div id="promo" hidden><button id="x" onclick="fetch(\'/closed\')">Close promo popup</button></div><a id="gone" style="display:none" href="/old">Old offer</a><button id="show">Show</button>');
  const plain=await pageView(w.page,[],24*1024);
  assert.ok(!plain.view.elements.some(item=>/Close promo popup/.test(item)),'a view lists what is shown');
  const off=await pageView(w.page,[],24*1024,true);
  assert.ok(off.view.elements.some(item=>/^\[\d+\] button "Close promo popup" hidden$/.test(item)),off.view.elements.join('\n'));
  assert.ok(off.view.elements.some(item=>/^\[\d+\] link "Old offer" hidden$/.test(item)));
  assert.ok(!off.view.elements.some(item=>/button "Show" hidden/.test(item)),'a shown control is not marked');
  await plain.dispose();await off.dispose();

  // The branch compiles from the page without acting on it. Outside a branch the line has no such control to act on.
  const log=[];
  const provider=Object.assign(scripted([click(/button "Close promo popup" hidden/)].map(pick=>input=>[pick(input),end]),log),{compilePredicate:async()=>({kind:'compiled',predicate:{version:2,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Close promo popup',is:'visible'},value:true}]}})});
  const branch=await compile(w,[line('a','If the promo popup is shown:'),line('b','Click Close promo popup',{depth:1})],provider);
  assert.equal(branch.lines[1].status,'compiled',branch.lines.map(item=>item.error).join());
  assert.equal(branch.lines[1].notRun,true);
  assert.deepEqual(branch.lines[1].steps,[{click:{css:'#x'}}]);
  assert.ok(!w.hits.includes('/closed'),'the branch did not run');
  const outside=await compile(w,[line('a','Click Close promo popup')],scripted([input=>{
    assert.ok(!input.view.elements.some(item=>/Close promo popup/.test(item)),'a line outside a branch sees what is shown');
    return {cannot:{reason:'the page does not show it',instead:'open it first'}};
  }]));
  assert.equal(outside.lines[0].status,'failed');
  assert.ok(!w.hits.includes('/closed'));
});

test('a picked element is the target of every action of the line on an element',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Form</title><input id="a" aria-label="First"><input id="b" aria-label="Second"><select id="s" aria-label="Size"><option>S</option><option>M</option></select>'+
    '<input id="c" type="checkbox" aria-label="Agree"><button id="h" onmouseover="fetch(\'/hover\')">Info</button>');
  const pin=id=>[{by:'id',value:id}];
  const run=async(text,id,reply)=>{
    const seen=[];
    const out=await compile(w,[line('a',text,{pin:pin(id)})],scripted([input=>{seen.push(input.pinned,input.view.elements.find(item=>item.startsWith('['+input.pinned+']')));return [reply,end];}]));
    return {out,seen};
  };
  // The provider names another element in its answer: the picked one is used.
  const type=await run('Type Ada into the field','b',{type:{ref:1,value:'Ada'}});
  assert.equal(type.out.lines[0].status,'compiled',type.out.lines[0].error);
  assert.deepEqual(type.out.lines[0].steps,[{type:{css:'#b',value:'Ada'}}]);
  assert.match(type.seen[1],/\(picked by the user\)/);
  const select=await run('Choose M in the list','s',{select:{ref:1,option:'M'}});
  assert.deepEqual(select.out.lines[0].steps,[{select:{css:'#s',option:'M'}}],select.out.lines[0].error);
  const check=await run('Tick the agree box','c',{click:{ref:1}});
  assert.deepEqual(check.out.lines[0].steps.map(step=>Object.keys(step)[0]),['click'],check.out.lines[0].error);
  assert.match(JSON.stringify(check.out.lines[0].steps),/#c/);
  const hover=await run('Hover over the info button','h',{hover:{ref:1}});
  assert.match(JSON.stringify(hover.out.lines[0].steps),/#h/,hover.out.lines[0].error);
  // A pick may also be an XPath or the words of the element. Words that fit two elements pick none.
  for(const [by,value] of [['xpath','//*[@id="h"]'],['text','Info']]){
    const picked=await compile(w,[line('a','Hover over the info button',{pin:[{by,value}]})],scripted([input=>{assert.ok(input.pinned>0,by);return [{hover:{ref:1}},end];}]));
    assert.match(JSON.stringify(picked.lines[0].steps),/#h/,by+' '+picked.lines[0].error);
  }
  // A pick that is not on the page now stops the line.
  const gone=await compile(w,[line('a','Type Ada into the field',{pin:pin('missing')})],scripted([]));
  assert.equal(gone.lines[0].status,'failed');
  assert.match(gone.lines[0].error,/not on the page now/);
});

test('"Sign in as jane" without a password types the name and clicks, and names nothing as left',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Login</title><label>User <input id="user"></label><button id="go" onclick="fetch(\'/in\')">Sign in</button>');
  const out=await compile(w,[line('a','Sign in as jane')],scripted([input=>[{type:{ref:refOf(input.view.elements,/"User"/),value:'jane'}},click(/button "Sign in"/)(input),end]]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.deepEqual(out.lines[0].steps,[{type:{css:'#user',value:'jane'}},{click:{css:'#go'}}]);
  // A part of the line that is left is not compiled away.
  const left=await compile(w,[line('a','Sign in as jane')],scripted([input=>[click(/button "Sign in"/)(input),{done:true,left:['type the name jane']}]]));
  assert.equal(left.lines[0].status,'failed');
  assert.match(left.lines[0].error,/type the name jane/);
});

test('the guidance of a line is a source of the values it types, and no other value is',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Search</title><label>Query <input id="q"></label>');
  const field=input=>refOf(input.view.elements,/"Query"/);
  const guided=await compile(w,[line('a','Fill the query box',{guidance:['Use the word telescope']})],scripted([input=>[{type:{ref:field(input),value:'telescope'}},end]]));
  assert.equal(guided.lines[0].status,'compiled',guided.lines[0].error);
  assert.deepEqual(guided.lines[0].steps,[{type:{css:'#q',value:'telescope'}}]);
  // A word that neither the line nor its guidance wrote is refused, and the provider is told why.
  const told=[];
  const invented=await compile(w,[line('a','Fill the query box',{guidance:['Use the word telescope']})],scripted([input=>[{type:{ref:field(input),value:'microscope'}},end],
    input=>{told.push(input.note);return [{type:{ref:field(input),value:'telescope'}},end];}]));
  assert.equal(invented.lines[0].status,'compiled',invented.lines[0].error);
  assert.match(told[0],/Write the text to type in the line/);
  assert.deepEqual(invented.lines[0].steps,[{type:{css:'#q',value:'telescope'}}]);
});

test('an answer that types a value of an earlier line is told why it is refused',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Orders</title><label>Filter <input id="f"></label>');
  const told=[];
  const out=await compile(w,[line('a','Press Enter in the filter box')],scripted([input=>[{type:{ref:refOf(input.view.elements,/"Filter"/),value:'${FIRST}'}},end],
    input=>{told.push(input.note);return [{press:{ref:refOf(input.view.elements,/"Filter"/),key:'Enter'}},end];}]));
  assert.match(told[0],/does not name \$\{FIRST\}/);
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.deepEqual(out.lines[0].steps,[{press:{css:'#f',key:'Enter'}}]);
});

test('a refusal of a line has no file and line number in front, and its reason ends with a full stop before the advice',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><h1>Welcome</h1>');
  for(const reason of ['no such button','The page has no such button.']){
    const out=await compile(w,[line('a','Open the hidden door')],scripted([[{cannot:{reason,instead:'Name a button on the page'}}]]));
    assert.equal(out.lines[0].status,'failed');
    assert.doesNotMatch(out.lines[0].error,/lines\.yaml:\d+/);
    assert.match(out.lines[0].error,/cannot be done\. Answer of the AI: (?:no such button|The page has no such button)\. Instead: Name a button on the page/);
  }
});

test('page code of the provider stops the call, or runs and goes on when the caller says so',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button>One</button><button>Two</button><p id="done">Done</p>');
  const code="for (const b of document.querySelectorAll('button')) b.dataset.checked = 'yes';";
  const replies=()=>[()=>[{script:{code}},end],input=>[{assertText:{css:'#done',expected:'Done'}},end]];
  const lines=[line('a','For every button on the page, set its data-checked attribute to yes'),line('b','Check that the page shows Done')];
  const marked=()=>w.page.evaluate("document.querySelectorAll('[data-checked=\"yes\"]').length");
  const held=await compile(w,lines,scripted(replies()));
  assert.deepEqual(held.lines.map(row=>[row.lineId,row.status,row.needsReview]),[['a','compiled',true]]);
  assert.equal(await marked(),0);
  const run=await compile(w,lines,scripted(replies()),{scripts:'run'});
  assert.deepEqual(run.lines.map(row=>[row.lineId,row.status,row.needsReview]),[['a','compiled',true],['b','compiled',undefined]]);
  assert.equal(run.lines[0].steps[0].scriptEval.code,code);
  assert.equal(await marked(),2);
  const bad=await compile(w,lines,scripted([()=>[{script:{code:"document.querySelector('button')['cl'+'ick']()"}},end],()=>[{script:{code:"document.querySelector('button')['cl'+'ick']()"}},end]]),{scripts:'run'});
  assert.notEqual(bad.lines[0].status,'compiled');
});

test('a corrected page script takes the place of one that was false, a weaker one does not',{timeout:90_000},async t=>{
  const table=last=>'<title>Orders</title><table><tbody><tr><td>ORD-1</td><td>Shipped</td><td><a href="#1">View</a></td></tr><tr><td>ORD-2</td><td>Open</td><td>'+last+'</td></tr></tbody></table>';
  const rows="[...document.querySelectorAll('tr')]",view=".some(a => a.textContent.trim() === 'View')";
  // The texts of the cells run together, so the word border after the number is not there.
  const broken="(() => { const rows = "+rows+".filter(r => /ORD-\\d+\\b/.test(r.textContent)); return rows.length > 0 && rows.every(r => [...r.querySelectorAll('a')]"+view+"); })()";
  const right="(() => { const rows = "+rows+"; return rows.length > 0 && rows.every(r => [...r.querySelectorAll('a')]"+view+"); })()";
  const check=expression=>()=>[{line:'check'},{scriptCheck:{expression}},end];
  const lines=[line('a','For each order in the table, check that its row contains a View link')];
  const ok=await compile(await world(t,table('<a href="#2">View</a>')),lines,scripted([check(broken),check(right)]),{scripts:'run'});
  assert.equal(ok.lines[0].status,'compiled',ok.lines[0].error);
  assert.equal(ok.lines[0].steps.length,1);
  const w=await world(t,table('none'));
  for(const weaker of [rows+".some(r => [...r.querySelectorAll('a')]"+view+")",rows+".every(r => r.textContent.length > 0)"]){
    const out=await compile(w,lines,scripted([check(right),check(weaker)]),{scripts:'run'});
    assert.equal(out.lines[0].status,'failed',weaker);
  }
});

test('page code that broke is done again by corrected page code',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button>One</button><button>Two</button>');
  const code=css=>"document.querySelectorAll('"+css+"')[1].dataset.checked = 'yes';";
  const out=await compile(w,[line('a','Set the data-checked attribute of the second button to yes')],scripted([()=>[{script:{code:code('a.none')}},end],()=>[{script:{code:code('button')}},end]]),{scripts:'run'});
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.equal(await w.page.evaluate("document.querySelectorAll('[data-checked=\"yes\"]').length"),1);
});

test('a computed check of the provider is page code too: held by default, run when the caller says so',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button>One</button><button>Two</button>');
  const expression="[...document.querySelectorAll('button')].every(b => b.textContent.trim().length === 3 && !(document.title += '!').endsWith('??'))";
  const replies=()=>[()=>[{scriptCheck:{expression}},end]];
  const lines=[line('a','Check that every button has a name of three letters')];
  const held=await compile(w,lines,scripted(replies()));
  assert.deepEqual(held.lines.map(row=>[row.status,row.needsReview]),[['compiled',true]]);
  assert.equal(await w.page.title(),'Shop');
  const run=await compile(w,lines,scripted(replies()),{scripts:'run'});
  assert.deepEqual(run.lines.map(row=>[row.status,row.needsReview]),[['compiled',true]]);
  assert.equal(await w.page.title(),'Shop!!');
  const wrong=await compile(w,lines,scripted([()=>[{scriptCheck:{expression:"document.querySelectorAll('button').length === 3"}},end],()=>[{scriptCheck:{expression:"document.querySelectorAll('button').length === 3"}},end]]),{scripts:'run'});
  assert.notEqual(wrong.lines[0].status,'compiled');
});

test('a field of a branch that does not run is found, nothing is typed, and the answer has to be whole',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Login</title><h1>Welcome</h1><button id="in" onclick="fetch(\'/in\')">Sign in</button><div hidden><label>Coupon number <input id="coupon"></label></div>');
  const log=[],otp=input=>({type:{ref:refOf(input.view.elements,/"Coupon number" hidden/),value:'123456'}});
  const provider=Object.assign(scripted([input=>[otp(input),{continue:true}],input=>{assert.match(input.note,/branch that does not run/);return [otp(input),end];}],log),
    {compilePredicate:async()=>({kind:'compiled',predicate:{version:2,domain:'browser',cases:[{test:{kind:'element',role:'textbox',name:'Coupon number',is:'visible'},value:true}]}})});
  const out=await compile(w,[line('a','If the coupon number field is shown:'),line('b','Type 123456 into the coupon number field',{depth:1})],provider);
  assert.equal(out.lines[0].error,undefined);
  assert.deepEqual([out.lines[1].status,out.lines[1].notRun,out.lines[1].steps,out.lines[1].error],['compiled',true,[{type:{css:'#coupon',value:'123456'}}],undefined]);
  assert.equal(await w.page.locator('#coupon').inputValue(),'');
  assert.ok(!w.hits.includes('/in'));
});

test('a wait for something that left the page keeps the selector it had, and a guess that never matched is refused',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><h1>Shop</h1><div id="load" class="spin">Loading your orders</div>');
  const out=await compile(w,[line('a','Wait for the loading note to disappear')],scripted([async input=>{
    const ref=refOf(input.view.elements,/Loading your orders/);
    await w.page.evaluate(()=>document.querySelector('#load').remove());
    return [{wait:{ref,condition:'hidden'}},end];
  }]));
  assert.equal(out.lines[0].error,undefined);
  assert.deepEqual([out.lines[0].steps[0].wait.css,out.lines[0].steps[0].wait.condition],['#load','notvisible']);
  const notes=[];
  const guess=input=>{notes.push(input.note);return [{wait:{css:'.xyzzy',condition:'hidden'}},end];};
  const bad=await compile(w,[line('a','Wait for the loading note to disappear')],scripted([guess,guess,guess,guess,guess]));
  assert.equal(bad.lines[0].status,'failed');
  assert.match(notes[1],/nothing matches \.xyzzy now, so this proves nothing/);
});

test('a line that waits for something to come up is not done by a wait for something else to go away',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><div id="spin">Loading</div><p id="r" style="display:none">Search results</p>');
  const notes=[];
  const out=await compile(w,[line('a','Wait until the search results appear')],scripted([
    input=>[{wait:{ref:refOf(input.view.elements,/Loading/),condition:'hidden'}},end],
    async input=>{notes.push(input.note);await w.page.evaluate(()=>{document.querySelector('#spin').remove();document.querySelector('#r').style.display='';});return [{wait:{css:'p:has-text("Search results")',condition:'visible'}},end];}]));
  assert.equal(out.lines[0].error,undefined);
  assert.equal(out.lines[0].steps[0].wait.condition,'visible');
  assert.match(notes[0],/waits for something to come up/);
});

test('a wait for a css that the page never had is looked at once more, and then left to the run',{timeout:120_000},async t=>{
  const w=await world(t,'<title>Shop</title><h1>Shop</h1><script>setTimeout(()=>{const p=document.createElement("p");p.id="m";p.textContent="Settings saved";document.body.append(p)},900)</script>');
  const guess={wait:{css:'.settings-saved',condition:'visible',timeout:'2s'}};
  const found=await compile(w,[line('a','Wait up to 2s for the settings saved message to show')],scripted([()=>[guess,end],input=>[{wait:{ref:refOf(input.view.elements,/Settings saved/),condition:'visible',timeout:'2s'}},end]]));
  assert.deepEqual([found.lines[0].error,found.lines[0].steps[0]?.wait.css],[undefined,'#m']);
  const kept=await compile(w,[line('a','Wait up to 2s for the settings saved message to show')],scripted([()=>[guess,end],()=>[guess,end]]));
  assert.deepEqual([kept.lines[0].error,kept.lines[0].steps[0]?.wait.css],[undefined,'.settings-saved']);
});

test('a scroll to an element that has only its words runs on the page, by ref and by a selector with words',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Guide</title><h1>Guide</h1><div style="height:3000px"></div><h2>Reviews</h2><p>Nice</p><div style="height:3000px"></div><a href="#end">Conclusion</a>');
  const seen=text=>w.page.evaluate(words=>{const box=[...document.querySelectorAll('a,h2')].find(el=>el.textContent===words).getBoundingClientRect();return box.top>=0&&box.bottom<=innerHeight;},text);
  let out=await compile(w,[line('a','Scroll to the Conclusion link')],scripted([input=>[{scroll:{ref:refOf(input.view.elements,/"Conclusion"/)}},end]]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.match(out.lines[0].steps[0].scriptEval.code,/=== "Conclusion"/);
  assert.ok(await seen('Conclusion'));
  out=await compile(w,[line('b','Scroll to the Reviews heading')],scripted([[{scroll:{css:'h2:has-text("reviews")'}},end]]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.ok(await seen('Reviews'));
});

test('a repeated action later in a line gets its own note after the line went on',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Shop</title><button id="add">Add</button><button id="pay">Check out</button>');
  const add=click(/button "Add"/),pay=click(/button "Check out"/);
  const out=await compile(w,[line('a','Add a product to the basket and check out')],scripted([
    input=>[add(input),{continue:true}],input=>[add(input),{continue:true}],input=>[pay(input),{continue:true}],input=>[pay(input),{continue:true}],input=>[{done:true,left:[]}]]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.equal(out.lines[0].steps.length,2);
});

// Bug: a form with several pages has the same "Next" on each. The second click was taken for a repeated answer and the line failed.
// Fix: such a button is meant again once something was filled in or chosen after its last click.
test('the Next button of a form with several pages is clicked on each page that was filled in',{timeout:90_000},async t=>{
  const wizard='<title>Join</title><div id="p1"><label>Name <input id="n"></label></div><div id="p2" hidden><label><input type="checkbox" id="sat">Saturday</label></div><div id="p3" hidden>Review</div>'+
    '<button id="next" onclick="const p=[1,2,3].find(i=>!document.getElementById(\'p\'+i).hidden);if(p<3){document.getElementById(\'p\'+p).hidden=true;document.getElementById(\'p\'+(p+1)).hidden=false;}">Next</button>';
  const w=await world(t,wizard);
  const next=click(/button "Next"/),type=input=>({type:{ref:refOf(input.view.elements,/textbox "Name"/),value:'Noa'}});
  const done=await compile(w,[line('a','Apply as Noa for Saturday and go to the review')],scripted([
    input=>[type(input),next(input),{continue:true}],input=>[click(/checkbox "Saturday"/)(input),next(input),{continue:true}],[end]]));
  assert.equal(done.lines[0].status,'compiled',done.lines[0].error);
  assert.equal(done.lines[0].steps.length,4);
  assert.equal(await w.page.locator('#p3').isVisible(),true);
  // Nothing new was entered since: that is the same answer twice.
  const again=await world(t,wizard);
  const twice=await compile(again,[line('a','Enter Noa and go on')],scripted([input=>[type(input),next(input),{continue:true}],input=>[next(input),end]]));
  assert.equal(twice.lines[0].steps.length,2);
});
test('the expected text may end with the full stop of the page, and a text that starts with the whole claim proves it',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Hall</title><p id="free">7 dates are still free this spring.</p><p id="other">3 dates are taken.</p>');
  const text='Check that 7 dates are still free this spring',ref=input=>refOf(input.view.elements,/7 dates/);
  for(const step of [input=>({assertText:{ref:ref(input),expected:'7 dates are still free this spring.'}}),input=>({checkText:{ref:ref(input),startsWith:'7 dates are still free this spring'}})]){
    const got=await compile(w,[line('a',text)],scripted([input=>[{line:'check'},step(input),end]]));
    assert.equal(got.lines[0].status,'compiled',got.lines[0].error);
  }
});

// Bug: "highest first" needs two clicks on the column header. The second was dropped as a repeated answer, and the list stayed sorted the wrong way without a word.
// Fix: a line that orders a sorting may click the header again after it saw what the first click did.
test('a column header is clicked a second time when the line wants the other order',{timeout:90_000},async t=>{
  const table='<title>Orders</title><table><tr><th><a id="total" href="#" onclick="const d=this.dataset;d.dir=d.dir===\'asc\'?\'desc\':\'asc\';document.getElementById(\'dir\').textContent=d.dir;return false">Total</a></th></tr></table><p id="dir">none</p><button id="add" onclick="fetch(\'/hit\')">Add</button><button>+</button><button>Margherita</button>';
  const total=click(/link "Total"/),add=click(/button "Add"/);
  for(const text of ['Sort orders by total, highest first','show the most expensive orders at the top','order by Total descending']){
    const w=await world(t,table);
    const got=await compile(w,[line('a',text)],scripted([input=>[total(input),{continue:true}],input=>[total(input),end]]));
    assert.equal(got.lines[0].steps?.length,2,text+' '+got.lines[0].error);
    assert.equal(await w.page.locator('#dir').textContent(),'desc');
  }
  // Two in one answer, a line without a sorting, and a control that is no column header stay one click.
  for(const [text,pick,answers] of [['Sort orders by total',total,input=>[[total(input),total(input),end]]],['Open the total',total],['Add the order and show the highest first',add],['Add the cheapest one first',click(/button "\+"/)],['Order the pizza delivered by noon',click(/button "Margherita"/)]]){
    const w=await world(t,table);
    const got=await compile(w,[line('a',text)],scripted(answers?[input=>answers(input)[0]]:[input=>[pick(input),{continue:true}],input=>[pick(input),end]]));
    assert.equal(got.lines[0].steps?.length,1,text);
  }
});

// Bug: "5/6/2027" was typed as one of its two readings without a word, the one wrong step without a message in 458 hidden sentences.
// Fix: MiniPerf refuses the choice, and the AI asks which day is meant.
test('a date that can be read two ways is asked about, never chosen',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Event</title><label>Event date <input type="date" id="date"></label>');
  const type=value=>input=>({type:{ref:refOf(input.view.elements,/Event date/),value}});
  const asked=await compile(w,[line('a','Set the event date to 5/6/2027')],scripted([input=>[type('2027-06-05')(input),end],
    input=>{assert.match(input.note,/2027-06-05 or 2027-05-06/);return [{ask:{question:'Which day is meant?',choices:['5 June 2027','6 May 2027']}}];}]));
  assert.notEqual(asked.lines[0].status,'compiled');
  assert.equal(await w.page.locator('#date').inputValue(),'','nothing was typed');
  const clear=await compile(w,[line('a','Set the event date to 15/6/2027')],scripted([input=>[type('2027-06-15')(input),end]]));
  assert.equal(clear.lines[0].status,'compiled',clear.lines[0].error);
});

// Bug: "not suspended or invited, his status must be Active" stayed a question for AI, and the replay answered "uncertain".
// Fix: a line that names its state is sent back once, to be checked by that state.
test('a claim that names its state becomes a fixed check, not a question for every run',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Users</title><label>Status of Ada <select><option selected>Active</option><option>Suspended</option></select></label>');
  const judge=()=>[{runtime:'assert'},end];
  const fixed=input=>[{assertValue:{ref:refOf(input.view.elements,/Status of Ada/),expected:'Active'}},end];
  const text='confirm Ada is not suspended or invited, her status must be Active';
  // At once, and after it first asked for a judgement.
  for(const answers of [[fixed],[judge,input=>{assert.match(input.note,/names the state it claims, "Active"/);return fixed(input);}]]){
    const got=await compile(w,[line("a",text)],scripted(answers),{runtime:{allowed:true}});
    assert.equal(got.lines[0].status,'compiled',got.lines[0].error);
    assert.ok(got.lines[0].steps[0].assertValue,JSON.stringify(got.lines[0].steps));
  }
  // A claim without a named state is still a judgement, and so is one that the AI keeps as a judgement.
  for(const [said,answers] of [['The page does not look broken',[judge]],[text,[judge,judge]]]){
    const kept=await compile(w,[line('a',said)],scripted(answers),{runtime:{allowed:true}});
    assert.match(JSON.stringify(kept.lines[0]),/runtime/,said);
  }
});

// Bug: "remove Tom from the co-hosts" found no Tom, because the name stands in a field and no value is sent. Fix: a field
// says that it holds a text that the sentence itself names. Nothing else of a value is sent, and nothing of a password.
test('a field says that it holds a text that the line names, never another value or a password',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Event</title><ul><li><input aria-label="Co-host" value="Tom"><button>Remove</button></li>'+
    '<li><input aria-label="Co-host" value="Ada"><button>Remove</button></li></ul><label>Password <input type="password" value="Tom"></label>'+
    '<label>Shown password <input name="password" value="Tom"></label><label>Note <input value="Tomorrow"></label>'+
    '<label>Code <input value="hunter2"></label><textarea aria-label="Story">Tom</textarea>');
  const read=async line=>{const seen=await pageView(w.page,['hunter2'],undefined,false,line);await seen.dispose();return seen.view.elements;};
  const rows=await read('Remove tom from the co-hosts, not hunter2');
  const held=rows.filter(row=>row.includes('holds'));
  assert.equal(held.length,1,rows.join('\n'));
  assert.match(held[0],/textbox "Co-host" holds "tom"/);
  assert.ok(!rows.join('\n').includes('Ada')&&!rows.join('\n').includes('Tomorrow'),rows.join('\n'));
  // A name that is one word of a value, such as the first name.
  await w.page.locator('[aria-label=Co-host]').first().evaluate(field=>{field.value='Tom Reyes';});
  const first=(await read('Tom cannot make it, take him off')).filter(row=>row.includes('holds'));
  assert.equal(first.length,1,first.join('\n'));
  assert.ok(first.every(row=>!row.includes('Reyes')&&row.includes('holds "Tom"')),first.join('\n'));
  // A line that names no value, and a view that is read for no line, say nothing of any field.
  for(const rows of [await read('Remove the second co-host'),await read(undefined)])assert.ok(!rows.join('\n').includes('holds'),rows.join('\n'));
  // The compiler hands the line to the view, so the AI sees it.
  const views=[];
  await compile(w,[line('a','Remove Tom from the co-hosts')],scripted([input=>{views.push(input.view.elements.join('\n'));return [{cannot:{reason:'no'}}];}]));
  assert.match(views[0],/textbox "Co-host" holds "Tom"/);
});

// Bug: only the visible label says that a field holds a password, a PIN or a key, and such a field said what it holds.
test('a field whose label names a secret never says what it holds',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Keys</title><label>Password <input value="Sunshine"></label><label for="p">PIN</label><input id="f1" value="x"><label>PIN <input value="Banana"></label>'+
    '<span id="k">API key</span><input aria-labelledby="k" value="Zebra"><label>Recovery phrase <input value="Horse"></label><label>Kennwort <input value="Apfel"></label>'+
    '<input name="userPinCode" value="Kiwi"><label>Guest <input value="Tom"></label>');
  const seen=await pageView(w.page,[],undefined,false,'Remove Tom, Sunshine, Banana, Zebra, Horse, Apfel and Kiwi');await seen.dispose();
  const held=seen.view.elements.filter(row=>row.includes('holds'));
  assert.equal(held.length,1,seen.view.elements.join('\n'));
  assert.match(held[0],/holds "Tom"/);
});

// Bug: every capitalized word of the line counted as a name wherever a field held it, the leading verb too.
test('a word of the line names a field only when the value starts with it and it is no command',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Notes</title><label>Note <input value="remove after May"></label><label>Phrase <input value="correct horse staple"></label><label>Guest <input value="Tom Reyes"></label>');
  const seen=await pageView(w.page,[],undefined,false,'Remove Tom and Horse');await seen.dispose();
  const held=seen.view.elements.filter(row=>row.includes('holds'));
  assert.equal(held.length,1,seen.view.elements.join('\n'));
  assert.match(held[0],/"Guest" holds "Tom"/);
});

// Bug: the row found by the value of its field was locked by its position, so a run removed whoever stood there.
test('a row named by the value of its field is locked by that value, or the line does not compile',{timeout:90_000},async t=>{
  const row=name=>'<li><input aria-label="Co-host" value="'+name+'"><button onclick="fetch(\'/remove?\'+this.parentElement.firstChild.value)">Remove</button></li>';
  const w=await world(t,'<title>Event</title><ul>'+row('Ada')+row('Tom Reyes')+'</ul>');
  const second=input=>[{click:{ref:Number(/^\[(\d+)\]/.exec(input.view.elements.filter(item=>/button "Remove"/.test(item))[1])[1])}},end];
  const out=await compile(w,[line('a','Remove Tom from the co-hosts')],scripted([second]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  const {css}=out.lines[0].steps[0].click;
  assert.ok(css.includes('Tom')&&!css.includes('Reyes')&&!css.includes('nth'),css);
  // A run on the list in another order removes Tom, and without Tom it removes nobody.
  w.hits.length=0;
  await w.page.evaluate(()=>{const list=document.querySelector('ul');list.append(list.firstElementChild);});
  await w.page.locator('css='+css).click();
  await w.page.waitForTimeout(200);
  assert.deepEqual(w.hits,['/remove?Tom%20Reyes']);
  await w.page.evaluate(()=>document.querySelector('input[value^=Tom]').parentElement.remove());
  assert.equal(await w.page.locator('css='+css).count(),0);
  // A value that only a script put there cannot be found again.
  await w.page.evaluate(()=>{const list=document.querySelector('ul');list.append(list.firstElementChild.cloneNode(true));
    const [a,b]=list.querySelectorAll('input');a.value='Ada';b.value='Tom';b.setAttribute('value','Guest');});
  const set=await compile(w,[line('a','Remove Tom from the co-hosts')],scripted([second,second,second,second]));
  assert.notEqual(set.lines[0].status,'compiled',JSON.stringify(set.lines[0].steps));
  assert.match(JSON.stringify(set.lines[0]),/only by the value/);
});

const remove=(name,more='')=>'<li><input aria-label="Co-host" value="'+name+'"'+more+'><button>Remove</button></li>';
const rowsOf=page=>page.evaluate(()=>[...document.querySelectorAll('input')].map(field=>field.value));

// Bug: with only Tom listed, "remove Tom" was locked as the button "Remove", and a later run removed whoever stood there.
test('a row named by a field value is locked by that value also when it is the only row, however the AI names the button',{timeout:120_000},async t=>{
  const w=await world(t,'<title>Event</title><ul>'+remove('Tom')+'</ul>');
  const answers={
    ref:input=>({click:{ref:refOf(input.view.elements,/button "Remove"/)}}),
    role:()=>({click:{role:'button',name:'Remove'}}),
    css:()=>({click:{css:'button'}}),
    locators:()=>({click:{locators:[{by:'text',value:'Remove'}]}}),
  };
  for(const [kind,answer] of Object.entries(answers)){
    const out=await compile(w,[line('a','Remove Tom from the co-hosts')],scripted([input=>[answer(input),end]]));
    assert.equal(out.lines[0].status,'compiled',kind+' '+out.lines[0].error);
    const {css}=out.lines[0].steps[0].click;
    assert.match(css??'',/input\[value="Tom"\]/,kind+' '+JSON.stringify(out.lines[0].steps));
    await w.page.locator('input').evaluate(field=>field.setAttribute('value','Ada'));
    assert.equal(await w.page.locator('css='+css).count(),0,kind);
    await w.page.reload();
  }
});

// Bug: a button cell with any input, a value with two spaces, or an ordinary word such as "passenger" lost the row, and the replay removed someone else.
test('a row stays named by its field beside hidden inputs, input buttons and ordinary words, or the line is refused',{timeout:120_000},async t=>{
  const row=(value,cell,name='')=>'<table><tr><td><input'+name+' value="'+value+'"></td><td>'+cell+'</td></tr></table>',button='<button>Remove</button>';
  for(const [body,refused] of [[row('Tom','<input type="hidden" name="id" value="7">'+button)],[row('Tom','<input type="submit" value="Remove">')],
    [row('Tom','<input type="checkbox">'+button)],[row('Tom',button,' name="passenger"')],[row('Tom',button+' Security team')],[row('Tom',button,' name="monkey"')],[row('Tom','<input type="text" aria-label="Note">'+button)],
    ['<div class="row"><div><input value="Tom"></div><div><input type="email">'+button+'</div></div>'],[row('Tom  Reyes',button),true],
    [row('Tom','<button>Pin</button>'+button),true],[row('Tom',button+' 2 tokens'),true],['<ul><li><textarea>Tom</textarea>'+button+'</li></ul>',true]]){
    const w=await world(t,'<title>Event</title>'+body);
    const out=await compile(w,[line('a',refused?'Remove Tom Reyes':'Remove Tom from the co-hosts')],scripted(Array(4).fill(input=>[{click:{ref:refOf(input.view.elements,/button "Remove"/)}},end])));
    if(refused){assert.notEqual(out.lines[0].status,'compiled',JSON.stringify(out.lines[0].steps));continue;}
    assert.equal(out.lines[0].status,'compiled',body+' '+out.lines[0].error);
    assert.match(out.lines[0].steps[0].click.css??'',/input\[value="Tom"\]/,body+JSON.stringify(out.lines[0].steps));
  }
});

test('a sign-in form with a filled user name, and a form with a text area before the name, still compile',{timeout:90_000},async t=>{
  for(const [body,text,name] of [['<form><input type="email" aria-label="Email"><button>Next</button></form><script>document.querySelector("input").value="tom@shop.test"</script>','Sign in as tom@shop.test','Next'],
    ['<ul><li><textarea>Tom likes tea</textarea><input value="Tom"><button>Save</button></li></ul>','Save the profile of Tom','Save']]){
    const w=await world(t,'<title>Shop</title>'+body);
    const out=await compile(w,[line('a',text)],scripted([input=>[{click:{ref:refOf(input.view.elements,new RegExp('button "'+name+'"'))}},end]]));
    assert.equal(out.lines[0].status,'compiled',text+' '+out.lines[0].error);
  }
});

// Bug: what the run typed itself was taken for the name of a row, and the line did not compile.
test('a value that the line typed itself names no row',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Profile</title><form onsubmit="return false"><input aria-label="First name"><button>Save</button></form>');
  const type=input=>[{type:{ref:refOf(input.view.elements,/textbox "First name"/),value:'Tom'}},{continue:true}];
  for(const [text,answer,kind] of [
    ['Type Tom into the first name and check that it says Tom',input=>({assertValue:{ref:refOf(input.view.elements,/textbox "First name"/),expected:'Tom'}}),'assertValue'],
    ['Type Tom into the first name and click Save',input=>({click:{ref:refOf(input.view.elements,/button "Save"/)}}),'click']]){
    await w.page.reload();
    const out=await compile(w,[line('a',text)],scripted([type,input=>[answer(input),end]]));
    assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
    assert.ok(!JSON.stringify(out.lines[0].steps[1][kind]).includes('input[value'),JSON.stringify(out.lines[0].steps));
  }
});

// Bug: the selector of a field was replaced by the value that the field holds now.
test('a field that is the target keeps its own selector, whatever it holds',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Address</title><form><input name="city" value="Paris"><input name="country" value="France"></form>');
  const field=input=>[{assertValue:{ref:refOf(input.view.elements,/holds "Paris"/),expected:'Paris'}},end];
  const out=await compile(w,[line('a','Check that the city is Paris')],scripted([field]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.equal(out.lines[0].steps[0].assertValue.css,'input[name="city"]');
  const set=await compile(w,[line('a','Set the city to Paris')],scripted([input=>[{type:{ref:refOf(input.view.elements,/holds "Paris"/),value:'Paris'}},end]]));
  assert.equal(set.lines[0].steps[0].type.css,'input[name="city"]',set.lines[0].error);
});

// Bug: the wrapper of plain div rows matched the selector of the row too, so such a line never compiled.
test('a row of plain elements is found by the path between the row, its field and the target',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Event</title>');
  const div=name=>'<div><label><input value="'+name+'"></label><span><button>Remove</button></span></div>';
  for(const html of ['<div>'+div('Ada')+div('Tom')+'</div>','<div><div>'+div('Tom')+'</div></div>',
    '<table><tbody>'+['Ada','Tom'].map(name=>'<tr><td><input value="'+name+'"></td><td><button>Remove</button></td></tr>').join('')+'</tbody></table>']){
    await w.page.setContent(html);
    const target=await w.page.locator('button').nth(await rowsOf(w.page).then(names=>names.indexOf('Tom'))).elementHandle();
    const field=await w.page.locator('input[value="Tom"]').elementHandle();
    const found=await heldRowSelector(w.page,target,field,'Tom',[]);
    assert.ok(found?.css.includes('Tom'),html+' '+JSON.stringify(found));
    assert.ok(await w.page.locator('css='+found.css).evaluate((node,other)=>node===other,target));
  }
  // A button outside the list that names the person is not told apart by the value.
  await w.page.setContent('<ul>'+remove('Tom')+'</ul><button id="x">Save</button>');
  assert.equal(await heldRowSelector(w.page,await w.page.$('#x'),await w.page.$('input'),'Tom',[]),undefined);
});

// Bug: the held text was read back out of the printed line, so a value with quotes was cut off.
test('a held value with quotes finds its row',{timeout:90_000},async t=>{
  const w=await world(t,'<title>Event</title><ul>'+['Ada','Tom &quot;TJ&quot; Reyes'].map(name=>remove(name)).join('')+'</ul>');
  const second=input=>[{click:{ref:Number(/^\[(\d+)\]/.exec(input.view.elements.filter(item=>/button "Remove"/.test(item))[1])[1])}},end];
  const out=await compile(w,[line('a','Remove Tom "TJ" Reyes from the co-hosts')],scripted([second]));
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.ok(out.lines[0].steps[0].click.css.includes('TJ'),out.lines[0].steps[0].click.css);
});

// Bug: only the label and a few attributes said that a field holds a secret.
test('a field masked or captioned as a secret in other ways never says what it holds',{timeout:90_000},async t=>{
  const field=(value,more='')=>'<div><input value="'+value+'"'+more+'></div>';
  const secret={Alpha:' style="-webkit-text-security:disc"',Bravo:' class="pw-input"',Delta:' data-testid="userPin"',Echo:' name="pw"',Golf:' aria-label="IBAN"',
    Hotel:' aria-label="6-digit code"',India:' aria-label="Heslo"',Juliett:' aria-label="Şifre"',Kilo:' data-qa="pin"'};
  const w=await world(t,'<meta charset="utf-8"><title>Keys</title>'+Object.entries(secret).map(([value,more])=>field(value,more)).join('')+
    '<table><tr><td>Password</td><td><input value="Lima"></td></tr></table><fieldset><legend>PIN</legend><div><input value="Mike"></div></fieldset>'+
    '<div><span>Passwort</span><div></div></div><div><span>Secret answer</span><input value="November"></div>'+field('Tom'));
  const names=[...Object.keys(secret),'Lima','Mike','November','Tom'];
  const seen=await pageView(w.page,[],undefined,false,'Remove '+names.join(', '));await seen.dispose();
  const held=seen.view.elements.filter(row=>row.includes('holds'));
  assert.deepEqual(held.map(row=>/holds "([^"]*)"/.exec(row)[1]),['Tom'],seen.view.elements.join('\n'));
});
