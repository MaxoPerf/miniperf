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

The adaptive profile runs for two minutes by default and lets JMeter vary the active worker count up to 500. To run a smaller local test, lower the cap and duration. Leave the shorthand’s feedback expressions in place.

```sh
miniperf http://127.0.0.1:8080/health \
  --option modules.jmeter.properties.concurrencyCap=2 \
  --option execution.0.hold-for=8s
```

This profile accepts literal loopback addresses (`127.0.0.1` and `[::1]`), an integer worker ceiling from 1 to 500, and a positive whole-second duration. It starts at the configured `modules.jmeter.properties.throughput`, which defaults to 1 and accepts values from 1 to 10. Redirect responses remain visible as responses. The client skips redirect destinations and embedded resources.

JMeter runs its native Concurrency Thread Group and Throughput Shaping Timer. A Groovy preprocessor starts the clock on the first iteration, then sets the requested samples per second to ten times elapsed whole seconds, with a minimum of ten, while the elapsed time is below one minute. The timer publishes its observed target and sent sample count. Workload latency and the worker cap can limit the delivered rate.

A two-minute loopback qualification with the ceiling set to eight observed the native controller increase and decrease worker demand. A worker completed a held HTTP request across a decrease and went on to its next URL. The published target leveled off at 590 samples per second after the last first-minute update. Each received request had a matching successful JTL row.

A separate run used the default two minutes and 500-worker ceiling against an immediate loopback responder. JMeter used at most five active workers and saved 26,038 successful native samples, one per completed request. The peak worker count depends on response time and requested throughput.

The Throughput Shaping Timer supplies the requested rate and feedback. The Concurrency Thread Group owns the hold deadline and closes admission when its schedule ends. The timer continues pacing work already admitted so JMeter can finish its HTTP exchanges and record their native results. Its internal `Throughput_Limiter_totalDuration` describes its pacing window of 2,147,483,647 seconds. The thread group’s `Hold` and the run’s `execution.0.hold-for` give the configured workload duration, which must be shorter than that window. Real transport failures retain their native error and timing.

The feedback function owns the worker target in this profile. Manual live-control commands, an explicit execution ramp and an iteration count require a different execution mode. In the pinned reference runtime used for comparison, the generated JavaScript preprocessor logged a missing engine and left the rate unchanged. The standalone preprocessor uses Groovy from the JMeter distribution.
