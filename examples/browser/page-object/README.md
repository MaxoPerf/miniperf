# Reserve a book through a Chrome page object

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. Review [ReservePage](reserve-page.mjs). The verifier launches Chrome against its own local form and runs JavaScript with your permissions.

```sh
node --test examples/browser/page-object/verify.test.mjs
```

Expect the reservation check to pass for `Reserved Dune`. If a locator times out, check the Book label and Reserve button. Remove the disposable checkout after saving any results.

[Watch the page object return a status](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-page-object-run-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-page-object-run-yaml.png)

## Project files

- [Drive a journey page with a page object](run.yaml)

[All examples](../../README.md)
