import {apiNativeBounds,apiNativeLabels,publicNativeControl,type apiNativePlan} from '../../journey/api-native-plan.js';
import {validateNativePayload} from '../../journey/api-native-payload.js';
import {locustCorrelationPlugin} from './locust-correlation-plugin.js';
import {locustRuntimePlugin} from './locust-runtime-plugin.js';

// Keep authorization and instructions on the host. A deterministic plan imports
// no bridge code and requires no runtime configuration.
const bridge = (grants:boolean)=>`from miniperf_runtime import evaluate${grants?', authorize':''}

port = os.environ.get("MINIPERF_RUNTIME_PORT", "")
if (${grants?'os.environ.get("MINIPERF_RUNTIME_PROTOCOL") != "2" or ':''}not re.fullmatch(r"[1-9][0-9]{0,4}", port) or int(port) > 65535
        or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", os.environ.get("MINIPERF_RUNTIME_TOKEN", ""))):
    raise SystemExit("Missing or invalid MiniPerf runtime bridge settings")
`;

export function locustApiExport(plan:ReturnType<typeof apiNativePlan>,timeoutMs:number):Record<string,string> {
  const {users,iterations,scenario,control}=plan;
  const labels=apiNativeLabels(plan);
  if (!Number.isSafeInteger(users) || users<1 || !Number.isSafeInteger(iterations) || iterations<1 ||
      !Number.isSafeInteger(users*iterations) || !labels.length)
    throw Error('Invalid Locust execution budget');
  // Plans without act, type or read keep the plain list of assertion IDs.
  const acts=plan.steps.some(step=>step.assertions.some(check=>check.action));
  const steps=plan.steps.map(step=>{
    const {headers,body}=validateNativePayload(step);
    const {id,url,method,status,assertions,extract,query,data}=step;
    return {id,url,method,status,extract,query,data,headers,body,...(step.ttl&&{ttl:step.ttl}),thinkTime:step.thinkTimeMs,
      ...(step.authorize&&{authorize:true}),...(step.when&&{when:step.when}),...(step.retry&&{retry:step.retry}),...(step.cleanup&&{cleanup:true}),...(step.upload&&{upload:step.upload}),...(acts&&{origin:new URL(url).origin}),
      checks:assertions.map(({id,action,save,headers,body})=>acts?{id,action,save,headers,body}:id)};
  });
  const uploads=steps.some(step=>step.upload),retries=steps.some(step=>step.retry);
  const advanced=uploads||retries||steps.some(step=>step.when||step.cleanup);
  // Keep the serialized bytes independent of Requests' form and JSON encoders.
  // Never update client defaults; an override belongs to exactly one request.
  const payload=(steps.some(step=>step.headers!==undefined||step.body!==undefined) ? `
                                     headers=step.get("headers"),
                                     data=step["body"].encode("utf-8") if "body" in step else None,` : '')+(uploads ? `
                                     files={step["upload"]["field"]: (step["upload"]["filename"], base64.b64decode(step["upload"]["base64"]) if "base64" in step["upload"] else step["upload"]["content"].encode("utf-8"), step["upload"]["contentType"])} if "upload" in step else None,` : '');
  const correlated=steps.some(step=>step.extract||step.query);
  const extract=correlated ? `
                if "extract" in step:
                    try:
                        extract(response, step["extract"], variables, step.get("ttl"))
                    except RescheduleTask:
                        return False` : '';
  const ids=plan.steps.flatMap(step=>step.assertions.map(check=>check.id));
  const grants=plan.steps.filter(step=>step.authorize).map(step=>step.id);
  if(grants.length&&(advanced||
      plan.steps.some(step=>step.authorize&&(step.query||step.data||step.body!==undefined))))
    throw Error('Request authorization requires a single literal request');
  const think=steps.some(step=>step.thinkTime);
  const {index,count}=plan.shard??{index:0,count:1};
  // Requests encodes params itself. Correlated and dataset keys never overlap.
  const data=plan.datasets!==undefined;
  const params=data ? `
                                     params={**self.data(step, iteration), ${correlated?'**query(step.get("query", {}), variables)':''}},`
    : correlated ? `
                                     params=query(step.get("query", {}), variables),` : '';
  const dataMethod=data ? `
    def data(self, step, iteration):
        # The global user (or user iteration) owns one row across every worker.
        user = ${index} + (self.vu - 1) * ${count}
        values = {}
        for key, ref in (step.get("data") or {}).items():
            name, column = ref.split(".")
            dataset = plan["datasets"][name]
            row = user * iterations + iteration if dataset["perIteration"] else user
            values[key] = dataset["rows"][row % len(dataset["rows"])][column]
        return values
` : '';
  const evaluate=acts ? `
                pending = list(step["checks"])
                choice = self.decide(response, step["origin"], pending, iteration, variables)` : ids.length ? `
                for check in step["checks"]:
                    evaluate(check, response, self.vu, iteration, plan["scenario"])` : '';
  const followUps=acts ? `
    def decide(self, response, origin, pending, iteration, variables):
        # Runtime steps run in order. act and type hand back the next request.
        while pending:
            check = pending.pop(0)
            action = check.get("action")
            answer = evaluate(check["id"], response, self.vu, iteration, plan["scenario"], action)
            if action == "read":
                variables[check["save"]] = answer
            elif action:
                return check, answer
        return None

    def follow(self, origin, choice, pending, iteration, variables):
        while choice:
            check, answer = choice
            previous, origin = origin, re.match(r"https?://[^/?#]+", answer["url"]).group(0)
            body = check.get("body")
            headers = check.get("headers", {})
            if origin != previous:
                # Project headers never cross origins.
                headers = {} if body is None else {"content-type": headers["content-type"]}${plan.isolateCookies?'\n            self.client.cookies.clear()':''}
            with self.client.request(answer["method"], answer["url"], name=check["id"], headers=headers,
                                     data=None if body is None else body.encode("utf-8"),
                                     allow_redirects=False, catch_response=True, timeout=30) as response:
                if not 100 <= response.status_code < 400 or len(response.content or b"") > 32768:
                    response.failure("Unexpected HTTP response")
                    raise RescheduleTask()
                choice = self.decide(response, origin, pending, iteration, variables)
                response.success()
` : '';
  const follow=acts ? `
            self.follow(step["origin"], choice, pending, iteration, variables)` : '';
  const script=`# Run with: locust -f locustfile.py --headless --only-summary
${uploads?'import base64\n':''}import itertools
import json
import os
import re
${plan.rampUpMs||think||retries?'import time\n':''}from pathlib import Path

from locust import HttpUser, LoadTestShape, constant, events, task
from locust.exception import ${acts||correlated?'RescheduleTask, ':''}StopUser
from locust.runners import LocalRunner

${correlated ? 'from miniperf_correlation import extract, is_value, query\n' : ''}${control?'from miniperf_runtime import run_controls'+(ids.length?', evaluate':'')+(grants.length?', authorize':'')+'\n':ids.length||grants.length ? bridge(!!grants.length) : ''}
plan = json.loads(Path(__file__).with_name("requests.json").read_text(encoding="utf-8"))
users = plan["users"]
iterations = plan["iterations"]${control?'\nby_id = {step["id"]: step for step in plan["steps"]}':''}
identities = itertools.count(1)
completed = 0


# The host supplies a private basename only when collecting individual samples.
# Write a fixed record per request so no URL, header or error text leaves Locust.
sample_file = os.environ.get("MINIPERF_LOCUST_SAMPLES")
if sample_file:
    import struct
    if not re.fullmatch(r"locust-[a-f0-9-]{36}[.]samples", sample_file):
        raise SystemExit("Invalid Locust sample file")
    indexes = {label: i for i, label in enumerate(${acts||control?'plan["labels"]':'step["id"] for step in plan["steps"]'})}
    remaining = users * iterations * ${control?apiNativeBounds(plan).requests:'len(indexes)'}
    samples = os.fdopen(os.open(sample_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb", 0)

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
        self.iteration = 0${plan.rampUpMs?`
        time.sleep(${plan.rampUpMs/1000} * (self.vu - 1) / users)`:''}

${dataMethod}${followUps}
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

${control||advanced?`${control?`    def run_steps(self, iteration):
        variables = {}

        def send(node, variables):
            if "refresh" not in node:
                response = self.run_step(by_id[node["stepId"]], iteration, variables)
                if response is False:
                    raise RuntimeError("MiniPerf request failed")
                return response
            refresh = node["refresh"]${plan.isolateCookies?'\n            self.client.cookies.clear()':''}
            with self.client.request(refresh["method"], refresh["url"], name=node["id"],
                                     headers=refresh.get("headers"), allow_redirects=False,
                                     catch_response=True, timeout=30) as response:
                if response.error or not 100 <= response.status_code < 400:
                    response.failure("Unexpected HTTP refresh response")
                    raise RuntimeError("MiniPerf refresh failed")
                response.success()
                return response

        user = ${index+1} + (self.vu - 1) * ${count}
        run_controls(plan["control"], user, iteration + 1, send, variables)`:`    def run_steps(self, iteration):
        variables = {}
        failed = False
        for step in plan["steps"]:
            # A failure skips the other steps. Cleanup steps still run.
            if failed and not step.get("cleanup"):
                continue${correlated?`
            # A cleanup request never leaves with a binding its producer did not capture this iteration.
            if step.get("cleanup") and any(name not in variables for name in step.get("query", {}).values()):
                continue`:''}
            when = step.get("when")
            if when and is_value(variables, when["var"], when["equals"]) == when.get("negate", False):
                continue
            if not self.run_step(step, iteration, variables):
                failed = True`}

    def run_step(self, step, iteration, variables):${grants.length?`
        if step.get("authorize"):
            authorize(step, self.vu, iteration, plan["scenario"])`:''}${plan.isolateCookies?'\n        self.client.cookies.clear()':''}
        retry = step.get("retry")
        attempt = 0
        while True:
            attempt += 1
            with self.client.request(step["method"], step["url"], name=step["id"],${params}${payload}
                                     allow_redirects=False, catch_response=True, timeout=30) as response:
                if retry and attempt < retry["attempts"] and response.status_code in retry["statuses"]:
                    # A retried status is an ordinary sample. Only the final response judges the step.
                    response.success()
                    time.sleep(retry["delayMs"] / 1000)
                    continue
                if response.error:
                    response.failure(RuntimeError("HTTP request failed"))
                    return False
                if response.status_code != step["status"]:
                    response.failure("Unexpected HTTP status %d, expected %d" % (response.status_code, step["status"]))
                    return False${extract}${control?evaluate:''}
                response.success()${control?follow:''}
            break${think?`
        if "thinkTime" in step:
            time.sleep(step["thinkTime"] / 1000)`:''}
        return ${control?'response':'True'}
`:`    def run_steps(self, iteration):${correlated||acts ? '\n        variables = {}' : ''}
        for step in plan["steps"]:${grants.length?`
            if step.get("authorize"):
                authorize(step, self.vu, iteration, plan["scenario"])`:''}${plan.isolateCookies?'\n            self.client.cookies.clear()':''}
            with self.client.request(step["method"], step["url"], name=step["id"],${params}${payload}
                                     allow_redirects=False, catch_response=True, timeout=30) as response:
                if response.error:
                    response.failure(RuntimeError("HTTP request failed"))
                    return
                if response.status_code != step["status"]:
                    response.failure("Unexpected HTTP status %d, expected %d" % (response.status_code, step["status"]))
                    return${extract}${evaluate}
                response.success()${follow}${think?`
            if "thinkTime" in step:
                time.sleep(step["thinkTime"] / 1000)`:''}
`}
`;
  return {
    'locustfile.py':script,
    'requests.json':JSON.stringify({scenario,users,iterations,...((acts||control)&&{labels}),...(data&&{datasets:plan.datasets}),steps,
      ...(control&&{control:publicNativeControl(control)})},null,2)+'\n',
    ...(correlated ? {'miniperf_correlation.py':locustCorrelationPlugin()} : {}),
    ...(ids.length||grants.length||control ? {'miniperf_runtime.py':locustRuntimePlugin(ids,timeoutMs,!!control,grants)} : {}),
  };
}
