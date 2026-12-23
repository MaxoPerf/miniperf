# Review an API journey before a managed run

From the folder containing `examples/`, use the installed MiniPerf CLI. Keep the secret reference intact. Preview offline. Never send a credential to the placeholder URL. A launch needs a target you control, platform access and budget approval.

The file [`miniperf.yaml`](miniperf.yaml):

<!-- file: examples/integrations/maxoperf-walkthrough/miniperf.yaml -->
```yaml
# Run one project locally and in the cloud
# The same file runs on your machine and on MaxoPerf managed workers.
# The API key is a secret reference: pass it with --secret SHOP_API_KEY, never as a value in this file.
version: 1
scenarios:
  browse:
    steps:
      - request:
          url: https://example.com/
          method: GET
          status: 200
          headers:
            X-Api-Key: ${secret.SHOP_API_KEY}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf plan examples/integrations/maxoperf-walkthrough/miniperf.yaml
```

Expect a GET in the plan. If parsing fails, restore the secret reference. This preview starts no traffic or managed resources. Discard the working copy when done.

[Watch the offline GET preview](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-maxoperf-walkthrough-miniperf-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-maxoperf-walkthrough-miniperf-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
SHOP_API_KEY=demo miniperf run examples/integrations/maxoperf-walkthrough/miniperf.yaml --secret SHOP_API_KEY
```

## Project files

- [Run one project locally and in the cloud](miniperf.yaml)

[All examples](../../README.md)
