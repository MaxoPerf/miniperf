// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveNativeTool } from '../dist/native-tools.js';

test('native JMeter probing uses the exact per-execution Java home and PATH',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'java-env-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const home=join(dir,'java-home');await mkdir(join(home,'bin'),{recursive:true});
 const java=join(home,'bin','java'); await writeFile(java,`#!${process.execPath}\nconsole.error('openjdk version "21.0.2"')\n`); await chmod(java,0o755);
 const jmeter=join(dir,'jmeter'); await writeFile(jmeter,`#!${process.execPath}\nif (process.env.JAVA_HOME !== ${JSON.stringify(home)} || process.env.CHECK_ENV !== 'child') process.exit(3); console.log('Apache JMeter (5.6.3)')\n`);await chmod(jmeter,0o755);
 const resolved=await resolveNativeTool('jmeter',{configuredPath:jmeter,env:{...process.env,JAVA_HOME:home,CHECK_ENV:'child'},downloadsDisabled:true});
 assert.equal(resolved.env.JAVA_HOME,home);assert.equal(resolved.env.CHECK_ENV,'child');
});
