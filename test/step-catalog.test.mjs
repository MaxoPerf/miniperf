// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse,stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';
import {builtInNames,filesOfStep,namesBefore,readStep,stepCatalog,stepEntry} from '../dist/steps/index.js';
import {browserActions,browserSpecKeys,controlActions} from '../dist/journey/declarations.js';
import {controlNode} from '../dist/journey/control.js';
import {namedFiles} from '../dist/journey/dependencies.js';
import {checkRequest,requestKeys,retryPolicy,validateRetry} from '../dist/journey/http.js';
import {parseProject,requiresBrowser} from '../dist/journey/project.js';
import {expandShortForms} from '../dist/journey/yaml-keys.js';
import {renderSteps} from '../scripts/schema-fields.mjs';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const request=stepEntry('request');
const field=name=>request.fields.find(entry=>entry.name===name);
const values=choices=>choices.map(choice=>typeof choice==='object'?choice.value:choice);
// The other spellings are the same action: press and keys, hover and mouseOver, wait and waitFor.
const canonical=action=>stepEntry(action)?.key;

function allFields(fields){
  return fields.flatMap(entry=>[entry,...allFields([...entry.fields??[],...entry.item??[],...(entry.variants??[]).flatMap(variant=>variant.fields)])]);
}

test('every action of the engine has exactly one entry and no entry is invented',()=>{
  const engine=[...browserActions,...controlActions,'request','ai','use'];
  for(const action of engine)assert.equal(stepCatalog.filter(entry=>entry.key===action||entry.aliases?.includes(action)).length,1,action);
  assert.deepEqual(stepCatalog.map(entry=>entry.key).sort(),[...new Set(engine.map(canonical))].sort());
});

test('a field of a browser step is a key that the engine accepts',()=>{
  for(const entry of stepCatalog.filter(entry=>browserActions.includes(entry.key)))
    for(const item of entry.fields)assert.ok(browserSpecKeys.includes(item.name),entry.key+'.'+item.name);
});

test('every request key has one field, by its name or by another spelling',()=>{
  for(const key of requestKeys.filter(key=>key!=='judge'))
    assert.equal(request.fields.filter(entry=>entry.name===key||entry.aliases?.includes(key)).length,1,key);
  for(const entry of request.fields)for(const name of [entry.name,...entry.aliases??[]])assert.ok(requestKeys.includes(name),name);
});

