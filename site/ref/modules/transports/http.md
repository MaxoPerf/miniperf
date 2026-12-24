# miniperf:http transport: send journey requests

Sends every HTTP `request` step of a journey with the built-in engine. It is the default, so name it only to switch back from a plugin transport.

Start the Books server with `node examples/engines/load-lab/server.mjs`, then save this file as `transport.yaml`.

```yaml
version: 1
execution:
  - scenario: browse
    concurrency: 2
    iterations: 1
scenarios:
  browse:
    transport: {plugin: "miniperf:http"}  # Same as leaving the key out.
    steps:
      - request: http://127.0.0.1:8787/?item=atlas
```

Run `miniperf run transport.yaml`. The run ends with `COMPLETED` after two requests. A built-in part needs no `--trust-tools`. A plugin transport does.

## Settings

The part takes no options of its own. These step settings control a request, whichever transport sends it:

| Setting | Default | Meaning |
| --- | --- | --- |
| `timeout` | `30s` | One deadline for redirects, retry delays and reading the response |
| `followRedirects` | `true` | Follows up to 20 redirects. A cross-origin redirect drops custom headers and automatic cookies. |

MiniPerf decodes compression, keeps cookies, retries and signs requests outside the transport. The [request reference](ref-journey.html) has all request fields.

## Related

- [Write your own transport](../../../guides/engine-plugins.md#transport)
- [Change a request before it is sent](../../../guides/request-hooks.md)
- [Schedulers](ref-schedulers.html), the other part a journey can name
