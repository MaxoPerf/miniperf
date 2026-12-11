import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createWorkerFileControl, StaleWorkerObservation} from './worker-file-control.js';

// Loaded only in the native Locustfile for an explicitly controlled execution.
// Keep the original HttpUser and task scheduler. The boundary wrapper defers
// retirement even when authored code calls self.wait() inside an active task.
const callbacks = `
import argparse
import functools
import inspect
import json
import os
import time
import gevent
from locust import events, HttpUser, User
from locust.exception import StopUser
from locust.runners import LocalRunner
from locust.dispatch import UsersDispatcher

@events.init_command_line_parser.add_listener
def _guard_cli(parser, **kw):
    class LocalOnly(argparse.Action):
        def __call__(self, parser, options, values, option_string=None):
            if options.master or options.worker or options.processes or getattr(options, "headful", False):
                parser.error("Locust live control requires one headless local process")
    parser.add_argument("--miniperf-local-users", action=LocalOnly, nargs=0, help=argparse.SUPPRESS)

@events.init.add_listener
def _install_controls(environment, runner, **kw):
    target_file = os.environ["MINIPERF_LOCUST_TARGET"]
    ack = os.environ["MINIPERF_LOCUST_OBSERVATION"]
    def publish(state):
        with open(ack + ".tmp", "w") as stream:
            json.dump(state, stream)
        os.replace(ack + ".tmp", ack)
    def reject(reason):
        publish({"error": reason})
        raise SystemExit(reason)
    if (type(runner) is not LocalRunner or environment.shape_class or len(environment.user_classes) != 1
            or environment.dispatcher_class is not UsersDispatcher):
        reject("Locust live control requires one local HttpUser class, the default dispatcher, and no LoadTestShape")
    cls = environment.user_classes[0]
    if (not issubclass(cls, HttpUser) or cls.run is not User.run or cls.start is not User.start
            or cls.stop is not User.stop or cls.fixed_count or not cls.tasks or not all(inspect.isfunction(task) for task in cls.tasks)):
        reject("Locust live control requires ordinary HttpUser method tasks, native user lifecycle, and no fixed_count")
    target = int(os.environ["MINIPERF_LOCUST_INITIAL"])
    maximum = int(os.environ["MINIPERF_LOCUST_MAX"])
    users, draining, busy = {}, set(), set()
    revision = interrupted = sequence = 0

    def forget(user):
        users.pop(user, None)
        draining.discard(user)
        busy.discard(user)

    def boundary(fn, entering=False):
        @functools.wraps(fn)
        def run(user, *args, **kwargs):
            nonlocal sequence, interrupted
            if entering:
                sequence += 1
                users[user] = sequence
                user.greenlet.link(lambda _: forget(user))
            if user in draining:
                raise StopUser()
            busy.add(user)
            try:
                result = fn(user, *args, **kwargs)
            except BaseException:
                if user in draining:
                    interrupted += 1
                raise
            finally:
                busy.discard(user)
            if user in draining:
                raise StopUser()
            return result
        return run

    cls.on_start = boundary(cls.on_start, True)
    cls.tasks = [boundary(task) for task in cls.tasks]
    on_stop = cls.on_stop
    @functools.wraps(on_stop)
    def finish(user):
        draining.add(user)
        busy.add(user)
        try:
            return on_stop(user)
        finally:
            busy.discard(user)
    cls.on_stop = finish
    def watch():
        nonlocal target, revision
        changing = False
        while True:
            try:
                with open(target_file) as stream:
                    command = json.load(stream)
                if command["revision"] > revision and 0 <= command["target"] <= maximum:
                    target, revision = command["target"], command["revision"]
                    runner.target_user_count = target
                    runner.target_user_classes_count = {cls.__name__: target}
                    changing = True
                available = [u for u in users if u not in draining]
                if changing and len(users) == runner.user_count:
                    for user in reversed(available[target:]):
                        draining.add(user)
                        if user not in busy:
                            gevent.spawn(user.stop, False)
                    wanted = max(0, target - len(available))
                    count = min(wanted, maximum - runner.user_count)
                    if count > 0:
                        runner.spawn_users({cls.__name__: count})
                    changing = count < wanted
                publish({"target":target, "revision":revision, "active":len(users), "nativeActive":runner.user_count,
                         "draining":len(draining), "interrupted":interrupted, "workerIds":sorted(users.values()),
                         "drainingIds":sorted(users[u] for u in draining), "busyIds":sorted(users[u] for u in busy),
                         "updatedAt":int(time.time()*1000)})
            except Exception as exc:
                publish({"error": "Native Locust control failed: " + type(exc).__name__})
                return
            gevent.sleep(0.05)

    # The CLI owns its initial spawn and run duration. Install a single watcher
    # only when that initial native spawn has finished.
    started = False
    @environment.events.spawning_complete.add_listener
    def ready(**kw):
        nonlocal started
        if not started:
            started = True
            runner.greenlet.spawn(watch)
`;

export async function prepareLocustControl(dir:string,initial:number,max:number) {
  const target=join(dir,'control-target.json'),ack=join(dir,'control-ack.json');
  await writeFile(target,JSON.stringify({target:initial,revision:0}),{mode:0o600});
  await writeFile(join(dir,'locust-control.py'),callbacks,{mode:0o600});
  const preamble = "import os as _mp_os, runpy as _mp_runpy\n_mp_runpy.run_path(_mp_os.path.join(_mp_os.path.dirname(__file__), 'locust-control.py'))\n";
  return {preamble,env:{MINIPERF_LOCUST_TARGET:target,MINIPERF_LOCUST_OBSERVATION:ack,
    MINIPERF_LOCUST_INITIAL:String(initial),MINIPERF_LOCUST_MAX:String(max)},
    async registration(isDone:()=>boolean,signal:AbortSignal) {
      const observe=async()=>{
        if (isDone()) throw Error('Locust control child has exited');
        const state=JSON.parse(await readFile(ack,'utf8'));
        if (typeof state.error==='string') throw Error(state.error);
        if (!Number.isSafeInteger(state.nativeActive) || state.nativeActive<0 || !Array.isArray(state.workerIds) ||
            state.workerIds.length!==state.active || new Set(state.workerIds).size!==state.active ||
            !Array.isArray(state.drainingIds) || state.drainingIds.length!==state.draining ||
            new Set(state.drainingIds).size!==state.draining || !state.workerIds.every((id:unknown)=>typeof id==='number' && Number.isSafeInteger(id) && id>0) ||
            !state.drainingIds.every((id:unknown)=>state.workerIds.includes(id)) ||
            !Number.isSafeInteger(state.updatedAt) || state.updatedAt>Date.now()+1000) throw Error('Invalid Locust native observation');
        if (Date.now()-state.updatedAt>2000) throw new StaleWorkerObservation('Locust native observation is stale');
        return state;
      };
      const deadline=Date.now()+15000;
      while (!isDone() && Date.now()<deadline) {
        signal.throwIfAborted();
        try {
          const state=await observe();
          if (state.revision===0 && state.target===initial && state.active===initial && state.nativeActive===initial)
            return createWorkerFileControl({name:'Locust',targetFile:target,max,observe,pollMs:25});
        } catch(error) {
          if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;
        }
        await delay(25,undefined,{signal});
      }
      const reason=await readFile(ack,'utf8').then(json=>JSON.parse(json).error,()=>undefined);
      throw Error(reason??'Could not establish single-process Locust native control; see its stderr.log');
    }};
}
