import {multipartUpload,validateNativePayload} from '../../journey/api-native-payload.js';
import type {apiNativePlan,NativeControlItem} from '../../journey/api-native-plan.js';
import {gatlingCorrelationPlugin} from './correlation-plugins.js';
import {gatlingRuntimePlugin} from './gatling-runtime-plugin.js';

// javac resolves Unicode escapes before tokenizing literals. Use octal for
// backslashes and keep normal URLs, methods and request names easy to edit.
function literal(value:string):string {
  const quoted=(part:string)=>'"'+part.replace(/["\\\x00-\x1f]/g,c=>'\\'+c.charCodeAt(0).toString(8).padStart(3,'0'))+'"';
  if(value.length<=16000)return quoted(value);
  return 'String.join("", '+value.match(/[\s\S]{1,8000}/gu)!.map(quoted).join(', ')+')';
}

export function gatlingApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string> {
  const {users,iterations,steps,scenario,control}=plan;
  const checks=steps.flatMap(step=>step.assertions);
  const actions=Object.fromEntries(checks.flatMap(({id,action,save})=>action?[[id,{action,save}]]:[]));
  const follows=checks.filter(check=>check.allow).length;
  const acts=Object.keys(actions).length>0;
  const total=users*iterations*(steps.length+follows);
  if(![users,iterations].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=2147483647)||
     (!steps.length&&!control)||!Number.isSafeInteger(total))throw Error('Invalid Gatling execution budget');
  const ids=checks.map(check=>check.id);
  const correlate=steps.some(step=>step.extract||step.query)||checks.some(check=>check.action==='read');
  const payloads=steps.map(step=>{
    if(step.authorize&&(step.query||step.data||step.body!==undefined||step.when||step.retry||step.upload||step.cleanup))
      throw Error('Gatling request authorization requires a single literal request');
    const {headers,body}=validateNativePayload(step);
    if(!step.upload)return {headers,body};
    const part=multipartUpload(step.upload);
    return {headers:{...headers,'content-type':part.contentType},body:part.body};
  });
  const retries=steps.some(step=>step.retry),cleanups=steps.some(step=>step.cleanup);
  // Branches and retries make the request count depend on responses, so only fixed plans assert it.
  const counted=!control&&!retries&&!cleanups&&!steps.some(step=>step.when);
  const payload=payloads.some(({headers,body})=>headers!==undefined||body!==undefined);
  const grants=steps.some(step=>step.authorize);
  const quiet=grants||!!control||correlate||payload||acts;
  const dataset=plan.datasets!==undefined;
  const {index:shard,count:shards}=plan.shard??{index:0,count:1};
  const applyData=dataset?`
    if (!data.isEmpty()) {
      var pairs = data.split(",");
      for (int i = 0; i < pairs.length; i += 2) {
        var ref = pairs[i + 1].split("\\\\.");
        var set = DATA.get(ref[0]);
        action = action.queryParam(pairs[i], s -> {
          // The global user (or user iteration) owns one row across every worker.
          long user = ${shard}L + (s.getLong("__miniperf_user") - 1) * ${shards}L;
          long row = set.get("perIteration").asBoolean() ? user * ${iterations}L + s.getInt("iteration") : user;
          var rows = set.get("rows");
          return rows.get((int) (row % rows.size())).get(ref[1]).textValue();
        });
      }
    }`:'';
  const dataField=dataset?`
  private static final com.fasterxml.jackson.databind.JsonNode DATA = load();

  private static com.fasterxml.jackson.databind.JsonNode load() {
    try {
      return new com.fasterxml.jackson.databind.ObjectMapper().readTree(new java.io.File("datasets.json"));
    } catch (java.io.IOException e) {
      throw new java.io.UncheckedIOException(e);
    }
  }
`:'';
  const parts:string[]=[];
  const cleanupParts:string[]=[];
  const leaves=new Map<string,string>();
  // Bound generated method size and chain nesting on large reviewed plans.
  const batch=payload||follows?10:100;
  const headerList=(headers:Record<string,string>)=>'new String[]{'+Object.entries(headers).flat().map(literal).join(', ')+'}';
  const clear=plan.isolateCookies?'.exec(flushCookieJar())':'';
  const delay=(ms:number)=>control?`s -> MiniPerfRuntime.delay(s, ${ms}L)`:`java.time.Duration.ofMillis(${ms}L)`;
  const names=(list:{id:string}[])=>literal(list.map(check=>check.id).join(','));
  // Cleanup steps are a validated suffix. They run outside the block that a failure leaves.
  const main=cleanups?steps.findIndex(step=>step.cleanup):steps.length;
  for(let i=0,end=0;i<steps.length;i=end){
    end=Math.min(i+batch,i<main?main:steps.length);
    const lines=steps.slice(i,end).map((step,index)=>{
      const {id,method,url,status,assertions,extract,query,thinkTimeMs}=step;
      const {headers,body}=payloads[i+index];
      const content=payload?`, ${headerList(headers??{})}, ${body===undefined?'null':literal(body)}`:'';
      // Each act or type ends a list. The later steps read its follow-up response.
      const lists:typeof assertions[]=[[]];
      for(const check of assertions){
        lists[lists.length-1].push(check);
        if(check.allow)lists.push([]);
      }
      if(!Number.isInteger(status)||status<100||status>599)throw Error('Invalid Gatling HTTP status');
      const own=ids.length?', '+names(lists[0]):'';
      const bindings=correlate?', '+literal(JSON.stringify({extract,query})):'';
      const data=dataset?', '+literal(Object.entries(steps[i+index].data??{}).flat().join(',')):'';
      const followed=assertions.filter(check=>check.allow).map((follow,n)=>{
        // Project headers never cross origins.
        const crossed:Record<string,string>=follow.body===undefined?{}:{'content-type':follow.headers!['content-type']};
        const cases=follow.allow!.methods.flatMap(verb=>[[verb+' 1',follow.headers??{}],[verb+' 0',crossed]] as const)
          .map(([key,sent])=>`        onCase(${literal(key)}).then(follow(${literal(follow.id)}, ${literal(key.split(' ')[0])}, ${headerList(sent)}, ${follow.body===undefined?'null':literal(follow.body)}, ${names(lists[n+1])}))`);
        return `\n    flow = flow${clear}.exec(doSwitch("#{__miniperf_next}").on(\n${cases.join(',\n')}));`;
      }).join('');
      // The pause follows the last follow-up. A failed request leaves the block before it.
      const pause=thinkTimeMs?`.pause(${delay(thinkTimeMs)})`:'';
      const {when,retry}=step;
      const statuses=retries?`, ${retry?retry.attempts:0}, java.util.List.of(${(retry?.statuses??[]).join(', ')})`:'';
      const target=`${literal(id)}, ${literal(method)}, ${literal(url)}, ${status}`;
      const authorize=step.authorize?`.exec(UNLESS_DRAINING).exec(MiniPerfRuntime.authorize(${target}))`:'';
      const call=`request(${target}${content}${own}${bindings}${data}${statuses})`;
      // A retryable status repeats the same label until the expected status or the last attempt.
      // Cleanup runs outside exitBlockOnFail, so the loop must end by itself after a failed request.
      const again=retry?`s.getInt("__miniperf_attempt") < ${retry.attempts} && java.util.List.of(${retry.statuses.join(', ')}).contains(s.getInt("__miniperf_status"))`:'';
      const sent=retry?`exec(s -> s.set("__miniperf_attempt", 0).set("__miniperf_status", 0))`+
        `.asLongAs(s -> s.getInt("__miniperf_attempt") == 0 || ${again}).on(`+
        // A failed check saves no status, so clear the previous one before each send.
        `exec(s -> s.set("__miniperf_attempt", s.getInt("__miniperf_attempt") + 1).set("__miniperf_status", 0)).exec(${call})`+
        `.doIf(s -> ${again}).then(pause(${delay(retry.delayMs)})))`:'';
      if(when||retry){
        const chain=(retry?sent:`exec(${call})`)+pause;
        const condition=when?`doIf(s -> ${when.negate?'!':''}MiniPerfCorrelation.is(s, ${literal(when.var)}, ${literal(when.equals)})).then(${chain})`:`exec(${chain})`;
        return `    flow = flow${clear}.${condition};`;
      }
      return `    flow = flow${clear}${authorize}.exec(${call})${followed?'':pause};`+
        followed+(followed&&pause?`\n    flow = flow${pause};`:'');
    });
    if(control){
      lines.forEach((line,index)=>leaves.set(steps[i+index].id,line));
      continue;
    }
    (i<main?parts:cleanupParts).push(`  private static ChainBuilder part${parts.length+cleanupParts.length}(ChainBuilder flow) {
${lines.join('\n')}
    return flow;
  }`);
  }
  // Keep each authored list as an independent Gatling chain, including nested branches.
  function render(items:NativeControlItem[]):string {
    const lines=items.map(node=>{
      if(node.kind==='request'){
        const line=leaves.get(node.stepId);
        if(!line)throw Error('Missing Gatling request '+node.stepId);
        return line;
      }
      const arms=node.children;
      const branch=(condition:string)=>`.doIfOrElse(${condition}).then(${render(arms.then)}).orElse(${render(arms.else??[])})`;
      if(node.kind==='ifValue'){
        const expected=node.equals===undefined?'null':literal(node.equals);
        return `    flow = flow${branch(`s -> MiniPerfRuntime.saved(s, ${literal(node.variable)}, ${expected})`)};`;
      }
      const {kind,children,refresh}=node;
      const destination=literal(node.destination??'');
      let body=`.exec(MiniPerfRuntime.observe(${literal(node.labels?.join(',')??'')}))`;
      if(kind==='if')body+=branch('MiniPerfRuntime::selected');
      if(kind==='switch'){
        const cases=node.labels!.map(label=>`onCase(${literal(label)}).then(${render(children['cases.'+label])})`);
        body+=`.doSwitch(MiniPerfRuntime::label).on(${cases.join(',\n            ')})`;
      }
      if(refresh){
        const {method,url,headers}=refresh;
        const loop=kind==='waitFor'?'':`exec(MiniPerfRuntime::body).exec(${render(children.steps??children.do)})`;
        const request=`http(s -> ${literal(node.id)}).httpRequest(${literal(method)}, s -> ${literal(url)})
              .check(status().transform(code -> code >= 100 && code < 400).is(true).name("miniperf authored assertion (http-code)"))`;
        // Gatling must finish the iteration before checking the loop predicate again.
        body=`.asLongAs(s -> MiniPerfRuntime.more(s, ${node.maxAttempts}, ${kind==='while'}), false).on(
            pause(s -> MiniPerfRuntime.interval(s, ${node.intervalMs}L))${kind==='until'?'.exec('+loop+')':''}${clear}
            .exec(MiniPerfRuntime.refresh(${request}, ${headerList(headers??{})}))${kind==='while'?'.doIf(MiniPerfRuntime::selected).then('+loop+')':''})`;
      }
      return `    flow = flow.exec(MiniPerfRuntime.begin(${literal(node.id)}, ${literal(node.path)}, ${node.timeoutMs??0}L, ${destination}, ${literal(kind)}, ${literal(Object.keys(children).join(','))}))
        ${body}
        .exec(MiniPerfRuntime.end(${literal(kind)}, ${destination}, ${literal(Object.keys(children).join(','))}));`;
    });
    let chain='exec(s -> s)';
    for(let i=0;i<lines.length;i+=batch){
      const name='part'+parts.length;
      parts.push(`  private static ChainBuilder ${name}(ChainBuilder flow) {
${lines.slice(i,i+batch).join('\n')}
    return flow;
  }`);
      chain=name+'('+chain+')';
    }
    return chain;
  }
  const mainFlow=control?`    ChainBuilder flow = ${render(control)};`:
    '    ChainBuilder flow = exec(s -> s);\n'+parts.map((_,index)=>`    flow = part${index}(flow);`).join('\n');
  // Avoid Gatling's expression parser. Encode once, independently of JVM defaults.
  const sendPayload=`
    for (int i = 0; i < headers.length; i += 2) {
      String value = headers[i + 1];
      action = action.header(headers[i], s -> value);
    }
    if (body != null) action = action.body(ByteArrayBody(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));`;
  const applyPayload=payload?sendPayload:'';
  const dispatch=control?'MiniPerfRuntime.timed(action)':'action';
  const follower=follows?`

  private static ChainBuilder follow(String label, String method, String[] headers, String body, String checks) {
    var action = http(s -> label).httpRequest(method, s -> s.getString("__miniperf_url")).disableUrlEncoding()
        .check(status().transform(code -> code >= 100 && code < 400).is(true).name("miniperf authored assertion (http-code)"))
        .check(bodyBytes().transform(bytes -> bytes.length <= 32768).is(true).name("miniperf authored assertion (http-code)"));${sendPayload}
    if (!checks.isEmpty())
      return UNLESS_DRAINING.exec(MiniPerfRuntime.evaluate(java.util.List.of(checks.split(",")), "iteration", action));
    return UNLESS_DRAINING.exec(${dispatch});
  }`:'';
  const runtime=ids.length?`
    if (!checks.isEmpty())
      return UNLESS_DRAINING.exec(MiniPerfRuntime.evaluate(java.util.List.of(checks.split(",")), "iteration", action));`:'';
  const correlation=correlate?`
    action = MiniPerfCorrelation.bind(action, bindings${retries?', attempts > 0 ? expected : 0':''});`:'';
  const reset=correlate?'MiniPerfCorrelation.reset(s.markAsSucceeded())':'s.markAsSucceeded()';
  const capture=control?'\n    action = MiniPerfRuntime.capture(action);':'';
  // Gatling can replay a request on a stale pooled connection. One grant permits one send.
  const connection=grants?'.connectionHeader("close")':'';
  const simulation=`// Gatling 3.13.5 Java DSL, JDK 21. From this directory with Gatling dependencies on CP:
// javac --release 11 -encoding UTF-8 -cp "$CP" *.java
// java -Dgatling.data.enableAnalytics=false${quiet?' -Dlogback.configurationFile=logback.xml':''} --add-opens=java.base/java.lang=ALL-UNNAMED -cp ".:$CP" io.gatling.app.Gatling -s MiniPerfSimulation -nr -rf "$PWD/results"
import io.gatling.javaapi.core.ChainBuilder;
import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;

public class MiniPerfSimulation extends Simulation {${dataField}
  // Gatling buffers simulation.log and loses it on SIGTERM. A drain writes this
  // file instead: users send nothing more, and Gatling stops itself and writes
  // everything out.
  private static final java.io.File DRAIN = new java.io.File("miniperf.stop");
  private static final ChainBuilder UNLESS_DRAINING = ${control?'MiniPerfRuntime.guard()':'exitHereIf(s -> DRAIN.exists())'};

  private static ChainBuilder request(String label, String method, String url, int expected${payload?', String[] headers, String body':''}${ids.length?', String checks':''}${correlate?', String bindings':''}${dataset?', String data':''}${retries?', int attempts, java.util.List<Integer> retryable':''}) {
    var action = http(s -> label).httpRequest(method, s -> url)
        .check(${retries?`status().validate("miniperf authored assertion (http-code)", (code, s) -> {
          // An earlier attempt with a retryable status passes. The last one must match.
          if (code == expected || attempts > 0 && retryable.contains(code) && s.getInt("__miniperf_attempt") < attempts) return code;
          throw new IllegalStateException("Unexpected HTTP status");
        }).saveAs("__miniperf_status")`:'status().is(expected).name("miniperf authored assertion (http-code)")'});${applyPayload}${applyData}${correlation}${capture}${runtime}
    return UNLESS_DRAINING.exec(${dispatch});
  }${follower}

${[...parts,...cleanupParts].join('\n\n')}

  {
${mainFlow}${cleanups?`
    ChainBuilder cleanup = exec(s -> s);
${cleanupParts.map((_,index)=>`    cleanup = part${parts.length+index}(cleanup);`).join('\n')}`:''}
    // The stop scenario is a virtual user too, so number the load users here.
    var started = new java.util.concurrent.atomic.AtomicLong();
    var finished = new java.util.concurrent.atomic.AtomicInteger();
    var users = scenario(${literal(scenario)})
        .exec(s -> s.set("__miniperf_user", started.incrementAndGet()))${control?`
        .exec(MiniPerfRuntime.handshake())
        .exec(s -> s.set("__miniperf_control_user", 1L + ${shard}L + (s.getLong("__miniperf_user") - 1) * ${shards}L))`:''}
        .repeat(${iterations}, "iteration")
        // Reset the user before entering the failure scope. Earlier KOs
        // still fail the global assertion even if a later iteration succeeds.
        .on(exec(s -> ${control?'MiniPerfRuntime.reset('+reset+')':reset}).exitBlockOnFail().on(flow)${control?'.exec(MiniPerfRuntime.finish())':''}${cleanups?'.exec(cleanup)':''})
        .exec(s -> {
          finished.incrementAndGet();
          return s;
        });
    var stopper = scenario("__miniperf_stop")
        .asLongAs(s -> finished.get() < ${users} && !DRAIN.exists())
        .on(pause(java.time.Duration.ofMillis(100L)))
        .stopLoadGeneratorIf("MiniPerf drain", s -> DRAIN.exists());
    setUp(users.injectOpen(${plan.rampUpMs?`rampUsers(${users}).during(java.time.Duration.ofMillis(${plan.rampUpMs}L))`:`atOnceUsers(${users})`}),
        stopper.injectOpen(atOnceUsers(1)))
        .protocols(http.disableWarmUp().disableCaching().disableFollowRedirect()${connection})
        .assertions(global().failedRequests().count().is(0L), ${counted?`global().allRequests().count().is(${total}L)`:'global().allRequests().count().gt(0L)'});
  }
}
`;
  return {
    'MiniPerfSimulation.java':simulation,
    ...(correlate?{'MiniPerfCorrelation.java':gatlingCorrelationPlugin()}:{}),
    ...(dataset?{'datasets.json':JSON.stringify(plan.datasets)}:{}),
    // Standalone Logback defaults to DEBUG and logs resolved requests.
    ...(quiet?{'logback.xml':'<configuration><root level="OFF"/></configuration>\n'}:{}),
    ...(ids.length||control||grants?{'MiniPerfRuntime.java':gatlingRuntimePlugin(ids,timeoutMs,actions,!!control,grants)}:{}),
  };
}
