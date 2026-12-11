# Run positional URLs at a fixed request rate

Pass the URLs in request order and choose a worker count, request rate and duration with CLI overrides. This example runs one JMeter worker for five seconds against a local service.

```sh
miniperf http://127.0.0.1:8080/health http://127.0.0.1:8080/ready \
  --option execution.0.concurrency=1 \
  --option execution.0.throughput=2 \
  --option execution.0.hold-for=5s
```

JMeter applies the pinned Throughput Shaping Timer. Each worker visits the URLs in sequence with a five-second timeout, disables keep-alive and skips embedded resources. Execution throughput sets the target in samples per second. JMeter also schedules the generated zero-duration pause. The number of HTTP requests can therefore differ from the throughput multiplied by the duration.

The shorthand parser retains the original adaptive profile in the effective configuration. Native execution currently requires numeric throughput and concurrency overrides. The fixed path accepts literal HTTP(S) URLs and a positive whole-second duration.
