import type {apiNativePlan} from '../../journey/api-native-plan.js';
import {validateNativePayload} from '../../journey/api-native-payload.js';
import {locustCorrelationPlugin} from './locust-correlation-plugin.js';
import {locustRuntimePlugin} from './locust-runtime-plugin.js';

// Keep authorization and instructions on the host. A deterministic plan imports
// no bridge code and requires no runtime configuration.
const bridge = `from miniperf_runtime import evaluate

port = os.environ.get("MINIPERF_RUNTIME_PORT", "")
if (not re.fullmatch(r"[1-9][0-9]{0,4}", port) or int(port) > 65535
        or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", os.environ.get("MINIPERF_RUNTIME_TOKEN", ""))):
    raise SystemExit("Missing or invalid MiniPerf runtime bridge settings")
`;

export function locustApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string> {
  const {users,iterations,scenario}=plan;
  if (!Number.isSafeInteger(users) || users<1 || !Number.isSafeInteger(iterations) || iterations<1 ||
      !Number.isSafeInteger(users*iterations) || !plan.steps.length)
    throw Error('Invalid Locust execution budget');
  const steps=plan.steps.map(step=>{
    const {headers,body}=validateNativePayload(step);
    const {id,url,method,status,assertions,extract,query}=step;
    return {id,url,method,status,extract,query,headers,body,checks:assertions.map(check=>check.id)};
  });
  // Keep the serialized bytes independent of Requests' form and JSON encoders.
  // Never update client defaults; an override belongs to exactly one request.
  const payload=steps.some(step=>step.headers!==undefined||step.body!==undefined) ? `
                                     headers=step.get("headers"),
                                     data=step["body"].encode("utf-8") if "body" in step else None,` : '';
  const correlated=steps.some(step=>step.extract||step.query);
  const extract=correlated ? `
                if "extract" in step:
                    extract(response, step["extract"], variables)` : '';
  const ids=steps.flatMap(step=>step.checks);
  const evaluate=ids.length ? `
                for check in step["checks"]:
                    evaluate(check, response, self.vu, iteration, plan["scenario"])` : '';
  const script=`# Run with: locust -f locustfile.py --headless --only-summary
import itertools
import json
import os
import re
from pathlib import Path

from locust import HttpUser, LoadTestShape, constant, events, task
from locust.exception import StopUser
from locust.runners import LocalRunner

${correlated ? 'from miniperf_correlation import extract, query\n' : ''}${ids.length ? bridge : ''}
plan = json.loads(Path(__file__).with_name("requests.json").read_text(encoding="utf-8"))
users = plan["users"]
iterations = plan["iterations"]
identities = itertools.count(1)
completed = 0


# The host supplies a private basename only when collecting individual samples.
# Write a fixed record per request so no URL, header or error text leaves Locust.
sample_file = os.environ.get("MINIPERF_LOCUST_SAMPLES")
if sample_file:
    import struct
    if not re.fullmatch(r"locust-[a-f0-9-]{36}[.]samples", sample_file):
        raise SystemExit("Invalid Locust sample file")
    indexes = {step["id"]: i for i, step in enumerate(plan["steps"])}
    remaining = users * iterations * len(indexes)
    samples = os.fdopen(os.open(sample_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb")

    @events.request.add_listener
    def observe(name, start_time, response_time, response, exception, **kwargs):
        global remaining
        if remaining <= 0:
            raise ValueError("Locust sample budget exceeded")
        remaining -= 1
        # The event may follow an AI assertion. Measure the application request only.
        end_ms = int(start_time * 1000 + response_time)
        code = getattr(response, "status_code", None) or 0
        samples.write(struct.pack(">QdHHB", end_ms, response_time, indexes[name], code, exception is None))

    @events.quitting.add_listener
    def finish_samples(**kwargs):
        samples.close()


@events.init.add_listener
def validate(environment, runner, **kwargs):
    if not isinstance(runner, LocalRunner) or not environment.parsed_options.headless:
        raise SystemExit("This fixed budget requires local headless Locust")
    options = environment.parsed_options
    if options.num_users not in (None, users) or options.run_time or options.spawn_rate or options.reset_stats:
        raise SystemExit("Use the exported Locust budget without overrides or stats resets")


@events.quitting.add_listener
def verify_budget(environment, **kwargs):
    if completed != users * iterations:
        environment.process_exit_code = 1


class FixedBudget(LoadTestShape):
    def tick(self):
        if completed == users * iterations:
            return None
        return users, users


class Journey(HttpUser):
    host = ""  # Every step carries its own absolute URL.
    wait_time = constant(0)

    def on_start(self):
        self.vu = next(identities)
        self.iteration = 0

    @task
    def journey(self):
        global completed
        if self.iteration >= iterations:
            raise StopUser()
        iteration = self.iteration
        self.iteration += 1
        try:
            self.run_steps(iteration)
        finally:
            # A failed check ends this iteration without reissuing its requests.
            completed += 1

    def run_steps(self, iteration):${correlated ? '\n        variables = {}' : ''}
        for step in plan["steps"]:${plan.isolateCookies?'\n            self.client.cookies.clear()':''}
            with self.client.request(step["method"], step["url"], name=step["id"],${correlated ? `
                                     params=query(step.get("query", {}), variables),` : ''}${payload}
                                     allow_redirects=False, catch_response=True, timeout=30) as response:
                if response.error:
                    response.failure(RuntimeError("HTTP request failed"))
                    return
                if response.status_code != step["status"]:
                    response.failure("Unexpected HTTP status %d, expected %d" % (response.status_code, step["status"]))
                    return${extract}${evaluate}
                response.success()
`;
  return {
    'locustfile.py':script,
    'requests.json':JSON.stringify({scenario,users,iterations,steps},null,2)+'\n',
    ...(correlated ? {'miniperf_correlation.py':locustCorrelationPlugin()} : {}),
    ...(ids.length ? {'miniperf_runtime.py':locustRuntimePlugin(ids,timeoutMs)} : {}),
  };
}
