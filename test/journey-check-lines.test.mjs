// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {foundByWords,waitsFor,actsAndClaims,claimsOf,isCheckLine,mayClaim,onlyAsks,proves,provesClaims,provesLine,namedState,waitsOnJob,spelled,stateWait,tells,showsEntered,saysMessage} from '../dist/journey/check-lines.js';
import {ownStep} from '../dist/journey/line-steps.js';
import {launchBrowser} from '../dist/journey/browser.js';
import {assertSafePrompt} from '../dist/journey/compile.js';

test('a sentence in the form of a check, with no action in it, is a check line',()=>{
  for(const sentence of ['Check that the button is disabled','make sure the box is ticked','the send button should be greyed out while the form is empty',
      'Vérifie que le bouton « Send request » est désactivé','Prüfe, dass der billigste Flug 89 € kostet','Comprueba que el total es 5'])
    assert.equal(isCheckLine(sentence),true,sentence);
  for(const sentence of ['Check the newsletter box','check that box','Click Save, the banner should appear','Make sure the box is ticked and then click Send',
      'Vérifie que la case est cochée puis clique sur Send','The welcome message should say: Hello','Add a note that says Eggs',
      'Drag Alpha onto Done; it should move there','Drag Alpha onto Done and it should say "Done: Alpha"','Upload avatar.png; the preview should appear','Upload avatar.png. A thumbnail should appear'])
    assert.equal(isCheckLine(sentence),false,sentence);
});

