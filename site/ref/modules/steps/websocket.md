# websocket step: exchange messages over a WebSocket

The `websocket` step connects, sends text messages, reads replies and closes. Use it to test a socket endpoint inside a journey.

The example needs your own WebSocket service on `127.0.0.1:8080` that echoes each message.

```yaml
version: 1
scenarios:
  events:
    steps:
      - websocket:
          url: ws://127.0.0.1:8080/events
          send: {order: '42'}
          assertJsonpath: [{jsonpath: '$[0].order', expectedValue: '42'}]
```

Run `miniperf run websocket.yaml`. The step reads one reply and passes. The response body is a JSON list of the received messages.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `url` | string, required | `ws` or `wss`, without credentials or `#`. |
| `send` | value or list | Objects are sent as JSON text. |
| `receive` | 0 to 10000 | Replies to wait for. Default 1 when you send and set no `status`, otherwise 0. |
| `protocols` | list of strings | Subprotocols to offer. |
| `status` | close code 1000 to 4999 | Waits for the server to close and expects this code. |
| `headers` | map | Upgrade headers. The user's cookies for the origin go along. |
| `timeout` | duration, `30s` | Limit for the whole step. |
| `assert`, `assertJsonpath` | checks | Run on the message list. |
| `extract`, `extractJsonpath` | name to JSONPath | Only JSONPath and plugin extractors. |

`id`, `label`, `hooks` and `save` go beside `websocket`.

## Limits and errors

- Binary messages are not supported.
- Received text is limited to 4 MiB and 10000 messages.
- A timeout or a lost connection after a send is reported as uncertain. Check the effect before you retry.
- `transport` and `requestHooks` do not apply to this step.

## Related

- [WebSocket and gRPC guide](../../../guides/protocols.md)
- [Journey reference](ref-journey.html#control-flow-and-conditions)
