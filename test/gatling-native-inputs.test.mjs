// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const run = promisify(execFile);
const cli = resolve('dist/cli.js');
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const javaHome = process.env.MINIPERF_GATLING_JAVA_HOME;
const repository = process.env.MINIPERF_GATLING_MAVEN_REPOSITORY;
const live = {timeout:140_000, skip:bundle && javaHome && repository ? false : 'requires the offline Gatling Maven bundle and JDK'};

async function fixture(t, legacy) {
  const root = await mkdtemp(join(tmpdir(), 'native-gatling-inputs-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const temp = join(root,'tmp');
  const source = join(root,'source');
  const classes = join(root,'compiled');
  const depClasses = join(root,'dependency-classes');
  await Promise.all([temp, join(source,'catalog'),join(source,'resources'),classes,depClasses,join(root,'libs')].map(path=>mkdir(path,{recursive:true})));
  await writeFile(join(root,'pom.xml'),'caller POM stays untouched\n');
  const hits=[];
  const server=createServer((req,res)=>{hits.push([req.url,req.headers['x-fixture'],req.headers['x-resource']]);res.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const address='http://127.0.0.1:'+server.address().port;
  const helperFile=join(root,'Header.java');
  await writeFile(helperFile,'package companion; public class Header { public static String value() { return "external jar"; } }\n');
  const javac=join(javaHome,'bin/javac'), jar=join(javaHome,'bin/jar');
  await run(javac,['--release','11','-d',depClasses,helperFile]);
  const dependency=join(root,'libs','header dependency.jar');
  await run(jar,['--create','--file',dependency,'-C',depClasses,'.']);
  await writeFile(join(depClasses,'extra.txt'),'classpath resource');
  const extra=join(root,'libs','additional data.jar');
  await run(jar,['--create','--file',extra,'-C',depClasses,'extra.txt']);
  const resource='proof-from-resource';
  await writeFile(join(source,'resources','witness.txt'),resource);
  const primary=join(source,'catalog','Selected.java');
  await writeFile(primary,`package catalog;
import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
import java.nio.charset.StandardCharsets;
public class Selected extends Simulation {
  public Selected() throws Exception {
    String value;
    try (var in = getClass().getResourceAsStream("/witness.txt")) {
      value = new String(in.readAllBytes(), StandardCharsets.UTF_8);
    }
    setUp(scenario("chosen").exec(http("jar or source").get("${address}/" + value)
      .header("X-Fixture", companion.Header.value())
      .header("X-Resource", new String(getClass().getResourceAsStream("/extra.txt").readAllBytes(), StandardCharsets.UTF_8)))
      .injectOpen(atOnceUsers(1)));
  }
}`);
  const second=join(source,'catalog','Other.java');
  await writeFile(second,`package catalog;
import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
public class Other extends Simulation {{
  setUp(scenario("other").exec(http("other").get("${address}/wrong")).injectOpen(atOnceUsers(1)));
}}`);
  // Compile independently of the adapter and its generated POM.
  const official = join(repository,'io/gatling');
  const gatlingJars=legacy ? [join(legacy,'lib','*')] : ['gatling-core-java','gatling-http-java','gatling-core','gatling-http','gatling-commons']
    .map(name=>join(official,name,'3.13.5',name+'-3.13.5.jar'));
  await run(javac,['--release','11','-classpath',[dependency,...gatlingJars,...(legacy?[]:[join(repository,'org/scala-lang/scala-library/2.13.16/scala-library-2.13.16.jar')])].join(delimiter),
    '-d',classes,primary,second]);
  await copyFile(join(source,'resources','witness.txt'),join(classes,'witness.txt'));
  await run(jar,['--create','--file',join(root,'multiple.jar'),'-C',classes,'.']);
  await run(jar,['--create','--file',join(root,'one.jar'),'-C',classes,'catalog/Selected.class','-C',classes,'witness.txt']);
  async function launch(id,scenario,settings={}) {
    const readInputs=()=>Promise.all([dependency,extra,join(root,'multiple.jar'),join(root,'one.jar')].map(path=>readFile(path)));
    const original=await readInputs();
    const artifacts=join(root,'outputs',id);
    await writeFile(join(root,'suite.yml'),stringify({
      settings:{'artifacts-dir':artifacts}, modules:{gatling:{path:join(bundle,'mvnw'),...settings}},
      execution:[{executor:'gatling',scenario:'shop'}], scenarios:{shop:scenario},
    }));
    let code=0, output='';
    try {const result=await run(process.execPath,[cli,'-n','suite.yml'],{cwd:root,env:{...process.env,TMPDIR:temp,JAVA_TOOL_OPTIONS:'-Dgatling.data.enableAnalytics=false'},timeout:75_000});output=result.stdout+result.stderr;}
    catch(error){code=error.code;output=String(error.stdout)+String(error.stderr);}
    assert.deepEqual(await readInputs(),original);
    assert.equal(await readFile(join(root,'pom.xml'),'utf8'),'caller POM stays untouched\n');
    assert.ok(!(await readdir(root)).includes('target'));
    assert.ok(!(await readdir(temp)).some(name=>name.startsWith('miniperf-gatling-')));
    const cliOutput=output;
    if(code!==0){
      const native=(await readdir(artifacts).catch(()=>[])).find(name=>name.startsWith('gatling-'));
      if(native)for(const name of ['stdout.log','stderr.log'])output+=(await readFile(join(artifacts,native,name),'utf8').catch(()=> '')).slice(-1800);
    }
    return {code,output,cliOutput,artifacts};
  }
  async function checkPositive(id,scenario,module) {
    const hitsBefore=hits.length;
    const {code,output,artifacts}=await launch(id,scenario,module);
    assert.equal(code,0,output);
    assert.deepEqual(hits.slice(hitsBefore),[['/'+resource,'external jar','classpath resource']]);
    const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const named=rows.filter(row=>row.label==='jar or source'&&row.outcome==='all');
    assert.equal(named.reduce((n,row)=>n+row.count,0),1);
    assert.ok(named.every(row=>row.sample_kind==='request'&&row.succ===1));
  }
  return {checkPositive,launch,hits,source,root,address,dependency:relative(root,dependency),extra:relative(root,extra)};
}

// feature: workloadKeys/gatling workloadKeys/additional-classpath
test('standalone Gatling JAR selects its class and loads bundled and external resources',live,async t=>{
  const {checkPositive,dependency,extra}=await fixture(t);
  await checkPositive('selected',{script:'multiple.jar',simulation:'catalog.Selected','additional-classpath':[dependency]},{'additional-classpath':[extra]});
  await checkPositive('automatic',{script:'one.jar'},{'additional-classpath':['libs']});
});

test('standalone Gatling source directory compiles against classpath JARs and preserves resources',live,async t=>{
  const {checkPositive,source,root,dependency,extra}=await fixture(t);
  await checkPositive('selected-source',{script:'source',simulation:'catalog.Selected'},{'additional-classpath':[dependency,extra]});
  await rm(join(source,'catalog','Other.java'));
  const standard=join(root,'layout/src/test');
  await mkdir(standard,{recursive:true});
  await rename(join(source,'resources'),join(standard,'resources'));
  await rename(source,join(standard,'java'));
  await checkPositive('single-source',{script:'layout','additional-classpath':[dependency,extra]});
});

test('standalone Gatling rejects ambiguous and missing classes and missing classpath entries',live,async t=>{
  const {launch,hits,dependency,root,source}=await fixture(t);
  for(const [id,spec,reason] of [
    ['ambiguous',{script:'multiple.jar','additional-classpath':[dependency]},/more than 1 simulation|ambiguous/i],
    ['ambiguous-source',{script:'source','additional-classpath':['libs']},/more than 1 simulation|ambiguous/i],
    ['missing-class',{script:'one.jar',simulation:'catalog.Missing','additional-classpath':[dependency]},/catalog\.Missing/],
    ['missing-library',{script:'one.jar',simulation:'catalog.Selected','additional-classpath':['no-such.jar']},/no-such\.jar/],
  ]){
    const {code,output,cliOutput}=await launch(id,spec);
    assert.notEqual(code,0);
    assert.match(cliOutput,reason,output);
  }
  if (process.platform !== 'win32') {
    const linked=join(root,'linked/src/test');
    await mkdir(linked,{recursive:true});
    await symlink(source,join(linked,'java'),'dir');
    const invalid=await launch('linked',{script:'linked'});
    assert.notEqual(invalid.code,0);
    assert.match(invalid.cliOutput,/symbolic link/i);
  }
  assert.deepEqual(hits,[]);
});

// feature: workloadKeys/maven-repository
test('standalone Gatling compiles Scala source offline and reports an invalid Scala workload', {
  timeout:160_000, skip:live.skip || (!process.env.MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY && 'requires the prepared Scala Maven repository'),
},async t=>{
  const {root,address,hits,launch,dependency}=await fixture(t);
  const scala=join(root,'Selected.scala');
  await writeFile(scala,`package nativeexample
import io.gatling.core.Predef._
import io.gatling.http.Predef._
class Selected extends Simulation {
  setUp(scenario("chosen").exec(http("Scala probe").get("${address}/scala-compiled")
    .header("X-Fixture", companion.Header.value())).inject(atOnceUsers(1)))
}
`);
  const settings={'maven-repository':process.env.MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY};
  const scenario={script:'Selected.scala',simulation:'nativeexample.Selected','additional-classpath':[dependency]};
  const result=await launch('scala',scenario,settings);
  assert.equal(result.code,0,result.output);
  const rows=(await readFile(join(result.artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row=>row.sample_kind==='request'&&row.label==='Scala probe'&&row.count===1&&row.succ===1));
  assert.deepEqual(hits,[['/scala-compiled','external jar',undefined]]);
  const directory=join(root,'scala-suite/src/test/scala');
  await mkdir(directory,{recursive:true});
  await rename(scala,join(directory,'Selected.scala'));
  const directoryRun=await launch('scala-directory',{script:'scala-suite','additional-classpath':[dependency]},settings);
  assert.equal(directoryRun.code,0,directoryRun.output);
  assert.equal(hits.length,2);
  await writeFile(join(directory,'Selected.scala'),'package nativeexample\nclass Selected { val broken = missingFixtureSymbol }\n');
  const invalid=await launch('bad-scala',{script:'scala-suite'},settings);
  assert.notEqual(invalid.code,0);
  assert.match(invalid.output,/missingFixtureSymbol|Scala compilation failed/i);
  assert.equal(hits.length,2);
});

const legacy = process.env.MINIPERF_GATLING_395;
test('standalone Gatling 3.9.5 runs older bytecode and rejects ambiguous or mismatched inputs',
  {...live,skip:legacy?live.skip:'requires Gatling 3.9.5'},async t=>{
  const {checkPositive,launch,hits,dependency,extra}=await fixture(t,legacy);
  const settings={version:'3.9.5',path:legacy,javaHome,additionalClasspath:[extra]};
  await checkPositive('named',{script:'multiple.jar',simulation:'catalog.Selected',additionalClasspath:[dependency]},settings);
  await checkPositive('auto',{script:'one.jar','additional-classpath':[dependency]},{...settings,path:join(legacy,'bin/gatling.sh')});
  for(const [id,spec,options,reason] of [
    ['ambiguous',{script:'multiple.jar',additionalClasspath:[dependency]},settings,/ambiguous/i],
    ['missing',{script:'one.jar',simulation:'catalog.Missing'},settings,/catalog.Missing/],
    ['wrong-input',{script:'source'},settings,/compiled simulation JAR/],
    ['wrong-runtime',{script:'one.jar'},{...settings,path:bundle},/Expected the Gatling 3.9.5/],
    ['unknown',{script:'one.jar'},{...settings,version:'3.9.6'},/Supported Gatling versions/],
    ['duplicates',{script:'one.jar'},{...settings,'java-home':javaHome},/javaHome.*java-home|java-home.*javaHome/],
  ]){
    const result=await launch(id,spec,options);
    assert.notEqual(result.code,0,id);
    assert.match(result.cliOutput,reason);
    assert.equal(hits.length,2);
  }
});
