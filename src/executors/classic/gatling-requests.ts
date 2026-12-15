import {mapping} from '../../plan.js';
import {parseHttpRequest} from '../load/http-requests.js';
import {queryCsv} from '../load/query-csv.js';

type Fields = Record<string,unknown>;

function queryValue(value:string) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// The portable validator checks the authored origin and query placeholders before
// URL resolution. Keep the template separate from the data even in the JVM.
export async function gatlingRequests(config:Fields, scenario:Fields, offset:number,
    schedule:{iterations:number}|{durationMs:number;rampMs:number}) {
  const {concurrency,projectDir} = config;
  if (!Array.isArray(scenario.requests) || !scenario.requests.length)
    throw Error('Portable Gatling requires requests');

  const ids = new Set<string>();
  const parse = parseHttpRequest(scenario);
  const requests = scenario.requests.map((item,index) => {
    const input = typeof item === 'string' ? {url:item} : mapping(item,'Gatling request');
    const request = parse({label:'request-' + (index + 1),...input},index);
    const {label} = request;
    if (!label.trim() || /[\p{Cc}]|[$#]\{/u.test(label) || ids.has(label))
      throw Error('Portable Gatling requires unique, nonempty literal request labels');
    ids.add(label);
    return request;
  });
  const csv = await queryCsv(scenario,requests.map(r => r.url),
    typeof projectDir === 'string' ? projectDir : process.cwd(),'Gatling');
  const columns = new Map(csv?.columns.map((name,i) => [name,i]));
  const rows = csv ? csv.rows.map(row => row.map(queryValue)) : [[]];
  const start = offset % rows.length;
  const actions = requests.map(({url,...fields}) => {
    const parts = new URL(url).href.split(/\$\{csv\.([a-zA-Z_]\w*)\}/g).map((part,i) => {
      if (i % 2 === 0) return part;
      const column = columns.get(part);
      if (column === undefined) throw Error('Unknown portable Gatling CSV column');
      return column;
    });
    return {...fields,parts};
  });
  const files:Record<string,string> = {
    'MiniPerfSimulation.java':simulation,
    'rows.txt':JSON.stringify({...schedule,concurrency,start,rows,actions}),
  };
  return {files,ids};
}

// Keep all authored text out of javac and Gatling's expression parser. The
// runtime receives only the row index in session state, never the CSV contents.
const simulation = `import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.gatling.javaapi.core.ChainBuilder;
import io.gatling.javaapi.core.Simulation;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;

public class MiniPerfSimulation extends Simulation {
  private static JsonNode load() {
    try (var stream = MiniPerfSimulation.class.getResourceAsStream("/rows.txt")) {
      return new ObjectMapper().readTree(stream);
    } catch (Exception e) {
      throw new IllegalStateException("Cannot load portable Gatling requests");
    }
  }

  private static String target(JsonNode parts, JsonNode row) {
    var url = new StringBuilder();
    for (var part : parts)
      url.append(part.isInt() ? row.get(part.intValue()).textValue() : part.textValue());
    return url.toString();
  }

  {
    var plan = load();
    var rows = plan.get("rows");
    var next = new AtomicLong(plan.get("start").longValue());
    ChainBuilder flow = exec(s -> s.set("row", (int)(next.getAndIncrement() % rows.size())));
    for (var request : plan.get("actions")) {
      var action = http(s -> request.get("label").textValue())
          .httpRequest(request.get("method").textValue(),
              s -> target(request.get("parts"), rows.get(s.getInt("row"))));
      var headers = request.get("headers").fields();
      while (headers.hasNext()) {
        var header = headers.next();
        action = action.header(header.getKey(), s -> header.getValue().textValue());
      }
      if (request.has("body"))
        action = action.body(ByteArrayBody(request.get("body").textValue().getBytes(StandardCharsets.UTF_8)));
      flow = flow.exec(action);
    }
    // A previous page URL can include CSV data intended only for that origin.
    var protocol = http.disableWarmUp().disableCaching().disableFollowRedirect()
        .disableAutoReferer().disableUrlEncoding();
    int concurrency = plan.get("concurrency").intValue();
    if (plan.has("durationMs")) {
      long ramp = plan.get("rampMs").longValue();
      // A hard maxDuration can stop the stats writer while responses are
      // still arriving. Share a monotonic deadline across staggered users.
      // Check it between actions and let the last request finish.
      long duration = Duration.ofMillis(plan.get("durationMs").longValue()).toNanos();
      var started = new AtomicLong();
      var users = scenario("MiniPerf").exec(s -> {
        started.compareAndSet(0L, System.nanoTime());
        return s;
      }).asLongAs(s -> System.nanoTime() - started.get() < duration, true).on(flow);
      var injection = ramp == 0 ? atOnceUsers(concurrency) : rampUsers(concurrency).during(Duration.ofMillis(ramp));
      setUp(users.injectOpen(injection)).protocols(protocol);
    } else {
      var users = scenario("MiniPerf").repeat(plan.get("iterations").intValue()).on(flow);
      setUp(users.injectOpen(atOnceUsers(concurrency))).protocols(protocol);
    }
  }
}
`;
