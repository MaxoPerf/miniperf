# Usage data

MiniPerf sends one small, anonymous message to MaxoPerf when a command ends. It tells the maintainers which commands, engines and versions people use, so that they fix and test what is used. The message has no id and nothing that identifies you, your machine, your files or your target. You can turn it off with `MINIPERF_TELEMETRY=0`, with the standard `DO_NOT_TRACK=1` or with a setting for good, and look at it before anything leaves.

The first command that is about to send prints a notice on standard error, once per machine, only on a terminal:

```text
MiniPerf sends anonymous usage data. Turn it off with MINIPERF_TELEMETRY=0
https://miniperf.io/library/docs-telemetry.html
```

## What is sent

After a command ends, MiniPerf sends one `POST` to `https://app.maxoperf.com/v1/miniperf/usage` with a JSON body like this. The request has no credentials and the answer is `204`.

```json
{"version":"0.1.80","os":"darwin","arch":"arm64","node":24,
 "source":"local","ci":false,"startedBy":"terminal",
 "command":"run","script":"jmx","executors":["jmeter"],"browsers":[],
 "ai":"none","users":"11-50","duration":"1-5m",
 "result":"criteria_failed","error":null,
 "firstRun":false,"firstThisMonth":true}
```

| Field | Values |
| --- | --- |
| `version` | The MiniPerf version, such as `0.1.80`. |
| `os` | `linux`, `darwin`, `win32` or `other`. |
| `arch` | `x64`, `arm64` or `other`. |
| `node` | The major version of Node.js. |
| `source` | `local`, or `maxoperf` when MaxoPerf runs the test on its worker. |
| `ci` | Whether a CI system is detected: `CI` is set and not `false`, or `TF_BUILD`, `JENKINS_URL` or `TEAMCITY_VERSION` is set. |
| `startedBy` | `terminal`, `program` when output is not a terminal, or `assistant` when the assistant or the MCP server started the process. |
| `command` | The command word, such as `run`, `check` or `ci`. A mistyped word is `unknown`. Starting a run on MaxoPerf is `cloud`, without engine facts, because [the run reports itself](#tests-that-run-on-maxoperf). |
| `script` | The kind of file: `journey`, `yaml`, `jmx`, `k6`, `jtl`, `url` or `none`. |
| `executors` | The engines the run uses, sorted. Built-in engines by name. An engine from a plugin is `custom`. |
| `browsers` | `chromium`, `chrome`, `edge`, `firefox`, `webkit` or `other`. |
| `ai` | Whether the test uses AI: `none`, `compile`, `runtime` or `both`. |
| `users` | A range, not a number: `1`, `2-10`, `11-50`, `51-100`, `101-500`, `501-1000`, `1001+` or `unknown`. |
| `duration` | How long the command took, as a range: `<10s`, `10-60s`, `1-5m`, `5-15m`, `15-60m` or `60m+`. |
| `result` | `passed`, `criteria_failed`, `stopped`, `usage_error` or `error`. |
| `error` | `null`, or one code from the [list of error codes](errors.md), or `other`. |
| `firstRun` | `true` until a first message has been sent from this machine. Always `false` in CI and on MaxoPerf. |
| `firstThisMonth` | `true` for the first message of a calendar month. Always `false` in CI and on MaxoPerf. |

Only commands that run a test carry engine facts. Every other command sends its name and its result, with `script` set to `none`, empty lists, `ai` set to `none` and `users` set to `unknown`.

The server adds the date in UTC and nothing else, not even the time of day. It keeps no IP address, user agent or id with an event, and it keeps events for 25 months.

## What is never sent

File names, addresses and hosts, prompts, step text, error text, values of environment variables, names of plugins, accounts, projects, run ids and any id of you or your machine. MiniPerf builds the message only from the fixed lists above, so a file name or an address cannot end up in it, not even shortened or hashed.

There is no id at all. A machine that sends once a month looks like any other machine to us, and a fresh container counts as new every time.

## Turn it off

One of these is enough. Nothing is sent and no state file is written.

| Where | How |
| --- | --- |
| bash and zsh | `export MINIPERF_TELEMETRY=0` |
| PowerShell | `$env:MINIPERF_TELEMETRY = "0"` |
| cmd | `set MINIPERF_TELEMETRY=0` |
| GitHub Actions | `env:` with `MINIPERF_TELEMETRY: "0"` on the job or the workflow |
| Any shell, standard variable | `DO_NOT_TRACK=1` |
| For good, on this machine | `telemetry: false` in `~/.miniperf-rc` (JSON or YAML). `off`, `no` and `0` work like `false`. |

Only `~/.miniperf-rc` counts for the key. The same key in a project file does nothing. A file that exists and cannot be read keeps MiniPerf silent.

The setting in `~/.miniperf-rc` follows the words of `MINIPERF_TELEMETRY`. The three variables read differently:

| Variable | Sends nothing when | Anything else |
| --- | --- | --- |
| `MINIPERF_TELEMETRY` | It has any value except empty, `1`, `true`, `on`, `yes` or `debug`, in any case. A mistake such as `disabled` turns it off. | Unset, empty and the listed values leave it on. |
| `DO_NOT_TRACK` | It has any value except empty or `0`. | Empty or `0` leaves it on. |
| `MINIPERF_DISABLE_DOWNLOADS` | It has any nonempty value, including `0`. The variable also stops MiniPerf from [downloading engines](native-tools.md). | Unset or empty leaves it on. |

An opt-out always wins, also over `MINIPERF_TELEMETRY_URL`, which sends the message to a collector of your own. A source checkout, `MINIPERF_DISABLE_DOWNLOADS` and a MaxoPerf worker stay silent unless that address is set, so you can test a collector. A proxy of Node.js keeps MiniPerf silent also with that address.

## Look at it first

`MINIPERF_TELEMETRY=debug` never sends. It follows the same rules and prints one line to standard error:

```sh
MINIPERF_TELEMETRY=debug miniperf doctor
```

The line starts with `miniperf usage data: ` and the event exactly as this command would send it. When nothing would be sent, it reads `miniperf usage data: not sent, ` and the first reason that applies:

| Reason | Meaning |
| --- | --- |
| `DO_NOT_TRACK is set` | You opted out. |
| `telemetry is false in ~/.miniperf-rc` | You opted out for good. |
| `~/.miniperf-rc cannot be read` | The file is damaged. |
| `Node.js uses a proxy` | `NODE_USE_ENV_PROXY=1` or `--use-env-proxy` is set. MiniPerf does not go around your proxy. |
| `this is a source checkout` | A build from source never sends. |
| `MINIPERF_DISABLE_DOWNLOADS is set` | You asked for an offline tool. |
| `MaxoPerf runs this worker` | A worker of MaxoPerf was not told to report. |
| `the last attempt failed less than 24 hours ago` | See below. |
| `the settings folder cannot be written` | MiniPerf could not remember the notice or the pause. |

`--help`, `--version` and a bare `miniperf` print no such line, because they never send.

## When it stays silent

Besides the opt-outs and the cases in the table above, `--help`, `--version` and a bare `miniperf` send nothing, and neither does a command that you force to quit with a second Ctrl+C when it does not end within 15 seconds. A command that ends sooner after the second Ctrl+C still sends its message. A cloud start that you stop with Ctrl+C sends nothing, also while it follows the run.

A command costs at most one second at the end. It never prints an error, never changes the exit code and never keeps the process open. After a failed send, which includes a refused connection, a status outside 200 to 299 and a timeout, MiniPerf does not try again on that machine for 24 hours. A firewall therefore costs one second a day.

The state lives in `usage.json` next to the saved AI settings (`$XDG_CONFIG_HOME/miniperf`, else `~/.config/miniperf`). It holds whether the notice was shown, the month of the last message and the time of the last failure. In CI and on MaxoPerf it only holds the time of a failure, because neither counts as an installation.

## Tests that run on MaxoPerf

When MaxoPerf runs your test, the first worker of the run reports once with `source` set to `maxoperf`. The message describes our worker, not your machine, so an opt-out at home does not travel with the test. To stop it, set `MINIPERF_TELEMETRY=0` or `DO_NOT_TRACK=1` in the environment variables of the test. An opt-out in the environment of a runner that you operate counts too. A run whose test cannot carry environment variables, such as a reviewed run that is pure load, sends nothing.