test('every example passes the check of a project, and readStep finds its key',t=>{
  const folder=mkdtempSync(join(tmpdir(),'miniperf-steps-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  mkdirSync(join(folder,'flows'));
  writeFileSync(join(folder,'flows','login.yaml'),'version: 1\nsteps:\n  - echoString: in\n');
  for(const entry of stepCatalog){
    const row=parse(entry.example);
    assert.deepEqual(parseProject(stringify({version:1,scenarios:{main:{steps:[row]}}}),join(folder,'test.yaml')).problems,[],entry.key);
    assert.equal(readStep(row).key,entry.key);
    assert.equal(readStep(row).entry,entry,entry.key);
    assert.match(entry.since,/^\d+\.\d+\.\d+$/,entry.key);
  }
});

test('since names a published version',()=>{
  // The checkout holds a base version: the publish stamps the real one. The newest published one bounds it here.
  const own=JSON.parse(read('package.json')).version;
  const newest=['0.1.55',own].map(version=>version.split('.').map(Number)).sort((a,b)=>b[0]-a[0]||b[1]-a[1]||b[2]-a[2])[0];
  for(const entry of stepCatalog){
    const since=entry.since.split('.').map(Number);
    assert.ok((since[0]-newest[0]||since[1]-newest[1]||since[2]-newest[2])<=0,entry.key+' '+entry.since);
  }
});

test('readStep knows other spellings, the short form, the action form and an unknown key',()=>{
  assert.equal(stepEntry('keys'),stepEntry('press'));
  assert.equal(stepEntry('mouseOver'),stepEntry('hover'));
  assert.equal(stepEntry('waitFor'),stepEntry('wait'));
  assert.equal(stepEntry('forEach'),stepEntry('for-each'));
  assert.equal(stepEntry('double-click'),stepEntry('doubleClick'));
  assert.deepEqual(readStep({id:'a',label:'Open',go:'https://example.com'}),
    {key:'go',entry:stepEntry('go'),spec:'https://example.com',common:{id:'a',label:'Open'}});
  assert.deepEqual(readStep({action:'click',css:'#buy',timeout:5000}),
    {key:'click',entry:stepEntry('click'),spec:{css:'#buy'},common:{timeout:'5000ms'}});
  assert.equal(readStep({as:'row',steps:[],'for-each':['a']}).key,'for-each');
  assert.deepEqual(readStep({save:'x',teleport:{to:'moon'}}),{key:'teleport',entry:undefined,spec:{to:'moon'},common:{save:'x'}});
});

// The form of a flow call and the names of later steps come from the list, not from the editor.
test('a flow call and the fields that give a name are marked',()=>{
  assert.deepEqual(stepEntry('use').fields.map(item=>[item.name,item.kind,item.label]),
    [['use','flow','Flow'],['with','inputs','Inputs'],['save','outputs','Results']]);
  const defining=key=>allFields(stepEntry(key).fields).filter(item=>item.defines).map(item=>item.name);
  assert.deepEqual(defining('repeat'),['name','index']);
  assert.deepEqual(defining('for-each'),['as','index']);
  for(const key of ['request','websocket','grpc'])assert.deepEqual(defining(key),['name'],key);
  for(const key of ['scriptEval','storeEval','assertEval'])assert.deepEqual(defining(key),['write'],key);
  assert.deepEqual(names([{scriptEval:{code:'vars.a=vars.b',vars:{read:['b'],write:['a','c']}}},{}],[1]),['a','c']);
});

const names=(steps,path,flows)=>namesBefore(steps,path,flows).map(found=>found.name+(found.maybe?'?':''));
const put=name=>({storeString:'x',save:name});

test('namesBefore gives what earlier steps saved, never what a later step or another branch saves',()=>{
  const steps=[put('a'),{request:{url:'/',extract:{id:'$.id'}}},{grpc:{'extract-jsonpath':{token:'$.t'}}},
    {if:true,then:[put('yes'),put('both')],else:[put('no'),put('both')]},
    {switch:{ai:'Which?'},cases:{one:[put('case')],two:[]}},
    {ai:{instruction:'Read it',compiled:[put('inner')]}},put('a'),put('later')];
  assert.deepEqual(names(steps,[0]),[]);
  assert.deepEqual(names(steps,[7]),['a','id','token','yes?','both','no?','case?','inner']);
  assert.deepEqual(namesBefore(steps,[7])[0],{name:'a',from:[6]});
  assert.deepEqual(names(steps,[3,'else',1]),['a','id','token','no']);
  assert.deepEqual(names(steps,[4,'cases','one',0]),['a','id','token','yes?','both','no?']);
  assert.deepEqual(names(steps,[5,'ai','compiled',0]),['a','id','token','yes?','both','no?','case?']);
});

test('names of a loop exist inside it, and a counter and the row of a data file stay after it',()=>{
  const counted=[{repeat:2,index:'k',counter:{name:'c',start:1},steps:[put('a')]},{'for-each':['x'],steps:[]},
    {'for-each':{file:'rows.csv'},as:'row',steps:[put('b')]},{repeat:'\${n}',steps:[put('d')]},{while:{ai:'More?'},do:[put('e')]},
    {transaction:'t',steps:[put('f')]},put('g'),{while:'Is there more?',do:[put('h')]}];
  assert.deepEqual(names(counted,[0,'steps',0]),['c','k']);
  assert.deepEqual(names(counted,[1,'steps',0]),['c','a','item']);
  assert.deepEqual(names(counted,[6]),['c','a','row?','b?','d?','e?','f']);
  // A question written as a sentence may be answered with no: the loop is not certain to run.
  assert.deepEqual(names(counted,[8]),['c','a','row?','b?','d?','e?','f','g','h?']);
});

test('the results of a flow have the mapped names, and their own names without a mapping',()=>{
  const flows={login:{outputs:['token','user']},one:{outputs:['id']}};
  const after=step=>names([step,{}],[1],flows);
  assert.deepEqual(after({use:'login'}),['token','user']);
  assert.deepEqual(after({use:'login',save:{token:'session'}}),['user','session']);
  assert.deepEqual(after({use:'one',save:'order'}),['order']);
  assert.deepEqual(after({use:'unknown',save:{token:'session'}}),['session']);
});

// Each way to give a name, run by the engine: a last step reads every name that namesBefore gives.
test('the engine lets a following step read every name',async t=>{
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"id":"7"}'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const folder=mkdtempSync(join(tmpdir(),'miniperf-names-'));
  t.after(()=>{server.close();rmSync(folder,{recursive:true,force:true});});
  mkdirSync(join(folder,'flows'));
  writeFileSync(join(folder,'flows','pair.yaml'),stringify({version:1,parameters:{word:'string'},outputs:['first','second'],
    steps:[{increment:{name:'n',by:1},save:'first'},{increment:{name:'n',by:1},save:'second'}]}));
  writeFileSync(join(folder,'rows.csv'),'word\nalpha\n');
  const steps=[
    {increment:{name:'n',by:1},save:'count'},
    {request:{url:'http://127.0.0.1:'+server.address().port+'/',extract:{id:'$.id'}}},
    {use:'pair',with:{word:'hi'},save:{first:'one'}},
    {repeat:1,index:'k',counter:{name:'c',start:5},steps:[{assert:'\${k} != "" && \${c} == "5"'}]},
    {'for-each':['x'],as:'each',steps:[{assert:'\${each} == "x"'}]},
    {'for-each':{file:'rows.csv'},as:'row',steps:[]},
    {if:true,then:[{increment:{name:'n',by:1},save:'chosen'}]},
  ];
  const found=namesBefore(steps,[steps.length],{pair:{outputs:['first','second']}});
  assert.deepEqual(found.map(entry=>entry.name),['count','id','second','one','c','row','chosen']);
  const file=join(folder,'test.yaml');
  const run=async list=>{
    writeFileSync(file,stringify({version:1,scenarios:{main:{steps:list}}}));
    return runJourney(file,{directory:join(folder,'results'),signal:t.signal});
  };
  const read=[...found.map(entry=>entry.name),...builtInNames.map(entry=>entry.name)]
    .map(name=>({assert:'\${'+(name==='row'?'row.word':name)+'} != ""'}));
  const result=await run([...steps,...read]);
  assert.equal(result.failed,0,JSON.stringify(result));
  // A name of a loop is gone after it.
  await assert.rejects(run([...steps,{assert:'\${each} != ""'}]),/Unknown variable: each/);
});

test('the engine lets a following step read what a browser step and a step inside a sentence saved',async t=>{
  const folder=mkdtempSync(join(tmpdir(),'miniperf-names-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const steps=[{storeString:'hello',save:'greeting'},
    {ai:{mode:'compiled',instruction:'Keep a word',compiled:[{storeString:{value:'world'},save:'inner'}]}}];
  const found=namesBefore(steps,[steps.length]).map(entry=>entry.name);
  assert.deepEqual(found,['greeting','inner']);
  const file=join(folder,'test.yaml');
  writeFileSync(file,stringify({version:1,browser:{name:'chromium',headless:true},
    scenarios:{main:{steps:[...steps,...found.map(name=>({assert:'${'+name+'} != ""'}))]}}}));
  assert.equal((await runJourney(file,{directory:join(folder,'results'),signal:t.signal})).failed,0);
});

// The words of the console before this list existed: action, key, label, group.
const present=[
  ['storeCookie','storeCookie','Remember cookie','store'],['setCookie','setCookie','Set cookie','store'],['storeAttribute','storeAttribute','Remember attribute','store'],
  ['storeUrl','storeUrl','Remember URL','store'],['storeStorage','storeStorage','Remember storage','store'],['resetVariables','resetVariables','Reset variables','store'],
  ['go','go','Go to URL','navigation'],['openWindow','openWindow','Open window','navigation'],['switchWindow','switchWindow','Switch window','navigation'],
  ['closeWindow','closeWindow','Close window','navigation'],['switchFrame','switchFrame','Switch frame','navigation'],['maximizeWindow','maximizeWindow','Maximize window','navigation'],
  ['resizeWindow','resizeWindow','Resize window','navigation'],['click','click','Click','interaction'],['doubleClick','doubleClick','Double click','interaction'],
  ['contextClick','contextClick','Context click','interaction'],['mouseDown','mouseDown','Mouse down','interaction'],['mouseUp','mouseUp','Mouse up','interaction'],
  ['mouseOver','hover','Mouse over','interaction'],['mouseOut','mouseOut','Mouse out','interaction'],['submit','submit','Submit','interaction'],
  ['type','type','Type','interaction'],['typeSecret','typeSecret','Type secret','interaction'],['keys','press','Send keys','interaction'],
  ['select','select','Select option','interaction'],['editContent','editContent','Edit content','interaction'],['drag','drag','Drag and drop','interaction'],
  ['waitFor','wait','Wait for','wait'],['pauseFor','pauseFor','Pause','wait'],['assertText','assertText','Assert text','assertion'],
  ['assertValue','assertValue','Assert value','assertion'],['assertTitle','assertTitle','Assert title','assertion'],['assertEval','assertEval','Assert JavaScript','assertion'],
  ['assertPageContains','assertPageContains','Assert page contains','assertion'],['storeText','storeText','Remember text','store'],['storeValue','storeValue','Remember value','store'],
  ['storeTitle','storeTitle','Remember title','store'],['storeString','storeString','Store string','store'],['storeEval','storeEval','Store JavaScript','store'],
  ['clearCookies','clearCookies','Clear cookies','output'],['screenshot','screenshot','Screenshot','output'],['scriptEval','scriptEval','Run JavaScript','output'],
  ['echoString','echoString','Echo string','output'],['if','if','If / Else','control'],['loop','repeat','Loop','control'],
  ['foreach','for-each','For each element','control'],['loopOverData','for-each','Loop over data','control'],
];

test('the steps of the console keep their label and group',()=>{
  assert.equal(present.length,47);
  for(const [action,key,label,group] of present){
    const entry=stepEntry(key);
    // One entry holds both loops over items: the loop over data is one of its shapes.
    const shown=action==='loopOverData'?entry.fields[0].variants.find(variant=>variant.is==='file').label:entry.label;
    assert.deepEqual([entry.key,shown,entry.group],[key,label,group],action);
  }
});

test('the fields of the console keep their label, help, order and choices, and new fields come after them',()=>{
  const rows=JSON.parse(read('test/fixtures/console-fields.json'));
  assert.deepEqual(rows.map(row=>row.console).sort(),present.map(row=>row[0]).sort());
  for(const row of rows){
    const entry=stepEntry(row.step);
    // Every field of the entry by its path, in the order of the form. A loop over data shows the fields of its own shape only.
    const paths=[];
    const walk=(fields,prefix)=>{
      for(const item of fields){
        if(item.kind==='group')walk(item.fields,prefix+item.name+'.');
        else if(item.kind==='oneOf'){
          for(const variant of item.variants)if(variant.is===(row.variant??'elements'))walk(variant.fields,prefix+item.name+'.'+variant.is+'.');
        }else paths.push([prefix+item.name,item]);
      }
    };
    walk(entry.fields,'');
    if(entry.saves)paths.push(['save',{label:'Remember as',help:''}]);
    const found=[];
    for(const word of row.fields){
      const key=word.key===undefined?word.field:word.key;
      // MiniPerf stores how many times a loop runs, not where it ends.
      if(key===null)continue;
      const at=paths.findIndex(([path])=>path===key);
      assert.ok(at>=0,row.console+'.'+word.field);
      const item=paths[at][1];
      assert.deepEqual([item.label,item.help],[word.label,word.help],row.console+'.'+word.field);
      if(word.choices&&!word.noChoiceKey)
        assert.deepEqual(item.choices.slice(0,word.choices.length).map(choice=>[choice.value,choice.label]),word.choices,row.console+'.'+word.field);
      found.push(at);
    }
    // `save` is written beside the step, and the variable of a loop over data stands after its file.
    const order=found.filter((at,index)=>paths[at][0]!=='save'&&!(row.variant&&row.fields[index].field==='variable'));
    assert.deepEqual(order,[...order].sort((a,b)=>a-b),row.console+' order');
    assert.ok(order.every(at=>at<order.length+(row.variant?1:0)),row.console+': a new field stands before a present one');
    if(row.stepHelp)assert.equal(entry.help,row.stepHelp);
  }
});

test('labels of a request and of the new steps are the agreed ones',()=>{
  assert.deepEqual(['back','forward','reload','check','uncheck','scroll','upload','download','dialog','request'].map(key=>stepEntry(key).label),
    ['Go back','Go forward','Reload page','Check a box','Uncheck a box','Scroll','Upload a file','Download a file','Answer a dialog','Send a request']);
  assert.deepEqual(request.fields.map(entry=>[entry.section,entry.part??'',entry.name,entry.label]),[
    ['Request','','method','Method'],['Request','','url','URL'],['Request','','label','Label'],
    ['Query','','params','Query parameters'],
    ['Headers','','auth','Authentication'],['Headers','','headers','Headers'],['Headers','','sign','Signature'],
    ['Body','','json','JSON'],['Body','','form','Form'],['Body','','multipart','Files'],['Body','','body','Text'],
    ['Extract','','extract','Extract'],
    ['Assertions','','assert','Status, body and header'],['Assertions','','assert-jsonpath','JSON path'],
    ['Settings','Timing','timeout','Time limit'],['Settings','Timing','thinkTime','Wait after the request'],
    ['Settings','Redirects and cookies','followRedirects','Follow redirects'],['Settings','Redirects and cookies','cookies','Keep cookies'],
    ['Settings','Redirects and cookies','cookieTransfer','Share cookies with the browser'],['Settings','','retry','Retry'],
  ]);
  const labels=name=>field(name).fields.map(entry=>entry.label);
  assert.deepEqual(labels('retry'),['Tries','Wait between tries (ms)','Retry on status']);
  assert.deepEqual(labels('sign'),['Secret','Header']);
  assert.deepEqual(field('auth').variants.map(variant=>[variant.label,...variant.fields.map(entry=>entry.label)]),[['Bearer token','Token'],['User and password','User','Password']]);
  assert.deepEqual(field('multipart').item[1].variants.map(variant=>[variant.label,...variant.fields.map(entry=>entry.label)]),
    [['Text','Value'],['File','File name','Content','Type','Encoding']]);
  assert.deepEqual(field('extract').item[1].variants.map(variant=>variant.label),['JSON path','Pattern','From header','From cookie']);
  assert.deepEqual(field('assert').item[0].variants.map(variant=>variant.label),['Status','Body contains','Body matches','Header']);
});

test('every label and help is in sentence case, without a name of code',()=>{
  for(const entry of stepCatalog)for(const item of [entry,...allFields(entry.fields)]){
    const variants=item.variants??[];
    const choices=(item.choices??[]).filter(choice=>typeof choice==='object');
    for(const label of [item.label,...variants.map(variant=>variant.label),...choices.map(choice=>choice.label)]){
      assert.match(label,/^\p{Lu}/u,entry.key+': '+label);
      assert.ok(!label.endsWith('.'),label);
    }
    for(const text of [item.label,item.help,item.needs?.help??'']){
      assert.ok(!text.includes('`')&&!/\b[a-z]+[A-Z]/.test(text.replace('gRPC','')),entry.key+': '+text);
      if(text)assert.match(text,/^\p{Lu}/u,text);
    }
  }
});

// A value that the catalog itself allows for a field.
const samples={url:'https://example.com',jsonpath:'$.id',header:'x-id',status:200,secret:'key',regex:'id=(\\d+)',matches:['ok']};
const sample=item=>item.kind==='group'?item.start:item.default??(item.choices&&!item.many?values(item.choices)[0]:samples[item.name]??(item.kind==='number'?item.min??1:'x'));
const object=fields=>Object.fromEntries(fields.map(item=>[item.name,sample(item)]));
const base={url:'https://example.com'};
const problems=spec=>checkRequest({...base,...spec});
const accepts=(spec,name)=>assert.deepEqual(problems(spec),[],name+' '+JSON.stringify(spec));
const refuses=(spec,name)=>assert.notDeepEqual(problems(spec),[],name+' '+JSON.stringify(spec));

test('every field, variant and start of a request is accepted by the check of the engine',()=>{
  accepts({auth:object(field('auth').variants[0].fields)},'auth');
  accepts({auth:object(field('auth').variants[1].fields)},'auth');
  const [text,file]=field('multipart').item[1].variants;
  accepts({method:'POST',multipart:{a:'x',b:object(file.fields)}},'multipart');
  assert.equal(text.is,'');
  for(const variant of field('extract').item[1].variants)accepts({extract:{found:object(variant.fields)}},variant.label);
  for(const variant of field('assert').item[0].variants)accepts({assert:[object(variant.fields)]},variant.label);
  accepts({'assert-jsonpath':[object(field('assert-jsonpath').item)]},'assert-jsonpath');
  accepts({sign:field('sign').start},'sign');
  accepts({retry:field('retry').start},'retry');
  for(const item of request.fields.filter(item=>!item.item&&!item.variants&&!['group','map','json'].includes(item.kind)))
    accepts({[item.name]:sample(item)},item.name);
});

test('choices, limits, one body and the conditions of a field are the rules of the engine',()=>{
  for(const value of values(field('method').choices))accepts({method:value},'method');
  for(const value of values(field('cookieTransfer').choices))accepts({cookieTransfer:value},'cookieTransfer');
  refuses({cookieTransfer:'sideways'},'cookieTransfer');
  const encoding=field('multipart').item[1].variants[1].fields.at(-1);
  for(const value of values(encoding.choices))accepts({multipart:{a:{filename:'a',content:'b',encoding:value}}},'encoding');
  refuses({multipart:{a:{filename:'a',content:'b',encoding:'hex'}}},'encoding');

  const retry=field('retry'),[attempts,delayMs,statuses]=retry.fields;
  const allowed=Array.from({length:500},(_,i)=>i+100).filter(status=>retryPolicy.safeParse({...retry.start,statuses:[status]}).success);
  assert.deepEqual(statuses.choices,allowed);
  for(const [item,name] of [[attempts,'attempts'],[delayMs,'delayMs']]){
    for(const value of [item.min,item.max])accepts({retry:{...retry.start,[name]:value}},name);
    for(const value of [item.min-1,item.max+1])refuses({retry:{...retry.start,[name]:value}},name);
  }
  const status=field('assert').item[0].variants[0].fields[0];
  for(const value of [status.min,status.max]){accepts({status:value},'status');accepts({assert:[{status:value}]},'status');}
  for(const value of [status.min-1,status.max+1])refuses({status:value},'status');

  const bodies=request.fields.filter(item=>item.oneOnly==='body').map(item=>item.name);
  assert.deepEqual(bodies,['json','form','multipart','body']);
  const bodyValues={json:{a:1},form:{a:'1'},multipart:{a:'1'},body:'x'};
  for(const first of bodies)for(const second of bodies.filter(name=>name!==first))
    refuses({method:'POST',[first]:bodyValues[first],[second]:bodyValues[second]},first+' and '+second);

  assert.deepEqual(retry.needs.without,bodies);
  for(const method of values(field('method').choices))for(const body of [undefined,...bodies]){
    const spec={method,retry:retry.start,...(body&&{[body]:bodyValues[body]})};
    const run=()=>validateRetry(spec);
    if(retry.needs.method.includes(method)&&!body)run();
    else assert.throws(run,/bodyless GET or HEAD/,method+' '+body);
  }
  assert.deepEqual(field('cookieTransfer').needs.not,{cookies:false});
  assert.deepEqual(field('cookieTransfer').runsIn,['browser']);
});

test('limits and choices of the control and browser steps are the ones of the engine',()=>{
  const limit=stepEntry('while').fields.find(item=>item.name==='maxAttempts');
  const loop=maxAttempts=>controlNode({while:{ai:'Is there more?'},maxAttempts,timeout:'30s',steps:[]},'steps[0]','browser');
  for(const value of [limit.min,limit.max])assert.equal(loop(value).maxAttempts,value);
  for(const value of [limit.min-1,limit.max+1])assert.throws(()=>loop(value),/from 1 to 30/);
  const check=row=>parseProject(stringify({version:1,scenarios:{main:{steps:[row]}}}),join(tmpdir(),'test.yaml'));
  const times=stepEntry('repeat').fields.find(item=>item.name==='repeat');
  const counter=stepEntry('repeat').fields.find(item=>item.name==='counter');
  const each=repeat=>check({repeat,counter:counter.start,steps:[{echoString:'x'}]});
  each(times.min);
  assert.equal(counter.start.name,'i');
  const engine=read('src/journey/browser.ts');
  for(const [key,name] of [['wait','condition'],['dialog','mode'],['assertPageContains','match'],['storeStorage','area']])
    for(const value of values(stepEntry(key).fields.find(item=>item.name===name).choices))
      assert.ok(value==='contains'||engine.includes("'"+value+"'")||engine.includes(value+':'),key+' '+value);
});

test('filesOfStep names the files of one step',()=>{
  for(const [row,files] of [
    [{upload:{css:'input',file:'avatar.png'}},['avatar.png']],
    [{action:'upload',css:'input',files:['a.png','b.png']},['a.png','b.png']],
    [{upload:{css:'input',path:'c.pdf'}},['c.pdf']],
    [{grpc:{proto:['shop.proto','common.proto']}},['shop.proto','common.proto']],
    [{'for-each':{file:'rows.csv'},as:'row',steps:[]},['rows.csv']],
    [{forEach:{file:'rows.csv'},steps:[]},['rows.csv']],
    [{'for-each':['a.png'],steps:[]},[]],
    [{ai:'Upload avatar.png and "my photo.jpg"'},['avatar.png','my photo.jpg']],
    [{ai:'Attach "photo.jpg" to the message'},['photo.jpg']],
    // Words that look like a file are none when nothing is given to the page.
    [{ai:'Check that example.com links to Node.js'},[]],
    [{ai:{instruction:'Open the document "Report.pdf"'}},[]],
    [{ai:{instruction:'upload report.csv'}},['report.csv']],
    [{upload:{css:'input',file:'${name}.png'}},[]],
    [{request:{url:'https://a.test/',upload:{file:'photo.png'}}},['photo.png']],
    [{click:{css:'#a'}},[]],
  ])assert.deepEqual(filesOfStep(row),files,JSON.stringify(row));
  assert.deepEqual(filesOfStep({ai:'upload a.png'}),namedFiles('upload a.png'));
});

test('the export loads in a browser: no module that it reaches needs Node',()=>{
  const seen=new Set();
  const visit=file=>{
    if(seen.has(file))return;
    seen.add(file);
    const code=readFileSync(file,'utf8');
    for(const [,name] of code.matchAll(/(?:^\s*(?:import|export)\b[^'"\n]*?\bfrom\s*|^\s*import\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm)){
      assert.ok(name.startsWith('.'),file+' imports '+name);
      visit(join(dirname(file),name));
    }
    assert.ok(!/\brequire\(|\bprocess\.|\bBuffer\b|^await /m.test(code),file);
  };
  visit(fileURLToPath(new URL('../dist/steps/index.js',import.meta.url)));
  assert.ok(seen.size>=3);
});

test('the steps page lists every step and is generated',()=>{
  const page=read('site/ref/modules/steps.md');
  assert.equal(page,renderSteps(stepCatalog,page),'run npm run build && node scripts/schema-fields.mjs --write');
  for(const entry of stepCatalog)assert.ok(page.includes('| `'+entry.key+'` |'),entry.key);
});

test('a step that always asks AI is in the group of AI',()=>{
  const asks=stepCatalog.filter(entry=>entry.fields.some(item=>item.required&&item.label==='Question for AI'));
  assert.deepEqual(asks.map(entry=>[entry.key,entry.group]),[['while','ai'],['switch','ai'],['decide','ai']]);
});

// The check does not refuse a browser step under executor: http, a run opens a browser for it.
// So "in an HTTP test" is: the check accepts the step and the engine needs no browser for it.
test('runsIn says which steps with a form an HTTP test can run without a browser',t=>{
  const folder=mkdtempSync(join(tmpdir(),'miniperf-steps-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  mkdirSync(join(folder,'flows'));
  writeFileSync(join(folder,'flows','login.yaml'),'version: 1\nsteps:\n  - resetVariables: [token]\n');
  const url='https://example.com/state';
  const problems=(executor,row)=>parseProject(stringify({version:1,execution:[{executor,scenario:'main',concurrency:1,iterations:1}],scenarios:{main:{steps:[{request:url},row]}}}),
    join(folder,'test.yaml')).problems;
  for(const entry of stepCatalog.filter(entry=>entry.form!==false)){
    // A field that only an HTTP test has is one that it needs.
    const needed=Object.fromEntries(entry.fields.filter(item=>item.runsIn?.[0]==='http'&&!item.needs).map(item=>[item.name,{url}]));
    const row={...parse(entry.example),...needed};
    const found=problems('http',row);
    const kind=browserActions.includes(entry.key)?'browser':['repeat','for-each'].includes(entry.key)?'loop':entry.key;
    // The engine answers an AI step of an HTTP test from the reply, without a page.
    const full={steps:[row]};
    expandShortForms(full);
    const accepted=!found.length&&(kind==='ai'||!requiresBrowser(full.steps[0],kind));
    assert.equal(accepted,entry.runsIn.includes('http'),entry.key+' '+JSON.stringify(found));
  }
  const loop=parse(stepEntry('while').example);
  const accepts=(row,executor='http')=>{try{return !problems(executor,row).length;}catch{return false;}};
  assert.ok(accepts({...loop,refresh:{url}})&&!accepts(loop));
  assert.ok(accepts(loop,'browser')&&!accepts({...loop,refresh:{url}},'browser'));
  // A loop counts or asks AI: each field is accepted exactly where its `needs` allows it.
  const samples={counter:{name:'i',start:1},index:'k',timeout:'5s',interval:'1s',refresh:{url}};
  const plain={repeat:2,steps:[{request:url}]},asking={...plain,until:'Is the order ready?',timeout:'5s',refresh:{url}};
  assert.ok(accepts(plain)&&accepts(asking));
  for(const item of stepEntry('repeat').fields.filter(item=>item.needs)){
    assert.equal(accepts({...plain,[item.name]:samples[item.name]}),!item.needs.with,item.name);
    assert.equal(accepts({...asking,[item.name]:samples[item.name]}),!item.needs.without,item.name);
  }
});
