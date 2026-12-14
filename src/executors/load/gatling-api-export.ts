import {validateNativePayload} from '../../journey/api-native-payload.js';
import type {apiNativePlan} from '../../journey/api-native-plan.js';
import {gatlingCorrelationPlugin} from './gatling-correlation-plugin.js';
import {gatlingRuntimePlugin} from './gatling-runtime-plugin.js';

// javac resolves Unicode escapes before tokenizing literals. Use octal for
// backslashes and keep normal URLs, methods and request names easy to edit.
function literal(value:string):string {
  const quoted=(part:string)=>'"'+part.replace(/["\\\x00-\x1f]/g,c=>'\\'+c.charCodeAt(0).toString(8).padStart(3,'0'))+'"';
  if(value.length<=16000)return quoted(value);
  return 'String.join("", '+value.match(/[\s\S]{1,8000}/gu)!.map(quoted).join(', ')+')';
}

export function gatlingApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string> {
  const {users,iterations,steps,scenario}=plan;
  const total=users*iterations*steps.length;
  if(![users,iterations].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=2147483647)||
     !steps.length||!Number.isSafeInteger(total))throw Error('Invalid Gatling execution budget');
  const ids=steps.flatMap(step=>step.assertions.map(a=>a.id));
  const correlate=steps.some(step=>step.extract||step.query);
  const payloads=steps.map(validateNativePayload);
  const payload=payloads.some(({headers,body})=>headers!==undefined||body!==undefined);
  const quiet=correlate||payload;
  const parts:string[]=[];
  // Bound generated method size and chain nesting on large reviewed plans.
  const batch=payload?10:100;
  for(let i=0;i<steps.length;i+=batch){
    const lines=steps.slice(i,i+batch).map((step,index)=>{
      const {id,method,url,status,assertions,extract,query}=step;
      const {headers,body}=payloads[i+index];
      const fields=Object.entries(headers??{}).flat().map(literal).join(', ');
      const content=payload?`, new String[]{${fields}}, ${body===undefined?'null':literal(body)}`:'';
      if(!Number.isInteger(status)||status<100||status>599)throw Error('Invalid Gatling HTTP status');
      const checks=ids.length?', '+literal(assertions.map(a=>a.id).join(',')):'';
      const bindings=correlate?', '+literal(JSON.stringify({extract,query})):'';
      return `    flow = flow${plan.isolateCookies?'.exec(flushCookieJar())':''}.exec(request(${literal(id)}, ${literal(method)}, ${literal(url)}, ${status}${content}${checks}${bindings}));`;
    });
    parts.push(`  private static ChainBuilder part${parts.length}(ChainBuilder flow) {
${lines.join('\n')}
    return flow;
  }`);
  }
  // Avoid Gatling's expression parser. Encode once, independently of JVM defaults.
  const applyPayload=payload?`
    for (int i = 0; i < headers.length; i += 2) {
      String value = headers[i + 1];
      action = action.header(headers[i], s -> value);
    }
    if (body != null) action = action.body(ByteArrayBody(body.getBytes(java.nio.charset.StandardCharsets.UTF_8)));`:'';
  const runtime=ids.length?`
    if (!checks.isEmpty())
      return MiniPerfRuntime.evaluate(java.util.List.of(checks.split(",")), "iteration", action);`:'';
  const correlation=correlate?`
    action = MiniPerfCorrelation.bind(action, bindings);`:'';
  const reset=correlate?'MiniPerfCorrelation.reset(s.markAsSucceeded())':'s.markAsSucceeded()';
  const simulation=`// Gatling 3.13.5 Java DSL, JDK 21. From this directory with Gatling dependencies on CP:
// javac --release 11 -encoding UTF-8 -cp "$CP" *.java
// java -Dgatling.data.enableAnalytics=false${quiet?' -Dlogback.configurationFile=logback.xml':''} --add-opens=java.base/java.lang=ALL-UNNAMED -cp ".:$CP" io.gatling.app.Gatling -s MiniPerfSimulation -nr -rf "$PWD/results"
import io.gatling.javaapi.core.ChainBuilder;
import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;

public class MiniPerfSimulation extends Simulation {
  private static ChainBuilder request(String label, String method, String url, int expected${payload?', String[] headers, String body':''}${ids.length?', String checks':''}${correlate?', String bindings':''}) {
    var action = http(s -> label).httpRequest(method, s -> url)
        .check(status().is(expected).name("miniperf authored assertion (http-code)"));${applyPayload}${correlation}${runtime}
    return exec(action);
  }

${parts.join('\n\n')}

  {
    ChainBuilder flow = exec(s -> s);
${parts.map((_,index)=>`    flow = part${index}(flow);`).join('\n')}
    var users = scenario(${literal(scenario)}).repeat(${iterations}, "iteration")
        // Reset the user before entering the failure scope. Earlier KOs
        // still fail the global assertion even if a later iteration succeeds.
        .on(exec(s -> ${reset}).exitBlockOnFail().on(flow));
    setUp(users.injectOpen(atOnceUsers(${users})))
        .protocols(http.disableWarmUp().disableCaching().disableFollowRedirect())
        .assertions(global().failedRequests().count().is(0L), global().allRequests().count().is(${total}L));
  }
}
`;
  return {
    'MiniPerfSimulation.java':simulation,
    ...(correlate?{'MiniPerfCorrelation.java':gatlingCorrelationPlugin()}:{}),
    // Standalone Logback defaults to DEBUG and logs resolved requests.
    ...(quiet?{'logback.xml':'<configuration><root level="OFF"/></configuration>\n'}:{}),
    ...(ids.length?{'MiniPerfRuntime.java':gatlingRuntimePlugin(ids,timeoutMs)}:{}),
  };
}
