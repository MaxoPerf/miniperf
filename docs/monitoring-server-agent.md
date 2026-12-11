# Monitor a ServerAgent peer

The `monitoring` service can subscribe to metrics from a running PerfMon ServerAgent over TCP. Each `server-agent` entry opens its own connection. The default destination port is 4444. `label` names the sample source and defaults to `host:port`.

```yaml
services:
  - module: monitoring
    server-agent:
      - address: 127.0.0.1:4444
        label: worker-a
        interval: 1s
        metrics: [memory:total, cpu]
        logging: true
```

Preparation sends the protocol's `test` probe and requires the four-byte `Yep\n` reply. Startup sends the interval in whole seconds, truncating fractional seconds, then subscribes to the metrics in configuration order. The client delivers each complete row once and timestamps it when read. Values retain the peer's numeric scale. Metric options can change the unit, so the shared monitoring event reports the unit as `unspecified`.

With `logging: true`, the artifacts directory contains `SAlogs_<host>_<port>.csv` with epoch seconds and columns sorted by metric name. Additional connections to the same endpoint receive separate numbered files. A disconnected peer or invalid frame fails the run. The connect and handshake timeout defaults to 10 seconds and can be set with `timeout` on that entry. A quiet subscription simply waits for the next measurement. Shutdown sends `exit` and closes the client socket.

The native test uses the upstream Linux amd64 ServerAgent 2.2.3 archive. It runs the public CLI with a real Java agent in a network namespace containing only loopback, and checks its memory reading against `/proc/meminfo`. In that namespace select the extracted directory via `MINIPERF_TEST_SERVERAGENT_DIR` and the Java executable via `MINIPERF_TEST_JAVA`, then run `node --test test/service-server-agent.test.mjs` from a built checkout.
