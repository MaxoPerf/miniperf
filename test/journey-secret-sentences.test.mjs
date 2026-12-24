// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assertSafePrompt,compileSteps} from '../dist/journey/compile.js';

function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'secret-words-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'login.yaml'),'scenarios: {}');
  const asked=[];
  const compile=(instruction,actions)=>compileSteps([{ai:instruction}],{file:join(dir,'login.yaml'),scenario:'login',frozen:false,signal:t.signal,
    provider:async prompt=>{asked.push(prompt);return actions;}});
  return {asked,compile,lock:join(dir,'login.lock.yaml')};
}
const type=(css,name)=>({type:{css,value:'${secret.'+name+'}'}});
const click={click:{css:'#go'}};

test('natural sentences that name a secret reach the provider with the reference only',async t=>{
  const s=setup(t);
  const user=type('#user','USER'),pass=type('#password','PASS'),pin=type('#pin','PIN'),token=type('#token','TOKEN');
  for(const [sentence,actions] of [
    ['Log in as ${secret.USER} with password ${secret.PASS}',[user,pass]],
    ['Sign in with ${secret.USER} with password ${secret.PASS} and click button "Sign in"',[user,pass,click]],
    ['Use ${secret.PIN} as the PIN',[pin]],
    ['Enter ${secret.PIN} as the PIN and click #go',[pin,click]],
    ['Fill in the password field with ${secret.PASS}',[pass]],
    ['Type ${secret.TOKEN} as the access token',[token]],
    ['Fill "Username" with mira and "Password" with ${secret.PASS}, then press Sign in.',[{type:{css:'#user',value:'mira'}},pass,click]],
    ['log in, user mira, password ${secret.PASS}',[{type:{css:'#user',value:'mira'}},pass]],
    ['1) username mira 2) password ${secret.PASS} 3) check the remember box 4) sign in',[{type:{css:'#user',value:'mira'}},pass,click]],
    ['Lehne alle Cookies ab',[click]],['that cookie thing at the bottom: say no to everything',[click]],['say yes to cookies, after that go to the classes page',[click]],['go to the forgotten password page',[click]],
    ['ask for another one-time code',[click]],['Reject all the cookies and continue',[click]],
    ['Log in as a@example.com (password ${secret.PASS}) and use the token to create an order for product 2',[pass]],
    ['1. authenticate as a@example.com, password ${secret.PASS} 2. POST an order with quantity 1',[pass]],
    ['i want to get a token for a@example.com (password: ${secret.PASS})',[pass]],
    ['sign in as mira with password ${secret.PASS} and open the orders page',[pass]],
    ['Set my currency to USD and check that the cookie is remembered',[click]],["Autorise uniquement les cookies d'analyse, pas le marketing, puis enregistre",[click]],
    ['すべてのCookieを許可してから、Classes を開いて',[click]],
    ['cookies: manage -> analytics yes, marketing no. after that sign up mira@example.org for the news',[click]],
    ['Erlaube bei den Cookies nur Statistik und melde danach mira@example.org an.',[click]],
    ['Enter ${secret.PASS} into the Contraseña field',[pass]],['Fill the "Passwort" field with ${secret.PASS}',[pass]],
  ])await s.compile(sentence,actions);
  assert.equal(s.asked.length,26);
  for(const sentence of ['Accept cookies and search for iPhone14','Accept cookies and type SAVE2024 into the coupon field','Accept cookies and check that the total equals 10',
    'Accept cookies, then set it to dark mode','Accept cookies and open flight AB1234','Reject cookies and set the value of the slider to 5',
    'trigger the forgot-password mail for ana@example.com','Check that the Passwort field is visible','Click the Passwort anzeigen link'])assertSafePrompt(sentence,'x');
  assert.throws(()=>assertSafePrompt('that cookie thing: set it to abc12345','x'),/secret reference/);
});

