// tier: unit
// JSONPath of response checks: filters, descent, wildcards, slices and unions, without ever running path text as code.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {entryLimit,nodeLimit,parseJsonPath,selectJsonPath} from '../dist/journey/jsonpath.js';

const shop={
  items:[{id:1,kind:'a',price:5,tags:['x']},{id:2,kind:'b',price:15},{id:3,kind:'a',price:25,tags:[]},{id:'4',kind:'c'}],
  tree:{id:9,child:{id:10,list:[{id:11},{other:true}]}},
  name:'shop',
};
const read=(path,document=shop,budget={entries:entryLimit,nodes:nodeLimit})=>selectJsonPath(parseJsonPath(path),document,budget);

test('filters compare, combine with && and ||, negate and test for existence',()=>{
  assert.deepEqual(read("$.items[?(@.kind=='a')].id"),[1,3]);
  assert.deepEqual(read('$.items[?(@.price>10)].id'),[2,3]);
  assert.deepEqual(read('$.items[?(@.price>=15 && @.price<=25)].id'),[2,3]);
  assert.deepEqual(read("$.items[?(@.kind=='b' || @.price<10)].id"),[1,2]);
  assert.deepEqual(read("$.items[?(@.kind!='a')].id"),[2,'4']);
  assert.deepEqual(read('$.items[?(@.tags)].id'),[1,3]);
  assert.deepEqual(read('$.items[?(!@.tags)].id'),[2,'4']);
  assert.deepEqual(read("$.items[?((@.kind=='a' || @.kind=='b') && @.price>10)].id"),[2,3]);
  assert.deepEqual(read('$.items[?@.price>10].id'),[2,3]);
  assert.deepEqual(read("$.items[?(@.id==$.tree.id)].id"),[]);
  assert.deepEqual(read('$.items[?(@.tags[0]=="x")].id'),[1]);
});

test('a number never equals a text in a filter, and only like types are ordered',()=>{
  assert.deepEqual(read("$.items[?(@.id=='4')].kind"),['c']);
  assert.deepEqual(read('$.items[?(@.id==4)].kind'),[]);
  assert.deepEqual(read("$.items[?(@.id>'1')].kind"),['c']);
  assert.deepEqual(read('$.items[?(@.price==null)].id'),[]);
});

test('descent, wildcards, slices, unions and negative indices',()=>{
  assert.deepEqual(read('$..id'),[1,2,3,'4',9,10,11]);
  assert.deepEqual(read('$.tree..id'),[9,10,11]);
  assert.deepEqual(read('$.tree.*.id'),[10]);
  // `[*]` takes array entries only, `.*` also the values of an object.
  assert.deepEqual(read('$.tree[*]'),[]);
  assert.deepEqual(read('$.tree.*'),[9,shop.tree.child]);
  assert.deepEqual(read('$.items[*].id'),[1,2,3,'4']);
  assert.deepEqual(read('$.items[1:3].id'),[2,3]);
  assert.deepEqual(read('$.items[:2].id'),[1,2]);
  assert.deepEqual(read('$.items[::2].id'),[1,3]);
  assert.deepEqual(read('$.items[-2:].id'),[3,'4']);
  assert.deepEqual(read('$.items[::-1].id'),['4',3,2,1]);
  assert.deepEqual(read('$.items[0,2].id'),[1,3]);
  assert.deepEqual(read("$['name','tree'].id"),[9]);
  assert.deepEqual(read("$['name','items'][0]"),[shop.items[0]]);
  assert.deepEqual(read('$.items[-1].kind'),['c']);
  assert.deepEqual(read('$..[?(@.id==11)]'),[{id:11}]);
  assert.deepEqual(read('$..*').length>10,true);
});

test('which paths give a list: several matches, one match stays a value',()=>{
  const projects=path=>parseJsonPath(path).project;
  for(const path of ['$.a[*]','$..a','$.a[?(@.b)]','$.a[1:2]','$.a[0,1]','$.*'])assert.equal(projects(path),true,path);
  for(const path of ['$','$.a.b','$.a[0]','$.a[-1]',"$['a.b']"])assert.equal(projects(path),false,path);
});

test('paths that can run script text, or are not paths, are refused',()=>{
  for(const path of ['$.a[?(process.exit(1))]','$.a[?(eval("1"))]','$.a[?(@.b==(1+1))]','$.a[(@.length-1)]',"$.a[?(@.b=='x')",
    '$.a[?(@.b=1)]','$.a[?(1)]','$.a[?(@.*==1)]','$..a[?(@..b==1)]','a.b','$.','$..','$.a[',"$.a[?(@.b=~'x')]",'$.a[1:2:3:4]',
    '$.a[?'+'('.repeat(10)+'@.b'+')'.repeat(10)+']','$'+'.a[*]'.repeat(33),'$.'+'a'.repeat(5000)])
    assert.equal(parseJsonPath(path),undefined,path);
  // Text that looks like code is only text.
  assert.deepEqual(read("$.items[?(@.kind=='process.exit(1)')]"),[]);
});

test('a hostile body stops at the entry and node limits, with the limit named',()=>{
  const wide=Array.from({length:entryLimit+1},(_,id)=>({id}));
  assert.throws(()=>read('$[*].id',wide),/expansion exceeded 4096/);
  assert.throws(()=>read('$[?(@.id>0)]',wide),/expansion exceeded 4096/);
  assert.equal(read('$[*].id',wide.slice(0,entryLimit)).length,entryLimit);
  // The same budget is spent by every path of one response.
  const budget={entries:entryLimit,nodes:nodeLimit};
  selectJsonPath(parseJsonPath('$[*]'),wide.slice(0,3000),budget);
  assert.throws(()=>selectJsonPath(parseJsonPath('$[*]'),wide.slice(0,3000),budget),/expansion exceeded/);
  const deep=Array.from({length:30},()=>Array.from({length:50},()=>({a:{b:{c:1}}})));
  assert.throws(()=>read('$..c',deep,{entries:entryLimit,nodes:1000}),/descent exceeded/);
  assert.equal(read('$..c',deep).length,1500);
  assert.throws(()=>read('$..c',Array.from({length:entryLimit+1},()=>({c:1}))),/matched more than 4096/);
});

test('keys that name private fields are listed for masking, also inside filters',()=>{
  assert.deepEqual(parseJsonPath('$.user.password').keys,['user','password']);
  assert.deepEqual(parseJsonPath("$.users[?(@.token=='x')].id").keys.includes('token'),true);
});
