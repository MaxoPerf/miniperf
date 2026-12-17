# JMeter gRPC requests

Set `protocol: grpc` on a generated JMeter scenario. Each request supplies a URL with an explicit port and the full protobuf service and method name. An HTTP URL selects plaintext gRPC. An HTTPS URL selects TLS.

```yaml
execution:
  - executor: jmeter
    scenario: echo
    iterations: 1
scenarios:
  echo:
    protocol: grpc
    grpc-proto-folder: /work/protos
    timeout: 5s
    requests:
      - label: send message
        url: http://127.0.0.1:50051/fixture.Echo/Send
        metadata:
          x-client: example
        body:
          text: hello
```

`body` and `metadata` accept JSON strings or mappings. A request can use `body-file` for JSON text. A nonempty inline body takes precedence. Body files are found from the project directory and configuration search paths. The original sampler resolves relative schema directories from the run artifact directory. A compiled protobuf descriptor set ending in `.bin` can also be supplied as `grpc-proto-folder`. Relative descriptor files resolve from the project directory. When downloads are disabled, generated plans require a compiled descriptor on platforms without a bundled compiler, including Linux arm64. The original plugin bundles source compilers for Linux x64, Windows x64, macOS x64 and macOS arm64.

The scenario or request can set `grpc-proto-folder`, `grpc-lib-folder`, `grpc-max-inbound-message-size`, `grpc-max-inbound-metadata-size`, `tls-disable-verification` and `timeout`. Request values take precedence. The defaults are 4,194,304 bytes for a received message, 8,192 bytes for metadata and five seconds for timeout. Use absolute comma-separated include directories for `grpc-lib-folder`.

Generated gRPC requests select the digest-verified `jmeter-grpc-request` 1.2.6 plugin. Authored JMX can request the same plugin with `modules.jmeter.plugins: [jmeter-grpc-request=1.2.6]`. The plugin uses the JMeter module’s cache, mirror, proxy and offline settings. A mirror serves `jmeter-grpc-request.jar`. Each execution loads a private copy. Including JMeter in the install checker verifies explicitly configured plugins and can warm the same cache. [Original sampler release](https://github.com/zalopay-oss/jmeter-grpc-request/releases/tag/v1.2.6)

The native qualification on Linux x64 sent two unary RPCs. The server received both protobuf payloads and their metadata. Successful completion produced JTL code 200. A peer trailer with gRPC status 7 produced JTL code 500 and the message `7 PERMISSION_DENIED`. Inspect counted one pass and one failed transaction. The JTL codes are sampler verdicts. The saved XML can contain the sampler’s payload text, while HTTP exchange inspection requires evidence of an actual HTTP sampler.
