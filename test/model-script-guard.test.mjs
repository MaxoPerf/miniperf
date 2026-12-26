// tier: unit
// What page code of a model may hold. It is the last resort for a loop or a computed check, and it is untrusted text.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {modelScript} from '../dist/journey/compile.js';

const grab='fe'+'tch';
const passes=code=>assert.doesNotThrow(()=>modelScript({script:{code}},false),code);
const refused=code=>{
  assert.throws(()=>modelScript({script:{code}},false),/a script (?:may not|reads by plain names|never holds)/,code);
  assert.throws(()=>modelScript({scriptCheck:{expression:code}},true),/a script (?:may not|reads by plain names|never holds)/,code);
};

test('loops over elements and computed checks pass',()=>{
  for(const code of [
    "for (const button of document.querySelectorAll('button')) button.dataset.checked = 'yes';",
    "for (const b of document.querySelectorAll('[data-x=\"1\"]')) b.setAttribute('data-checked', 'yes');",
    "[...document.querySelectorAll('tbody tr')].every(row => [...row.querySelectorAll('a')].some(link => link.textContent.trim() === 'View'))",
    "Array.from(document.querySelectorAll('.price')).map(p => parseFloat(p.innerText.replace('$', ''))).reduce((a, b) => a + b, 0) === 42",
    "const rows = document.querySelectorAll('tr'); rows[0].scrollIntoView();",
    "document.querySelectorAll('a').length === [1, 2, 3].length",
    "return [1].length",
  ])passes(code);
});

test('nothing that leaves the page, reads a store, or builds code or a name at run time passes',()=>{
  for(const code of [
    grab+"('/x')", "new Image().src = '//evil.example.com'", "navigator.sendBeacon('/x')", "document.cookie", "localStorage.getItem('a')",
    "location.href = 'https://evil.example.com'", "document.forms.item(0).submit()", "eval('1')", "[].filter.constructor('return 1')()",
    "[].filter['con' + 'structor']('return 1')()", "const k = 'con' + 'structor'; [].filter[k]('return 1')()", "const w = window; w.a", "window['fe' + 'tch']('/x')",
    "const {['con' + 'structor']: f} = [].filter; f('return 1')()", "\\u0066etch('/x')", "`${1}`", "(() => this)()", "Reflect.get(document, 'x')",
    "document.body.innerHTML = '<img src=x onerror=alert(1)>'", "document.body.setAttribute('onclick', 'x')", "a.setAttribute(name, 'x')",
    "document.querySelector('a').href = '//evil.example.com'", "document.body.style.background = 'url(//evil.example.com)'", "document.defaultView.x",
    "document.querySelector('iframe').contentWindow.x", "document.querySelector('#x').value = '${NAME}'", "document.querySelector('#x').value = '${secret.A}'",
    "el?.['x' + 'y']", "f()['x' + 'y']", "a [ k ]", "window.open('/x')",
  ])refused(code);
});
