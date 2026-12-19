# Choose an executor and change live load

Run a single lookup before increasing traffic. The same Books fixture supports six executors. Each guide includes the native prerequisites, CSV mapping, run command and evidence to check.

See the [terminal recordings and screenshots](../../docs/terminal.md) for a complete k6 control change.

## Start the lab once

Unpack the [projects](https://miniperf.io/assets/miniperf-examples.zip). Install the [MiniPerf CLI](https://miniperf.io/library/guide-install.html). Run the following in a terminal and keep it open. It serves only loopback traffic. If you see an address-in-use error, check which process already owns port 8787.

```sh
node examples/engines/load-lab/server.mjs
```

The [CSV file](../../examples/engines/load-lab/items.csv) has an item column with atlas and novel. The target echoes the selected item. Check for both IDs in its log after a finite run. A 200 response alone could hide a script that always requests the first row.

## Match the control to the workload

| Executor | How to supply data | What you can change during this lab |
| --- | --- | --- |
| [k6](k6.md) | Read the CSV from a JavaScript file | Use the separate timed, generated scenario to raise concurrency. Lowering, pause and resume are unavailable. |
| [JMeter](jmeter.md) | Loop through rows in a generated plan or read the CSV in the JMX | Resize the generated timed plan up or down. Zero drains users. The imported JMX keeps its own plan. |
| [Gatling](gatling.md) | Feed the generated simulation using dataSources | Set the user count before launch. Stop and start a revised run for a different count. |
| [Locust](locust.md) | Each reader cycles through the CSV | Resize a timed local process or drain to zero. |
| [Selenium](selenium.md) | Pytest creates an independent case per row | Resize or pause the queue of isolated browser cases. |
| [Playwright](playwright.md) | Read rows in two separately declared cases | Pause, resume or resize pending cases. Running cases can finish. |

## Observe the change

Start a timed example from its guide in a terminal. Press **c**, select the target runner if needed and enter the new count. Inspect the preview and confirm with **y**. Watch the requested target, observed activity and retiring work separately. Press Esc to return to the dashboard. Avoid issuing another change until the first receipt has arrived or you have checked the actual state.

During a loopback check, the generated k6 test increased from one to two users. The generated JMeter test increased from one to two, then returned to one with zero draining threads. The test clock kept running. These observations describe the local examples only.

## Compare runs fairly

Choose equal durations and pacing before comparing request rates. Keep the connection policy, assertion scope, caches and data order consistent. A browser case includes rendering and script work that an HTTP sampler may never perform. Review [the performance guide](performance.md) before choosing capacity, [live control semantics](../../docs/live-control.md) for additional runners and [cloud portability](cloud-scale.md) before uploading.
