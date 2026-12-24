# grpc step: call a gRPC method

The `grpc` step calls one unary or server streaming method described by your `.proto` file. Use it to test gRPC services inside a journey.

The example needs `orders.proto` beside the file and a service on `127.0.0.1:50051` that returns the order state.

```yaml
version: 1
scenarios:
  orders:
    steps:
      - grpc:
          url: grpc://127.0.0.1:50051
          proto: orders.proto
          method: shop.Orders/Get
          message: {id: '42'}
          assertJsonpath: {$.state: confirmed}
```

The file `orders.proto`:

```proto
syntax = "proto3";
package shop;
message OrderRequest { string id = 1; }
message Order { string id = 1; string state = 2; }
service Orders { rpc Get (OrderRequest) returns (Order); }
```

Run `miniperf run grpc.yaml`. The step passes when the reply state is `confirmed`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `url` | string, required | `grpc://host:port` (plain text) or `grpcs://host:port` (TLS). No path. |
| `proto` | file or list, required | List every imported file. `google/protobuf` types are built in. |
| `method` | `package.Service/Method`, required | Unary or server streaming. |
| `message` | map, `{}` | Field names as in the proto. |
| `receive` | 1 to 10000 | Server streaming only. Stops after this many replies. |
| `status` | name or 0 to 16, `OK` | Expected gRPC status, such as `NOT_FOUND`. |
| `headers` | map | Sent as metadata. |
| `timeout` | duration, `30s` | Call deadline. |
| `assert`, `assertJsonpath` | checks | The body is the reply, or a list for streaming. |
| `extract`, `extractJsonpath` | name to selector | JSONPath, `header` and plugin extractors. |

`id`, `label`, `hooks` and `save` go beside `grpc`.

## Limits and errors

- Client streaming and bidirectional streaming are not supported.
- Unknown message fields and wrong types fail before anything is sent. 64-bit replies are strings.
- Replies are limited to 4 MiB and 10000 messages.
- A failure after the call left can be reported as uncertain, unless the method declares `idempotency_level`.
- `transport` and `requestHooks` do not apply to this step.

## Related

- [WebSocket and gRPC guide](../../../guides/protocols.md)
- [Journey reference](ref-journey.html#control-flow-and-conditions)
