# Run positional URLs with JMeter

Pass the URLs in request order and choose a worker count, request rate and duration with CLI overrides. This example runs one JMeter worker for five seconds against a local service.

```sh
miniperf http://127.0.0.1:8080/health http://127.0.0.1:8080/ready \
  --option execution.0.concurrency=1 \
  --option execution.0.throughput=2 \
  --option execution.0.hold-for=5s
```

JMeter applies the pinned Throughput Shaping Timer. Each worker visits the URLs in sequence with a five-second timeout, disables keep-alive and skips embedded resources. Execution throughput sets the target in samples per second. JMeter also schedules the generated zero-duration pause. The number of HTTP requests can therefore differ from the throughput multiplied by the duration.

The fixed profile accepts literal HTTP(S) URLs and a positive whole-second duration.

## Local feedback

For a short adaptive test of a local development service, set the worker cap and duration. Leave the shorthand’s feedback expressions in place.

```sh
miniperf http://127.0.0.1:8080/health \
  --option modules.jmeter.properties.concurrencyCap=2 \
  --option execution.0.hold-for=8s
```

This profile accepts literal loopback addresses (`127.0.0.1` and `[::1]`), one or two workers, and a whole-second duration up to ten seconds. It starts at the configured `modules.jmeter.properties.throughput`, which defaults to 1 and accepts values from 1 to 10. Redirect responses remain visible as responses. The client skips redirect destinations and embedded resources.

JMeter runs its native Concurrency Thread Group and Throughput Shaping Timer. A Groovy preprocessor starts the clock on the first iteration, then sets the requested samples per second to ten times elapsed whole seconds, with a minimum of ten, while the elapsed time is below one minute. The timer publishes its observed target and sent sample count. Workload latency and the worker cap can limit the delivered rate.

The source profile still declares two minutes and a 500-worker cap. The executor checks the local bounds before it starts a native process. The two-minute profile was verified by configuration inspection. In the reference runtime used for comparison, the generated JavaScript preprocessor logged a missing engine and left the rate unchanged. Groovy ships with the qualified JMeter distribution.
