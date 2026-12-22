# Engine plugin

One project file, [plugins/shop.ts](plugins/shop.ts), replaces or extends every part of the built-in HTTP engine. [journey.yaml](journey.yaml) names each part as `{plugin: "shop:NAME", with: {...}}`.

| Part | Name | What it does here |
| --- | --- | --- |
| Scheduler | `shop:waves` | Starts two users every half second |
| Transport | `shop:node` | Sends requests with the Node HTTP client |
| Request hook | `shop:sign` | Signs the request body |
| Extractor | `shop:order-id` | Reads the order ID |
| Check | `shop:in-stock` | Fails an order that is out of stock |
| Step | `shop:publish` | Turns the order into a message |
| Data source | `shop:users` | Creates user names |
| Output | `shop:csv` | Writes one line per sample to `orders.csv` |

Engine plugin contracts are in preview and may change in a minor release. They run in local MiniPerf only. A project file runs code from this folder, so read it before you allow it with `--trust-tools`.

You need Node.js 22.18 or later. Start the shop in one terminal.

```sh
node server.mjs
```

Check the plugin and run the journey in another.

```sh
miniperf sdk check ./plugins/shop.ts
miniperf run journey.yaml --trust-tools
```

The shop rejects unsigned orders. The key `demo-key` belongs to this loopback example only.
