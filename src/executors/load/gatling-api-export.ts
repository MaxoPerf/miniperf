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
  const parts:string[]=[];
  // Bound generated method size and chain nesting on large reviewed plans.
  for(let i=0;i<steps.length;i+=100){
    const lines=steps.slice(i,i+100).map(({id,method,url,status,assertions,extract,query})=>{
      if(!Number.isInteger(status)||status<100||status>599)throw Error('Invalid Gatling HTTP status');
      const checks=ids.length?', '+literal(assertions.map(a=>a.id).join(',')):'';
      const bindings=correlate?', '+literal(JSON.stringify({extract,query})):'';
      return `    flow = flow.exec(request(${literal(id)}, ${literal(method)}, ${literal(url)}, ${status}${checks}${bindings}));`;
    });
    parts.push(`  private static ChainBuilder part${parts.length}(ChainBuilder flow) {
${lines.join('\n')}
    return flow;
  }`);
  }
  const runtime=ids.length?`
    if (!checks.isEmpty())
      return MiniPerfRuntime.evaluate(java.util.List.of(checks.split(",")), "iteration", action);`:'';
  const correlation=correlate?`
    action = MiniPerfCorrelation.bind(action, bindings);`:'';
  const reset=correlate?'MiniPerfCorrelation.reset(s.markAsSucceeded())':'s.markAsSucceeded()';
  const simulation=`// Gatling 3.13.5 Java DSL, JDK 21. From this directory with Gatling dependencies on CP:
// javac --release 11 -encoding UTF-8 -cp "$CP" *.java
// java -Dgatling.data.enableAnalytics=false${correlate?' -Dlogback.configurationFile=logback.xml':''} --add-opens=java.base/java.lang=ALL-UNNAMED -cp ".:$CP" io.gatling.app.Gatling -s MiniPerfSimulation -nr -rf "$PWD/results"
import io.gatling.javaapi.core.ChainBuilder;
import io.gatling.javaapi.core.Simulation;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;

public class MiniPerfSimulation extends Simulation {
  private static ChainBuilder request(String label, String method, String url, int expected${ids.length?', String checks':''}${correlate?', String bindings':''}) {
    var action = http(s -> label).httpRequest(method, s -> url)
        .check(status().is(expected).name("miniperf authored assertion (http-code)"));${correlation}${runtime}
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
    // Standalone Logback defaults to DEBUG and logs fully resolved URLs.
    ...(correlate?{'MiniPerfCorrelation.java':gatlingCorrelationPlugin(),
      'logback.xml':'<configuration><root level="OFF"/></configuration>\n'}:{}),
    ...(ids.length?{'MiniPerfRuntime.java':gatlingRuntimePlugin(ids,timeoutMs)}:{}),
  };
}
