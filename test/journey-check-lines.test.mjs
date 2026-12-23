import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {isCheckLine,provesState,stateWait} from '../dist/journey/check-lines.js';
import {launchBrowser} from '../dist/journey/browser.js';

test('a sentence in the form of a check, with no action in it, is a check line',()=>{
  for(const sentence of ['Check that the button is disabled','make sure the box is ticked','the send button should be greyed out while the form is empty',
      'Vérifie que le bouton « Send request » est désactivé','Prüfe, dass der billigste Flug 89 € kostet','Comprueba que el total es 5'])
    assert.equal(isCheckLine(sentence),true,sentence);
  for(const sentence of ['Check the newsletter box','check that box','Click Save, the banner should appear','Make sure the box is ticked and then click Send',
      'Vérifie que la case est cochée puis clique sur Send','The welcome message should say: Hello','Add a note that says Eggs'])
    assert.equal(isCheckLine(sentence),false,sentence);
});

const wait=(condition,css='#x')=>({wait:{timeout:'30s',...stateWait(condition,css)}});
test('a state proves a sentence about that state and no other',()=>{
  for(const [condition,sentence] of [['disabled','I cannot press Send'],['disabled','the button is greyed out'],['disabled','Send is not enabled'],['disabled','verify nobody can press Send yet'],['disabled','9am should be unavailable'],
      ['enabled','verify I can still pick seat 12C'],
      ['enabled','the button is enabled'],['enabled','Send is not disabled'],['checked','the box is ticked'],['unchecked','the box is not checked'],
      ['hidden','the error is not shown'],['detached','the Milk note is gone']]){
    assert.equal(provesState(wait(condition),sentence),true,condition+': '+sentence);
    assert.equal(provesState(wait(condition),'the total is 5'),false);
  }
  assert.equal(provesState(wait('enabled'),'the button is disabled'),false);
  assert.equal(provesState(wait('checked'),'the box is unchecked'),false);
  assert.equal(provesState(wait('hidden'),'the error should not be hidden'),false);
  assert.equal(provesState({wait:{css:'#x',condition:'visible'}},'the error is gone'),false);
  assert.equal(provesState({wait:{css:'#y, #x:disabled',condition:'present'}},'it is disabled'),false);
});

test('each state wait passes where the state holds and fails where it does not',{skip:!process.env.MINIPERF_TEST_CHROME,timeout:90000},async t=>{
  let holds=true;
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<button id="d"'+(holds?' disabled':'')+'>D</button><button id="e"'+(holds?'':' disabled')+'>E</button>'+
    '<input type="checkbox" id="c"'+(holds?' checked':'')+'><input type="checkbox" id="u"'+(holds?'':' checked')+'>'+
    (holds?'<p id="h" hidden>H</p>':'<p id="h">H</p><p id="g">G</p>')));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const session=await launchBrowser('chrome',{executablePath:process.env.MINIPERF_TEST_CHROME,headless:true},t.signal);
  t.after(()=>session.close());
  const cases=[['disabled','#d'],['enabled','#e'],['checked','#c'],['unchecked','#u'],['hidden','#h'],['detached','#g']];
  for(holds of [true,false]){
    await session.execute({go:'http://127.0.0.1:'+server.address().port});
    for(const [condition,css] of cases){
      const run=session.execute({wait:{...stateWait(condition,css),timeout:'1s'}});
      if(holds)await run;else await assert.rejects(run,condition);
    }
  }
});
