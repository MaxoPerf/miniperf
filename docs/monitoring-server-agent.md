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

With `logging: true`, the artifacts directory contains `SAlogs_<host>_<port>.csv` with epoch seconds and columns sorted by metric name. Additional connections to the same endpoint receive separate numbered files. A disconnected peer or invalid frame fails the run. The connect and handshake timeout defaults to 10 seconds and can be set with `timeout` on that entry. A quiet subscription simply waits for the next measurement. A service with criteria waits for one more reading after the workload, up to the interval plus 2 seconds and at most 60 seconds. Without one, each metric is a collection gap, so a required check is unavailable and the run exits 3. Shutdown sends `exit` and closes the client socket.

The native test uses the upstream Linux amd64 ServerAgent 2.2.3 archive. It runs the public CLI with a real Java agent in a network namespace containing only loopback, and checks its memory reading against `/proc/meminfo`. In that namespace select the extracted directory via `MINIPERF_TEST_SERVERAGENT_DIR` and the Java executable via `MINIPERF_TEST_JAVA`, then run `node --test test/service-server-agent.test.mjs` from a built checkout.

For a full qualification run on a host with other network interfaces, set `MINIPERF_TEST_SERVERAGENT_DIR` to the extracted Linux amd64 release directory and `MINIPERF_TEST_SERVERAGENT_IMAGE` to a locally available Linux amd64 container image containing Node 22 and Java. Then run `npm run test:qualification`. Each native peer test starts an isolated child with Docker's `--network none` and read-only mounts, checks its measured result and exits. Set `MINIPERF_TEST_SERVERAGENT_IMAGE_JAVA` if Java is outside the container's PATH. The dedicated Linux CI job verifies the release archive and uses an isolated network namespace containing only loopback for the same two native cases.