test('a literal beside a reference is refused before any provider call',async t=>{
  const s=setup(t);
  for(const sentence of ['Log in as ${secret.USER} with password hunter2','Use hunter2 as the password',
    'Fill in the password field with ${secret.PASS} then type hunter2','Fill "Password" with hunter2','Fill "Password" with ${secret.PASS} then type hunter2',
    'Fill "Username" with mira and "Password" with ${secret.PASS} or password hunter2','Fill "Password" with ${secret.PASS}, then press Go and type hunter2','Accept the cookie session=af31','Send the cookies session=af31',
    'user mira, password ${secret.PASS}, or password sunshine','password ${secret.PASS} sunshine','password ${secret.PASS}, then type sunshine',
    'password ${secret.PASS}, demo-pass','password ${secret.PASS} and use the token abcdef to order','log in with password ${secret.PASS} and send the bearer abcdef','password ${secret.PASS} and pin 1234',
    'password ${secret.PASS} and create an order with key af31x','password ${secret.PASS} and create order "x=1"','Set the cookie sunshine','Set the cookie to mira@example.org','the cookie mira@example.org','Accept cookies -> sid=abc123def','Allow cookies, session: mira@example.org',
    'The session cookie → sunshine','cookie: → sunshine','For the cookie -> sunshine','Session cookie -> swordfish','cookie → is sunshine','Accept cookies → session is sunshine','La cookie → girasol',
    'Log in to the cookie page with P@ssw0rd.Summer2024','Cookie page: sign in as mira, P@ss.w0rd','The cookie for the test is Xk9@Qz7f.ab','For the cookie use abc@x.y','Pon la cookie a abc@x.io','cookies abc@x.io',
    'Cookieに abc123@def.gh を設定','密码是 Summ3r@Winter.de ,接受cookie','cookies: yes, sign up P@ssw0rd.Summer','The cookie is → sunshine','cookies: manage -> sunshine','The session cookie, in settings → sunshine','Accept cookies, session=abc123def','Accept the cookie, then set it to abc123','Accept the cookie. abc123 is its value','Accept all cookies, sid abc123def456','The session cookie: sunshine','For the session cookie, sunshine','Accept cookies, session is sunshine',
    'Log in with password let me in','Log in with password change me','Sign in: password one long code','The new password is one-time','Log in with password: let me in',
    'Passwort hunter2 eingeben','Gib das Kennwort hunter2 ein','Contraseña hunter2','mot de passe hunter2','Inicia sesión con la contraseña demo-pass','the cookie is sunshine','get a token for sunshine, password: hunter2','Open the page with the cookie sunshine',
    'Check that the cookie equals sunshine','Add sunshine as a cookie af31','the password is wrong-horse','the password is sunshine','Type 482913 as the one-time code','reset password sunshine',
    'Type hunter2 into the reset password form','Fill the change password form with hunter2','Log in with hunter2 as the wrong password','The wrong password is hunter2',
    'I forgot my password, it was hunter2','I forgot my password, it was sunshine@example.com-1','Enter hunter2 to confirm password reset','Type 482913 as a new one-time code',
    'Type abc123XYZsess into the cookies field','Accept cookies abc123XYZsess','Log in with password ${secret.A}, then change it to Sunshine','Type password ${secret.A} and the new one swordfish',
    'Use hunter2 as the password, not ${secret.A}','password hunter2, then password ${secret.A}','my reset password is a@example.com','reset it: password: a@example.com',
    'Log in with password ${secret.A} 482913','the password is password','credentials hunter2 are wrong','Sign in with password ${secret.PASS} hunter2'])
    await assert.rejects(s.compile(sentence,[click]),/use a secret reference for sensitive instructions/,sentence);
  assert.deepEqual(s.asked,[]);
});

test('a new result must type each named secret as a whole value and use it nowhere else',async t=>{
  const s=setup(t),sentence='Log in as ${secret.USER} with password ${secret.PASS}';
  const user=type('#user','USER'),pass=type('#password','PASS');
  for(const actions of [[user],[user,{type:{css:'#password',value:'x${secret.PASS}'}}],
    [user,pass,{assertText:{css:'#note',expected:'${secret.PASS}'}}],[click]])
    await assert.rejects(s.compile(sentence,actions),/as the whole value of a type action|invalid or unsafe compiled action|a password is never written/);
  assert.equal(existsSync(s.lock),false);
});

test('a message about a password can be checked in plain words',async t=>{
  const s=setup(t),checked=[{assertText:{css:'#error',expected:'wrong password'}}];
  await s.compile('make sure an error about the wrong password appears',checked);
  for(const sentence of ['User should be told that the username or password is wrong','make sure short passwords are rejected with a message',
    'I expect a complaint that the password is too short','Check that the password must be at least 10 characters error is shown',
    'the page should show "Wrong username or password."','I forgot my password, my mail is mira@example.com','enter mira@example.com and ask for the password reset mail','open password recovery'])assertSafePrompt(sentence,'x');
});
