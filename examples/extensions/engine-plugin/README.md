# Engine plugin
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"TypeScript"} -->

One project file, [plugins/shop.ts](plugins/shop.ts), replaces or extends every part of the built-in HTTP engine. [journey.yaml](journey.yaml) names each part as `{plugin: "shop:NAME", with: {...}}`.

| Part | Name | What it does here |
| --- | --- | --- |
| Scheduler | `shop:waves` | Starts two users every half second |
| Transport | `shop:node` | Sends requests with the Node HTTP client and names itself in a header |
| Request hook | `shop:sign` | Signs the request body |
| Extractor | `shop:order-id` | Reads the order ID |
| Check | `shop:in-stock` | Fails an order that is out of stock |
| Step | `shop:publish` | Turns the order into a message, which the last request sends back to the shop |
| Data source | `shop:users` | Creates user names |
| Output | `shop:csv` | Writes one line per request to `orders.csv` |

Engine plugin contracts are in preview and may change in a minor release. They run in local MiniPerf only. A project file runs code from this folder, so read it before you allow it with `--trust-tools`.

You need Node.js 22.18 or later. Start the shop in one terminal.

```sh
node server.mjs
```

Check the plugin and run the journey in another. This is the whole file:

<!-- file: examples/extensions/engine-plugin/journey.yaml -->
```yaml
# Every part of the HTTP engine comes from plugins/shop.ts. Start server.mjs, then:
#   miniperf run journey.yaml --trust-tools
version: 1
plugins: [./plugins/shop.ts]
execution:
  - scenario: buy
    concurrency: 4
    duration: 3s
    scheduler: {plugin: "shop:waves", with: {everyMs: 500, size: 2}}
datasets:
  users: {plugin: "shop:users", with: {count: 1000}}
outputs:
  - {plugin: "shop:csv", with: {file: orders.csv}}
scenarios:
  buy:
    transport: {plugin: "shop:node"}
    requestHooks: [{plugin: "shop:sign", with: {key: demo-key}}]
    steps:
      - label: Create order
        request:
          url: http://127.0.0.1:4173/orders
          method: POST
          json: {user: "${data.users.name}"}
          extract: {order: {plugin: "shop:order-id"}}
          assert: [{plugin: "shop:in-stock"}]
      - plugin: shop:publish
        label: Publish order
        with: {topic: orders, message: "${order}"}
        save: receipt
      - label: Send receipt
        request:
          url: http://127.0.0.1:4173/receipts
          method: POST
          body: ${receipt}
```

```sh
miniperf sdk check ./plugins/shop.ts
miniperf run journey.yaml --trust-tools
```

The run completes with no failures. Every line the shop logs starts with `POST`, has status 201 and names the `node` transport. `orders.csv` has one line per logged request. The shop rejects unsigned requests. The key `demo-key` belongs to this loopback example only.

Start the shop with `STOCK=0 node server.mjs` to see `shop:in-stock` fail every order with `out of stock`.

Read [Engine plugins](../../../site/guides/engine-plugins.md) to write your own parts. [All examples](../../README.md)
