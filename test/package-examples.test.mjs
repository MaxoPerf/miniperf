// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const npmCli=process.env.npm_execpath?.endsWith('npm-cli.js')?process.env.npm_execpath:
  process.platform==='win32'?join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'):undefined;

test('running Python examples leaves npm package contents unchanged',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'example-pack-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const source='examples/engines/python-pytest/suite/test_books.py';
  const suite=dirname(join(cwd,source));
  mkdirSync(suite,{recursive:true});
  for(const file of ['package.json',source,'examples/.npmignore'])copyFileSync(join(root,file),join(cwd,file));
  const pack=()=>JSON.parse(execFileSync(npmCli?process.execPath:'npm',[...(npmCli?[npmCli]:[]),'pack','--offline','--ignore-scripts','--workspaces=false','--json'],{cwd,encoding:'utf8'}))[0];
  const clean=pack();
  assert.deepEqual(clean.files.map(file=>file.path).sort(),[source,'package.json']);
  for(const path of ['__pycache__/test_books.cpython-314-pytest-9.0.2.pyc','__pycache__/marker','.pytest_cache/v/cache/nodeids']){
    const file=join(suite,path);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,'generated');
  }
  writeFileSync(join(cwd,'examples/price.pyc'),'generated');
  const dirty=pack();
  assert.deepEqual(dirty.files,clean.files);
  assert.equal(dirty.integrity,clean.integrity);
});
