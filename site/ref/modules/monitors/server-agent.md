# server-agent monitor: subscribe to a PerfMon ServerAgent

Connects over TCP to a running PerfMon ServerAgent and records the metrics it sends. Use it for server counters on a trusted network.

The example needs the fixture `node examples/integrations/monitoring/peer.mjs`. It serves a target on port 8789 and a test peer on port 8790 that accepts only this subscription.

<!-- file: shop.yaml -->
```yaml
version: 1
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8789/books
execution:
  - {scenario: shop, executor: http}
monitors:
  server-agent:
    - label: bookstore
      address: 127.0.0.1:8790
      metrics: [process.rss_bytes]
      interval: 1s
      logging: true
  criteria:
    - {source: bookstore, metric: process.rss_bytes, above: 1073741824, policy: warn}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. `logging: true` writes `SAlogs_127.0.0.1_8790.csv`.

In a Workload file, put the same list under `server-agent` or `serverAgent` in the `monitoring` service.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `address` | `host` or `host:port`, required | IPv4 address or host name. The port defaults to 4444. |
| `metrics` | nonempty list, required | Metric names, sent to the peer in this order. |
| `label` | string, `host:port` | Source name that criteria match. |
| `interval` | duration, `1s` | Send interval asked of the peer, cut to whole seconds. |
| `timeout` | duration, `10s` | Deadline to connect and pass the handshake. |
| `logging` | boolean, `false` | Writes `SAlogs_HOST_PORT.csv`. |

## Limits and errors

- You run the agent. MiniPerf does not install or start it.
- A disconnect or a bad frame fails the run. A frame is limited to 64 KiB.
- Values keep the peer's scale and have the unit `unspecified`.
- After the workload MiniPerf waits for one more reading, up to the interval plus 2s and at most 60s.

## Related

- [ServerAgent peers](ref-modules.html#serveragent-peers)
- [Find a slowdown with server metrics](../../../guides/monitoring.md)
- [Example project: compare local counters, Graphite and ServerAgent](../../../../examples/integrations/monitoring/README.md)
