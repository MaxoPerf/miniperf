import {queryCsv} from './query-csv.js';
import {requestLeaves} from './transaction-requests.js';
import {readFile,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {durationMs,isObject,mapping} from '../../plan.js';

type Fields=Record<string,unknown>;
function only(row:Fields,allowed:string[],where:string) {
  const unknown=Object.keys(row).filter(k=>!allowed.includes(k));
  if(unknown.length) throw Error('Unsupported Locust '+where+' fields: '+unknown.join(', '));
}
function flag(value:unknown,fallback:boolean,name:string) {
  if(value===undefined)return fallback;
  if(typeof value!=='boolean')throw Error('Expected boolean Locust '+name);
  return value;
}
function headers(value:unknown){
  const result:Record<string,string>=Object.create(null);
  for(const [name,v] of Object.entries(mapping(value,'Locust headers'))){
    if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)||typeof v!=='string'||/[\r\n\0]/.test(v))throw Error('Invalid Locust header');
    result[name.toLowerCase()]=v;
  }
  return result;
}
function assertions(value:unknown){
  if(value===undefined)return [];
  if(!Array.isArray(value))throw Error('Expected Locust assert list');
  return value.map(item=>{
    const row:Fields=isObject(item)?item:{contains:item};
    only(row,['subject','contains','not','regexp'],'assertion');
    const subject=row.subject??'body';
    if(subject!=='body'&&subject!=='http-code'&&subject!=='headers')throw Error('Unsupported Locust assertion subject');
    const patterns=Array.isArray(row.contains)?row.contains:[row.contains];
    if(!patterns.length||patterns.some(p=>typeof p!=='string'&&typeof p!=='number'))throw Error('Expected Locust assertion values');
    return {subject,patterns:patterns.map(String),exclude:flag(row.not,false,'not'),regexp:flag(row.regexp,true,'regexp')};
  });
}
function rejectCsv(options:Fields) {
  if(JSON.stringify(options).includes('${csv.'))
    throw Error('Locust CSV references are supported only in request URL query values');
}
function address(value:unknown){
  if(typeof value!=='string'||!/^https?:\/\//i.test(value)||/[\s\0]/.test(value))throw Error('Invalid Locust HTTP address');
  const url=new URL(value);
  if(url.username||url.password||url.hash)throw Error('Invalid Locust HTTP address');
  return value;
}


export async function locustPlan(config:Fields,scenario:Fields,project:string){
  const count=(input:unknown,name:string)=>{
    const value=typeof input==='string'&&/^\d+$/.test(input)?Number(input):input;
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)throw Error('Invalid Locust '+name);
    return value;
  };
  if(config.throughput!==undefined)throw Error('Locust throughput control is unsupported');
  const concurrency=isObject(config.concurrency)?config.concurrency.local:config.concurrency;
  const master=flag(config.master,false,'master');
  if(!master&&config.workers!==undefined)throw Error('Locust workers require master mode');
  if(master&&config['live-control']!==undefined)throw Error('Locust master cannot use local live control');
  const workers=master?count(config.workers,'workers'):1;
  // Imported master plans divide the user target before invoking Locust.
  const users=Math.ceil(count(concurrency??1,'concurrency')/workers);
  const ramp=durationMs(config['ramp-up'])/1000;
  const hold=durationMs(config['hold-for'])/1000;
  const seconds=Math.floor(ramp+hold)||10;
  if(!Number.isSafeInteger(seconds)||((ramp+hold)>0&&ramp+hold<1))throw Error('Locust duration requires at least one whole second');
  const iterations=config.iterations===undefined||config.iterations===0?(master||ramp+hold?0:1):count(config.iterations,'iterations');
  const limit=iterations*users;
  if(!Number.isSafeInteger(limit))throw Error('Locust request count exceeds the safe integer range');
  const rate=ramp?users/ramp:users;
  if(!Number.isFinite(rate)||rate<=0)throw Error('Invalid Locust spawn rate');
  const hasData=scenario['data-sources']!==undefined;
  if(hasData&&master)throw Error('Locust CSV data-sources cannot use master mode');
  if(!hasData&&scenario['data-offset']!==undefined)throw Error('Locust data-offset requires CSV data-sources');
  rejectCsv({...scenario,requests:undefined});
  const host=scenario['default-address']===undefined?undefined:address(scenario['default-address']);
  const args=['--headless','--only-summary','--users',String(users),'--spawn-rate',String(rate),
    '--run-time',seconds+'s','--exit-code-on-error','1',...(host?['--host',host]:[])];
  if(master)args.push('--master','--expect-workers',String(workers),'--stop-timeout','10');
  if(scenario.script!==undefined){
    only(scenario,['script','default-address'],'native scenario');
    return {args,limit};
  }
  only(scenario,['requests','headers','keepalive','think-time','timeout','default-address','follow-redirects','data-sources','data-offset'],'scenario');
  if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw Error('Locust requires a script or requests');
  const defaults=headers(scenario.headers);
  if(!flag(scenario.keepalive,true,'keepalive'))defaults.connection='close';
  const requests=[];
  for(const value of requestLeaves(scenario.requests,'Locust',hasData)){
    const req=typeof value==='string'?{url:value}:mapping(value,'Locust request');
    only(req,['url','label','method','headers','body','body-file','timeout','think-time','assert','follow-redirects'],'request');
    rejectCsv({...req,url:undefined});
    const url=req.url;
    if(typeof url!=='string'||!url||/[\r\n\0]/.test(url))throw Error('Invalid Locust request URL');
    if(!url.startsWith('/'))address(url);
    else if(!host||url.startsWith('//'))throw Error('Locust relative URLs require default-address and a single leading slash');
    const method=typeof req.method==='string'?req.method.toUpperCase():req.method===undefined?'GET':'';
    if(!['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method))throw Error('Unsupported Locust method');
    if(req.label!==undefined&&(typeof req.label!=='string'||!req.label))throw Error('Invalid Locust label');
    if(req.body!==undefined&&typeof req.body!=='string'&&!isObject(req.body))throw Error('Invalid Locust body');
    let body=req.body;
    if(body===undefined&&req['body-file']!==undefined){
      if(typeof req['body-file']!=='string'||!req['body-file'])throw Error('Expected Locust body-file path');
      const path=resolve(project,req['body-file']);
      if(!(await stat(path)).isFile())throw Error('Locust body-file must be a regular file');
      body=new TextDecoder('utf-8',{fatal:true}).decode(await readFile(path));
      rejectCsv({body});
    }
    const timeout=durationMs(req.timeout??scenario.timeout??'30s')/1000;
    if(!timeout)throw Error('Expected positive Locust timeout');
    requests.push({args:{url,method,name:req.label??(hasData?url:undefined),timeout,data:body,headers:{...defaults,...headers(req.headers)},
      allow_redirects:flag(req['follow-redirects']??scenario['follow-redirects'],true,'follow-redirects')},
      delay:durationMs(req['think-time']??scenario['think-time'])/1000,checks:assertions(req.assert)});
  }
  const csv=await queryCsv(scenario,requests.map(step=>step.args.url),project);
  return {args,limit,requests,csv};
}

// The project is data. Keep Python source independent of all author input.
export const locustTask=`import itertools, json, os, re, sys
from urllib.parse import quote
from pathlib import Path
from gevent import sleep
from locust import HttpUser, task, constant

_csv = os.environ.get('MINIPERF_LOCUST_CSV') == '1'
if _csv:
    _data = json.load(sys.stdin.buffer)
    _columns = {key: i for i, key in enumerate(_data['columns'])}
    _rows = _data['rows']
    _index = itertools.count(_data['offset'])
    _field = re.compile(r'[$][{]csv[.]([A-Za-z_][A-Za-z0-9_]*)[}]')

_steps = json.loads(Path(__file__).with_name('requests.json').read_text(encoding='utf-8'))
for _step in _steps:
    for _check in _step['checks']:
        if _check['regexp']:
            try:
                _check['patterns'] = [re.compile(value) for value in _check['patterns']]
            except (re.error, OverflowError, RecursionError):
                # Native regex diagnostics can echo private parts of the pattern.
                raise ValueError('Invalid Locust assertion regular expression on ' + _check['subject']) from None

class GeneratedSwarm(HttpUser):
    host = ''
    wait_time = constant(0)

    @task
    def journey(self):
        for step in _steps:
            args = step['args']
            if _csv:
                # Reserve one row before yielding to other users. Never rewrite
                # the shared template, and never interpret substituted text.
                row = _rows[next(_index) % len(_rows)]
                args = dict(args, url=_field.sub(lambda m: quote(row[_columns[m[1]]], safe=''), args['url']))
            if not step['checks']:
                self.client.request(**args)
            else:
                with self.client.request(catch_response=True, **args) as response:
                    if response.error:
                        response.failure(response.error)
                    else:
                        for check in step['checks']:
                            subject = check['subject']
                            if subject == 'headers':
                                text = '\\n'.join(f'{name}: {value}' for name, value in response.headers.items())
                            else:
                                text = response.text if subject == 'body' else str(response.status_code)
                            matches = [bool(p.search(text)) if check['regexp'] else p in text for p in check['patterns']]
                            if (any(matches) if check['exclude'] else not all(matches)):
                                response.failure('Assertion failed on ' + subject)
                                break
                        else:
                            response.success()
            if step['delay']:
                sleep(step['delay'])
`;

export const locustHook = `import json, os, runpy, sys, time
from locust import events
from locust.exception import CatchResponseError, ResponseError
from requests.exceptions import HTTPError
_report = os.environ['MINIPERF_LOCUST_REPORT']
_limit = int(os.environ['MINIPERF_LOCUST_LIMIT'])
_csv = os.environ.get('MINIPERF_LOCUST_CSV') == '1'
_portable = os.environ.get('MINIPERF_LOCUST_PORTABLE') == '1'
_runner = None
_observed = 0
_hard = 0
_soft = 0

@events.quitting.add_listener
def _exit_code(environment, **kw):
    # A failed assertion alone (for example a status that was expected to be 404)
    # exits 0 like the reference runner, which never passed --exit-code-on-error.
    # The failure stays in the results, so failure criteria can still fail the run.
    # Real request errors and task exceptions keep a non-zero exit.
    runner = environment.runner
    if runner is not None and runner.exceptions:
        print('MiniPerf: a Locust task raised an error', file=sys.stderr, flush=True)
    if environment.process_exit_code is not None or runner is None or runner.exceptions:
        return
    # A distributed master sees no request events, only the merged error table.
    asserted = not _portable and runner.errors and all('Assertion failed on ' in str(error.error) for error in runner.errors.values())
    if (_soft and not _hard) or asserted:
        environment.process_exit_code = 0

@events.init.add_listener
def _initialize(runner, **kw):
    global _runner
    _runner = runner
    if os.environ['MINIPERF_LOCUST_MASTER'] == '1':
        from locust.runners import MasterRunner
        if not isinstance(runner, MasterRunner):
            raise SystemExit('Expected Locust master')
        return
    if _csv:
        from locust.runners import LocalRunner
        if type(runner) is not LocalRunner:
            raise SystemExit('Locust CSV requires a local runner')
    if not _limit:
        # Locust arms --run-time with spawn_later before yielding to the hub.
        # Refresh gevent's cached time so imports don't consume the load window.
        from gevent import get_hub
        get_hub().loop.update_now()
        return
    from locust.clients import HttpSession
    from locust.contrib.fasthttp import FastHttpSession
    from locust.exception import StopUser
    from locust.runners import LocalRunner
    if not isinstance(runner, LocalRunner):
        raise SystemExit('Locust request limits require a local runner')
    remaining = _limit
    from locust import TaskSet
    execute_next = TaskSet.execute_next_task
    def execute_with_budget(task_set):
        # A zero-wait user must not start another task once the budget is spent.
        if remaining <= 0 or _observed >= _limit:
            raise StopUser()
        return execute_next(task_set)
    TaskSet.execute_next_task = execute_with_budget
    def guard(request):
        def limited(*args, **kwargs):
            nonlocal remaining
            # Reserve before the client can yield to another user. In-flight
            # responses must still reach the listener after the last reservation.
            if remaining <= 0:
                raise StopUser()
            remaining -= 1
            return request(*args, **kwargs)
        return limited
    for client in (HttpSession, FastHttpSession):
        client.request = guard(client.request)

def _write(record):
    data = (json.dumps(record, ensure_ascii=False) + "\\n").encode('utf-8')
    fd = os.open(_report, os.O_CREAT | os.O_WRONLY | os.O_APPEND, 0o600)
    try: os.write(fd, data)
    finally: os.close(fd)
@events.worker_report.add_listener
def _worker_report(client_id, data, **kw):
    global _observed
    if os.environ['MINIPERF_LOCUST_MASTER'] != '1' or not (data['stats'] or data['errors']):
        return
    fields = ('name', 'method', 'num_requests', 'num_none_requests', 'num_failures',
              'num_reqs_per_sec', 'num_fail_per_sec', 'total_content_length', 'total_response_time')
    stats = [{key: item[key] for key in fields} for item in data['stats']]
    _write(dict(kind='worker', worker=client_id, users=data['user_count'], stats=stats, errors=data['errors']))
    before = _observed
    _observed += sum(item['num_requests'] for item in data['stats'])
    if before < _limit <= _observed:
        from gevent import spawn
        spawn(_runner.quit)

@events.request.add_listener
def _observe(request_type, name, response_time, response_length, exception, **kw):
    response = kw.get('response')
    status = getattr(response, 'status_code', None)
    manual = isinstance(exception, (AssertionError, CatchResponseError, ResponseError))
    message = str(exception) if exception is not None else ''
    code = str(status) if status is not None else ''
    if isinstance(exception, HTTPError):
        _, separator, detail = message.partition(': ')
        if separator:
            message = detail
    elif (manual and not _portable) or (exception is not None and not status):
        code = '500'
    if _csv and exception is not None:
        # Even a status reason or connection error can include the expanded URL.
        message = 'Locust assertion failed' if manual else 'Locust request failed'
    global _hard, _soft
    if exception is not None:
        if manual: _soft += 1
        else: _hard += 1
    record = dict(kind='request', label=name, timestampMs=int(kw.get('start_time', time.time())*1000), elapsedMs=response_time, outcome='passed' if exception is None else ('failed_assertion' if manual else 'failed_error_code'), code=code, message=message)
    record.update(size=response_length, users=getattr(_runner, 'user_count', None), status=status)
    _write(record)
    if exception is not None and os.environ['MINIPERF_NATIVE_CAPTURE'] == '1':
        from miniperf_python_evidence import locust_exchange
        locust_exchange(_write, record, response, request_type, kw.get('url'), omit_query=_portable)
    if _limit:
        global _observed
        _observed += 1
        if _observed == _limit:
            from gevent import spawn
            spawn(_runner.quit)
_script = os.environ['MINIPERF_LOCUST_SCRIPT']
sys.path.insert(0, os.path.dirname(_script))
for _name, _value in runpy.run_path(_script).items():
    if not _name.startswith('_'):
        globals()[_name] = _value
del _value
`;
