// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gatlingApiPom,gatlingApiVersion} from '../dist/executors/load/gatling-api-pom.js';
import {requireDriverVersion} from '../dist/journey/api-driver-pin.js';
import {gatlingPom} from '../dist/executors/classic/gatling-generated.js';

test('offline Gatling pin and launch use the same reviewed dependency and never copy project settings',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gatling-pin-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const select=version=>writeFile(join(dir,'pom.xml'),'<project><properties><gatling.version>'+version+
    '</gatling.version></properties><build>untrusted</build></project>');
  assert.equal(await gatlingApiVersion(undefined,t.signal),'3.13.5');
  assert.equal(gatlingApiPom(await gatlingApiVersion(dir,t.signal)),gatlingPom);
  await select('3.13.5');
  assert.equal(gatlingApiPom(await gatlingApiVersion(dir,t.signal)),gatlingPom);
  await select('3.13.4');
  const version=await gatlingApiVersion(dir,t.signal);
  const pom=gatlingApiPom(version);
  assert.ok(gatlingPom.includes('gatling-charts-highcharts</artifactId><version>3.13.5<'));
  assert.ok(pom.includes('gatling-charts-highcharts</artifactId><version>3.13.4<'));
  assert.ok(pom.includes('maven-compiler-plugin</artifactId><version>3.13.0<'));
  assert.ok(pom.includes('gatling-maven-plugin</artifactId><version>4.14.0<'));
  assert.ok(!pom.includes('untrusted'));
  await requireDriverVersion('gatling','3.13.4',t.signal,version);
  await assert.rejects(requireDriverVersion('gatling','3.13.5',t.signal,version),/Driver mismatch/);
  for(const value of ['3.13.6','3.13.4-SNAPSHOT','3.13.4</gatling.version><gatling.version>3.13.5']){
    await select(value);
    await assert.rejects(gatlingApiVersion(dir,t.signal),/Gatling bundle version/);
  }
});
