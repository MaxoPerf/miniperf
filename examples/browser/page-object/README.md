# Reserve a book through a Chrome page object

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Review [ReservePage](reserve-page.mjs). The verifier launches Chrome against its own local form and runs JavaScript with your permissions.

```sh
node --test examples/browser/page-object/verify.test.mjs
```

Expect the reservation check to pass for `Reserved Dune`. If a locator times out, check the Book label and Reserve button. Remove the disposable checkout after saving any results.

[Watch the page object return a status](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-page-object-run-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-page-object-run-yaml.png)

The clip runs:

<!-- file: examples/browser/page-object/run.yaml -->
```yaml
# Set SHOP_URL to a page with a Book field, a Reserve button and a status element.
# Then run: SHOP_URL=http://127.0.0.1:8080 miniperf run run.yaml --env SHOP_URL --trust-tools
version: 1
browser: chrome
tools:
  shop:
    module: reserve-page.mjs
    class: ReservePage
    inject: [page]
    functions:
      reserve: {parameters: [book]}
execution:
  - scenario: reserve
    concurrency: 1
    iterations: 1
scenarios:
  reserve:
    steps:
      - go: "${env.SHOP_URL}"
      - call: shop.reserve
        with: {book: Dune}
        save: status
      - assert: {expression: "status == 'Reserved Dune'"}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
SHOP_URL=http://127.0.0.1:41418 miniperf run run.yaml --env SHOP_URL --trust-tools
```

## Project files

- [Drive a journey page with a page object](run.yaml)

[All examples](../../README.md)