const wait=(condition,css='#x')=>({wait:{timeout:'30s',...stateWait(condition,css)}});
test('a state proves a sentence about that state and no other',()=>{
  for(const [condition,sentence] of [['disabled','I cannot press Send'],['disabled','the button is greyed out'],['disabled','Send is not enabled'],['disabled','verify nobody can press Send yet'],['disabled','9am should be unavailable'],
      ['enabled','verify I can still pick seat 12C'],
      ['enabled','the button is enabled'],['enabled','Send is not disabled'],['checked','the box is ticked'],['unchecked','the box is not checked'],
      ['hidden','the error is not shown'],['detached','the Milk note is gone']]){
    assert.equal(proves(wait(condition),sentence),true,condition+': '+sentence);
    assert.equal(proves(wait(condition),'the total is 5'),false);
  }
  assert.equal(proves(wait('enabled'),'the button is disabled'),false);
  assert.equal(proves(wait('checked'),'the box is unchecked'),false);
  assert.equal(proves(wait('hidden'),'the error should not be hidden'),false);
  assert.equal(proves({wait:{css:'#x',condition:'visible'}},'the error is gone'),false);
  assert.equal(proves({wait:{css:'#y, #x:disabled',condition:'present'}},'it is disabled'),false);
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

test('only a plain question or a bare claim is a check before the AI answers',()=>{
  for(const line of ['Is the cart empty?','is 12c free? fail if not','Are there 25 users','The cart is empty','Order 1001 is Paid','Does the page show the total?','Book 7 still there?','Cancel request of order 7 still pending?','Search results empty?'])
    assert.equal(onlyAsks(line),true,line);
  for(const line of ['We are a couple and want to see flights to Rome','When I select the Evening shift and click Next','order 1003 has left the warehouse, update it to Shipped',
    'Pay order 7 twice and check there is only one payment','can you press Go for me?','do the payment','I want what is on the first page','Add the mug','clear only the alert saying the ladder is due','remove the note that is about Milk','anyone should be able to see it, so enable public listing'])
    assert.equal(onlyAsks(line),false,line);
});

test('a small amount may be written as a word, an article is no amount',()=>{
  for(const [line,value] of [['add three mugs',3],['the total should be nine','9'],['für zwei Personen',2],['a dozen eggs',12],['Legg to stykker i handlekurven',2]])assert.equal(spelled(line,value),true,line);
  for(const [line,value] of [['check that it has a status',1],['add three mugs',4],['add it to the cart',2],['add thirteen mugs',3],['order 15',5]])assert.equal(spelled(line,value),false,line);
});

test('on and off are states of a switch',()=>{
  const off='#sms:is([type=checkbox],[type=radio],[aria-checked]):not(:checked,[aria-checked="true"])',wait=css=>({wait:{css,condition:'present'}});
  assert.equal(proves(wait(off),'Check that SMS alerts are off'),true);
  assert.equal(proves(wait(off),'Check that SMS alerts are on'),false);
});

test('a compiled check has to carry the claim itself, not a word beside it',()=>{
  const text=(expected,css='#s')=>({assertText:{css,expected}}),has=words=>({wait:{css:'p:has-text("'+words+'")',condition:'visible'}});
  for(const [action,line,name] of [
    [text('Paid'),'Check that order 7 is Paid'],[text('Not found'),'The page should say Not found'],[text('カート (2)'),'ヘッダーに「カート (2)」と表示されているはず'],
    [text('$12'),'the price of the mug is $12'],[text('empty'),'Is the cart empty?'],[text('paid'),'The order is marked as paid'],[text('10'),'The total is 10 in the cart'],[has('enamel mug'),'the enamel mug should be on this page'],
    [wait('disabled','#x'),'Check that the "Send request" button is disabled','Send request'],[wait('checked','#sms'),'Check that SMS alerts are on','SMS'],
    [wait('hidden','#error-message'),'Check that the error message is absent'],[wait('disabled','button:text-is("09:00")'),'the 09:00 slot is disabled'],
  ])assert.equal(provesLine(action,line,name),true,line);
  for(const [action,line,name] of [
    [text('cart'),'Check that the cart is empty'],[text('Cancelled'),'Check that the order is not Cancelled'],[text('Draft'),'it no longer says Draft'],
    [has('error message'),'Check that the error message is absent'],[has('Delete account'),'Check that the Delete account button is missing'],
    [text('Alice'),'The status of "Alice" is paid'],[text('items'),'The cart lists 3 items'],[wait('disabled','button:has-text("Save account")'),'The Delete account button is disabled'],
    [has('credit limit'),'Check that the balance is lower than the credit limit'],[has('the cart'),'Check that the cart is empty'],
    [wait('checked','#basic'),'Check that the selected plan is Pro','Basic'],[wait('enabled','#go'),'Check that 5 seats are available','Go'],
    [wait('disabled','button:text-is("09:00")'),'the 10:00 slot is disabled'],
    [text('order'),'The order became paid'],[text('paid'),'The order is unpaid in the paid list'],
  ])assert.equal(provesLine(action,line,name),false,line);
});

test('an action with a claim is told from two actions',()=>{
  const text=(expected,css='#s')=>({assertText:{css,expected}}),has=words=>({wait:{css:'p:has-text("'+words+'")',condition:'visible'}});
  for(const line of ['Click Buy, verify the receipt appears','Click Buy and check that it says Paid','Open the cart. Make sure it is empty','Click Buy and the receipt should be shown',
    'Click Buy and check the success banner appears','Click Save, then check the Saved message appears','Click Pay and see the receipt','Hit Save and the toast reads Done','Click Buy; the total must be 10'])
    assert.equal(actsAndClaims(line),true,line);
  for(const line of ['Fill in the form and check the terms box','Tick SMS, check the newsletter','Add the mug and check out','User should be able to open the menu','Click Buy'])
    assert.equal(actsAndClaims(line),false,line);
  assert.equal(mayClaim('Click Save and check the total'),true);
  assert.equal(mayClaim('Fill in the form and check the terms box'),false);
  for(const [action,line,told] of [[text('Save'),'Click Save and check that it says Saved',false],[has('Save'),'Click Save and check that it says Saved',false],
    [text('total'),'Click Save and check the total is 10',false],[text('10'),'Click Save and check the total is 10',true],[text('Payment'),'Click Next and check that step 2 says Payment',true],[text('total'),'Click Save and check that 10 is the total',false],[text('Total'),'Click Next and check that the form for 2 nights shows Total',true],[text('Total: 10'),'Click Save and check it says Total: 10',true],
    [text('Saved'),'Click Save and check that it says Saved',true],[wait('visible','body'),'Click Save and the page says Saved',false],[wait('disabled','#x'),'Click Save and check that it is disabled',true]])
    assert.equal(tells(action,line),told,line);
  for(const line of ['A member should be able to easily see the Delete account button','Visitors should be able to review the order','A member should be able to now see the Delete account button','A guest should be able to quickly and easily see the total'])assert.equal(isCheckLine(line),true,line);
});

test('a check proves every word of its claim, and every claim of the sentence',()=>{
  const says=(css,expected)=>({assertText:{css,expected}}),off=css=>({wait:stateWait('disabled',css)});
  for(const [action,sentence,name] of [
    [off('button:has-text("Save")'),'The Delete button is disabled','Save'],[says('h2','Payment'),'The status is Payment failed','Payment'],
    [says('#n','items'),'The cart holds 3 items','0 items'],[says('#total','10'),'The status is paid and the total is 10','10'],
    [says('#p','Parcel weight: 5kg'),'Verify the parcel weighs 10kg','Parcel weight: 5kg'],[says('#d','Delivery within 48h'),'Verify delivery within 24h','Delivery within 48h'],
    [says('#d','Download'),'Check the download of 3GB','Download'],[says('#n','0个商品'),'页面显示3个商品','0个商品'],[says('#a','A5 paper'),'Verify A4 paper','A5 paper'],[says('#m','Opened K8'),'Verify "Opened K7" is shown','Opened K8'],
  ])assert.equal(provesClaims([{action,name}],sentence),false,sentence);
  for(const [action,sentence,name] of [
    [says('#p','Weight 10 kg'),'Verify the parcel weighs 10kg','Weight 10 kg'],[says('#d','Delivery within 24h'),'Verify delivery within 24h','Delivery within 24h'],[says('#v','Version v2.1'),'Verify version v2.1','Version v2.1'],
    [says('#m','Opened K7'),'Verify "Opened K7" is shown','Opened K7'],[off('#delete'),'The Delete button is disabled',''],[says('#status','Payment failed'),'The status is Payment failed','Payment failed'],
    [says('#cart-items','3'),'The cart shows 3 items','3'],[says('#b','3'),'I have "3" unread on the bell','3'],[says('#budget','500'),'The budget is 500 euros by default','500'],[says('#m','is open and is cheap'),'The page says "is open and is cheap"','is open and is cheap'],
  ])assert.equal(provesClaims([{action,name}],sentence),true,sentence);
  assert.equal(provesClaims([{action:says('#s','paid'),name:'paid'},{action:says('#t','10'),name:'10'}],'The status is paid and the total is 10'),true);
  assert.deepEqual(claimsOf('Check that it is red and large'),['Check that it is red and large']);
  for(const line of ['Click Save and check the total is 10','Speichern klicken und prüfen, dass Gespeichert erscheint','Pulsa Guardar y verificar que sale Guardado','Click Save and the page says Saved','Click Buy; the total must be 10','Click Save, it should say: Saved','Click Save and confirm the total is 10','Click Save so that the message Saved appears','Click Buy then you see Thank you'])
    assert.equal(actsAndClaims(line),true,line);
  for(const line of ['Tick the terms and check the newsletter','Open the page that says Pricing','A visitor should be able to join','Cancel my flight to Berlin and confirm it'])assert.equal(actsAndClaims(line),false,line);
});

test('a new text that holds all that the line entered proves only that the result is there',()=>{
  const css=text=>({wait:{css:text,condition:'visible',timeout:'30s'}}),days=text=>/25 March 2027/i.test(text)?['2027-03-25']:[];
  const moved='move it to 2027-03-25 at 16:00, save, then make sure the list shows the new day',list='article:has-text("DL-4821"):has-text("25 March 2027"):has-text("16:00")';
  const entered=['2027-03-25','16:00'],only='Remove both and write down "Coffee", it should be the only note';
  assert.equal(showsEntered(css(list),moved,entered,'DL-4821 24 March 2027 at 9:00',days),true);
  assert.equal(showsEntered(css('ul > li:only-child:has-text("Coffee")'),only,['Coffee'],'Milk Bread',days),true);
  assert.equal(showsEntered(css('p:has-text("Cut on 25 March for Alex")'),'Book it for Alex and check the confirmation shows up',['Alex'],'Name',days),true);
  // The words of a mistake, of another entry, of a claim inside a longer word, and of any message with that name.
  for(const [css2,line,value,name] of [['li:has-text("Bob")','Type Bob in Name, click Add and make sure the list shows the new entry','Bob','Bob already exists'],
    ['li:has-text("Inactive user")','Type Inactive user, click Add and make sure the list shows it as active','Inactive user',''],['li:has-text("Annual report")','Type Ann, click Add and make sure the list shows the new entry','Ann',''],
    ['li:has-text("Ann")','Type Ann, click Add and make sure the list shows the new entry','Ann','Annual report'],['tr:has-text("Total: 25")','Enter 2, click Add and check that the total is 2','2',''],
    ['p:has-text("Saving Bob")','Type Bob, click Add and check the confirmation appears','Bob',''],['p:has-text("Bob")','Type Bob, click Add and check the confirmation appears','Bob',''],
    ...['Username Bob is unavailable','Bob is reserved','Bob is in use','Bob is banned from this team','Adding Bob…','Add Bob to the team?'].map(text=>['li:has-text("Bob")','Type Bob in Name, click Add and make sure the list shows the new entry','Bob',text]),
    ['li:only-child:has-text("Bob")','Type Bob, click Add and check that it shows only admins','Bob','']])assert.equal(showsEntered(css(css2),line,[value],'',days,name),false,css2+line);
  for(const [action,line,values,before] of [
    // Not all that was entered, on the page before, a denial, another claim, no text of its own, or a choice of two.
    [css('article:has-text("16:00")'),moved,entered,''],[css(list),moved,entered,'DL-4821 25 March 2027 at 16:00'],
    [css('p:has-text("Booking for Alex failed")'),'Book it for Alex and check the confirmation shows up',['Alex'],''],
    [css('p:has-text("Alex")'),'Book it for Alex and check that the total is right',['Alex'],''],[css('p:has-text("Alex")'),'Book it for Alex and check that it is confirmed',['Alex'],''],
    [css('p:has-text("Alex")'),'Remove Alex and check the entry does not show up',['Alex'],''],[css('li:has-text("Coffee")'),only,['Coffee'],''],
    [css('p:has-text("Alex"),body'),'Book it for Alex and check the confirmation shows up',['Alex'],''],[css('#done'),'Book it for Alex and check the confirmation shows up',['Alex'],''],
    [css('p:has-text("Alex")'),'Book it and check the confirmation shows up',[],''],
  ])assert.equal(showsEntered(action,line,values,before,days),false,line+' '+action.wait.css);
});

test('a colon in a check does not make it act',()=>{
  for(const line of ['non-stop only and cheapest first, you should then see 3 flights found','take flight DL 118, grab seat 12C, total should then read €97'])assert.equal(isCheckLine(line),false,line);
  assert.equal(isCheckLine('Delivery should take 3 days'),true);
  assert.equal(isCheckLine('On the settings page, switch "SMS alerts" should be off'),true);
  for(const line of ['The page should show the heading: Search results for mugs','The button should have the label: Submit order','The breadcrumb should be Home → Settings','Check that the banner has this text: Book your trip'])assert.equal(isCheckLine(line),true,line);
});

test('a line that names its work before a colon or an arrow acts',()=>{
  for(const line of ['Support inbox cleanup: resolve the upload ticket. It should then read Resolved.','volunteer form: first name Dana, mail dana@example.org -> Next. should end up on step 2'])
    assert.equal(isCheckLine(line),false,line);
  assert.equal(isCheckLine('The status should be: open'),true);
});

test('a message says what a line claims only when it denies it nowhere',()=>{
  for(const [message,words] of [['Paid online is available. Order 7 was not paid.','paid'],['Saved as a draft. It was not saved to your account.','saved'],['Order placed. No order was placed.','order placed'],
    ['Booked! Your seat is not booked.','booked'],['Published? Not yet published.','published'],['Payment not received. Your order is confirmed once paid.','paid'],['Something failed. Paid orders stay open.','paid'],
    ['Do not close this window until your payment is received.','payment is received'],['Do not refresh the page until you see Order confirmed.','order confirmed'],["Don't close the tab while your file is being saved.",'saved']])
    assert.equal(saysMessage(message,words),false,message);
  for(const [message,words] of [['Paid. You will not be charged again.','paid'],['No errors. Saved.','saved'],['0 errors found. Import complete.','import complete'],['Do not close this window. Payment received.','payment received'],['Saved without errors','saved']])
    assert.equal(saysMessage(message,words),true,message);
});

test('"Wait for ..." is an order to wait, no check; a line that checks or acts as well is not one',()=>{
  for(const sentence of ['Wait for the Download receipt link','Wait until the search results appear','Wait up to 30 seconds for the results','wait for the spinner to disappear',
      'Please wait until the dialog closes','Warte bis die Tabelle geladen ist','Attends que le bouton soit visible'])
    assert.equal(waitsFor(sentence),true,sentence);
  for(const sentence of ['Wait 5 seconds','Check that the results appear','Verify the spinner is gone','The results should appear','Wait for the page and then click Search',
      'Click Save and wait for the toast','Wait for the dialog, then verify it says Done'])
    assert.equal(waitsFor(sentence),false,sentence);
});
test('a selector for something that is not on the page names words of the sentence',()=>{
  assert.equal(foundByWords('a:has-text("Download receipt")','Wait for the Download receipt link'),true);
  assert.equal(foundByWords('[role=dialog]','Wait for the confirm dialog to close'),true);
  assert.equal(foundByWords('.spinner','Wait for the spinner to disappear'),true);
  assert.equal(foundByWords('#promo-banner','Wait for the confirm dialog to close'),false);
  assert.equal(foundByWords('[role=status]','Wait for the dialog to close'),false);
});

test('"cookies is shown" is a state of the page, and a value after a credential name is still refused',()=>{
  for(const text of ['If Accept all cookies is shown:','If the cookie banner is visible:','If cookies is hidden','Verify cookies are gone','If the cookie consent is not displayed'])
    assert.doesNotThrow(()=>assertSafePrompt(text,'x'),text);
  for(const text of ['password is hunter2','token is abc123','cookie is a1b2c3','password is shown1','cookie is hidden1'])
    assert.throws(()=>assertSafePrompt(text,'x'),text);
});

test('a wait for a visible element proves a claim of being shown, and no weaker step does',()=>{
  const wait=(css,condition='visible')=>({wait:{css,condition}}),line='Verify the Sign in button is visible';
  assert.equal(provesClaims([{action:wait('#signin'),name:'Sign in'}],line),true);
  assert.equal(provesClaims([{action:wait('#signin','present'),name:'Sign in'}],line),false,'a present element may be hidden');
  assert.equal(provesLine({hover:{css:'#signin'}},line,'Sign in'),false);
  assert.equal(provesLine(wait('#cart'),line,'Cart'),false,'a wait for another element');
  assert.equal(provesLine({assertText:{css:'#cart',expected:'Cart (2)'}},line,'Cart'),false,'the text of another element');
  assert.equal(provesLine({assertValue:{css:'#cart',expected:'2'}},line,'Cart'),false,'the value of another element');
  // Visible is there, there is not visible. A claim of one state is not proven by the wait for another.
  assert.equal(provesClaims([{action:wait('#signin'),name:'Sign in'}],'Check that the Sign in button is not visible'),false);
  assert.equal(provesClaims([{action:wait('#signin'),name:'Sign in'}],'Check that the Sign in button is enabled'),false);
  assert.equal(provesClaims([{action:wait('#signin'),name:'Sign in'}],'Verify the Sign in button is visible and enabled'),false);
  // Other sentences of the same kind.
  assert.equal(provesClaims([{action:wait('#cart-link'),name:'Cart'}],'Verify the Cart link is displayed'),true);
  assert.equal(provesClaims([{action:wait('h1'),name:'Welcome back'}],'Check that the Welcome back heading is shown'),true);
  assert.equal(provesClaims([{action:wait('h1','present'),name:'Welcome back'}],'Check that the Welcome back heading is shown'),false);
  // Bug: a quoted text was proven by "the element that says it now is visible", which also holds when it says something else.
  // Fix: the selector has to look for the text, or the check compares it.
  assert.equal(provesClaims([{action:wait('#result'),name:'Opened K7'}],'Verify "Opened K7" is shown'),false);
  assert.equal(provesClaims([{action:wait('p:has-text("Opened K7")'),name:''}],'Verify "Opened K7" is shown'),true);
  assert.equal(provesClaims([{action:wait('#send'),name:'Send'}],'Check that the "Send" button is shown'),true);
});

test('a value of a field is claimed by what is selected in it, and only by that field',()=>{
  const value=(css,expected)=>({assertValue:{css,expected}}),line='Verify the Size dropdown has 42 selected';
  assert.equal(provesLine(value('#size','42'),line,'Size'),true);
  assert.equal(provesLine(value('#size','43'),line,'Size'),false);
  assert.equal(provesLine(value('#size','42'),'Check that the Country list has Spain chosen','Size'),false);
  assert.equal(provesLine(value('#country','ES'),'Check that the Country list has ES chosen','Country'),true);
  assert.equal(provesLine(value('#qty','3'),'Verify the Quantity field has 3 entered','Quantity'),true);
});

test('a line that keeps a value in a variable claims nothing, and a line that also checks does',()=>{
  for(const line of ['Remember what is typed in the receipt email field as EMAIL','Read the order number into @id','Store the page title as TITLE','Save the total to TOTAL.'])
    assert.equal(provesClaims([],line),true,line);
  for(const line of ['Remember the total as TOTAL and verify it is 10','Verify the receipt email field is visible','Check that the total is 10'])
    assert.equal(provesClaims([],line),false,line);
});

test('a check of the text of one element is proven by its own words and the element of the line',async()=>{
  const target=css=>async()=>({hover:{css}}),line='Verify the order number starts with ORD-';
  const starts=await ownStep({checkText:{ref:1,startsWith:'ORD-'}},line,target('#order-number'));
  assert.equal(proves(starts,line),true);
  assert.equal(proves(starts,'Verify the order number ends with ORD-'),false,'another way to compare');
  assert.equal(proves(starts,'Verify the order number does not start with ORD-'),false);
  assert.equal(provesClaims([{action:starts,name:''}],line),true);
  const other=await ownStep({checkText:{ref:1,startsWith:'ORD-'}},line,target('#total'));
  assert.equal(provesClaims([{action:other,name:'Total'}],line),false,'the check is on another element');
  const ends=await ownStep({checkText:{ref:1,endsWith:'-X'}},'Check that the reference ends with -X',target('#reference'));
  assert.equal(provesClaims([{action:ends,name:''}],'Check that the reference ends with -X'),true);
  const pattern=await ownStep({checkText:{ref:1,matches:'^ORD-\\d{5}$'}},'Check that the order number matches the pattern ^ORD-\\d{5}$',target('#order-number'));
  assert.equal(provesClaims([{action:pattern,name:''}],'Check that the order number matches the pattern ^ORD-\\d{5}$'),true);
  assert.equal(tells(starts,'Click Save and verify the order number starts with ORD-'),true);
});

test('a denial before the named state is proved by the check of that state',()=>{
  const checks=expected=>[{action:{assertValue:{css:'#status',expected}},name:'Status of Ada'}];
  const line='confirm Ada is not suspended or invited, her status must be Active';
  assert.equal(namedState(line),'Active');
  assert.equal(provesClaims(checks('Active'),line),true);
  assert.equal(provesClaims(checks('Suspended'),line),false);
  // Another thing keeps its own claim, and a lone denial is no named state.
  for(const other of ['the cart is not empty and the total must be Free','Ada is not Active','Ada is not suspended, Bob must be Active']){
    assert.equal(namedState(other),undefined,other);
    assert.equal(provesClaims(checks('Active'),other),false,other);
  }
});

// Bug: any "its X must be Y" dropped the denial before it, so "not locked, its plan must be Pro" passed without a look at the lock.
test('a denial of another property than the named one keeps its own claim',()=>{
  const checks=expected=>[{action:{assertValue:{css:'#field',expected}},name:'Field of Carter'}];
  for(const [line,named] of [['confirm Carter is not deleted, his role must be Admin','Admin'],['confirm the account is not locked, its plan must be Pro','Pro'],
    ['confirm the invoice is not overdue, its currency must be EUR','EUR'],['confirm the invoice is not overdue, it must be EUR','EUR'],
    ['confirm Carter is not an owner, his status must be Active','Active']]){
    assert.equal(namedState(line),undefined,line);
    assert.equal(provesClaims(checks(named),line),false,line);
  }
  assert.equal(namedState('confirm Carter is not suspended, it must be Active'),'Active');
});

// Bug: every "until" made a read repeat, so a failing check of a state could pass up to 25 seconds later.
test('a line waits for a job only when it says to wait, not when it claims until when',()=>{
  for(const line of ['Check the plan is valid until 2027','Check the job runs every 5 minutes','Check that the status is pending until approved','Vérifie que le prix est 5 bis rue'])
    assert.equal(waitsOnJob(line),false,line);
  for(const line of ['Start a report and wait until it is done','Start a report and poll it until it is done','Read the job until it finishes','Read the job until the job is done',
    'Read the job till done','Keep checking the job'])assert.equal(waitsOnJob(line),true,line);
});

// Bug: a denial of one property was dropped because another property was named after it.
test('a denial is dropped only for a state of the same kind, said of nothing but its subject',()=>{
  for(const line of ['the door is not locked, it must be Closed','the invoice is not paid, its status must be Shipped',
    'the total shows 10 but Carter is not suspended, his status must be Active','the job is not archived, it must be Running'])
    assert.equal(namedState(line),undefined,line);
  for(const [line,state] of [['Carter is not suspended or invited, his status must be Active','Active'],['confirm that the door is not open, it must be Closed','Closed'],
    ['the invoice is not overdue, its status must be Paid','Paid']])assert.equal(namedState(line),state,line);
});

// Bug: "do not wait", "the poll is closed" or "Carter attends" made a line wait.
test('a negated wait and a noun are no order to wait',()=>{
  for(const line of ['Do not wait, check that the job is done','There is no need to wait: the status is done',"Don't poll, read the job once",
    'Check the job without waiting','The poll is closed','Check that the wait time is 5','The number of polls is 3','Check that Carter attends',
    'Verify the waiting list is empty','Check the job status is queued before the workers poll it','Check that the queue shows 3 pending polls',
    'Go to poll results','Add a comment to poll 3','Click the link to Poll Manager','Check the Warteschlange is empty','Check the order status is aguardando pagamento','Check that the status is en espera'])assert.equal(waitsOnJob(line),false,line);
  for(const line of ['Wait until the job is done','then poll it','Please wait for the job to finish','Keep checking till it finishes',
    'Start the job and wait until it is done','attends que le travail soit fini','Poll the job until done','Poll job 7','Poll /api/job every second','Start the job, then keep polling','Warte, bis der Job fertig ist','Espera hasta que termine','Aguarde o trabalho','Do not stop, wait until it is done'])assert.equal(waitsOnJob(line),true,line);
});
