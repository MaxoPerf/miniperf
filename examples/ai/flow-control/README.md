# Choose a branch from an order response

Use [branch.yaml](branch.yaml) for one read-only question and two possible actions. A MiniPerf development build with AI flow control is required. Check for `--strict-replay` in `miniperf run --help`. These examples describe local execution. No public release or managed availability is implied.

From the directory containing `examples`, start the synthetic shop in one terminal. It also serves a deterministic evaluator for the order questions used in the HTTP examples. Everything stays on loopback. Use only these synthetic inputs with this fixture.

```sh
node examples/ai/flow-control/shop.mjs
```

Open [branch.yaml](branch.yaml) and check that all three URLs start with `http://127.0.0.1:41421/`. The plan shows only the request paths. In another terminal, review both POSTs and the one-decision limit. Compilation writes the lock. Running writes results and sends the masked response to the fixture. The shop records the chosen POST in memory.

```sh
cd examples/ai/flow-control
miniperf plan branch.yaml --explain
miniperf compile branch.yaml
miniperf run branch.yaml --frozen --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

Expect `false`, a skipped `then` and only `POST /orders/17/notify`. Repeat the run twice. The second check still sees pending. The third sees confirmed and sends only `POST /orders/17/receipt`. Run `miniperf run branch.yaml --frozen --strict-replay` to see the refusal before any traffic. Stop the shop with Ctrl+C. Restart it for a fresh order.

## Review a larger project

Inspect [the HTTP journey](v1.yaml) and [the browser journey](browser-v1.yaml) offline in the same directory.

```sh
miniperf plan v1.yaml --explain
miniperf plan browser-v1.yaml --explain
```

Both use `decide`, `switch`, `waitFor`, `while`, `repeat` with `until` and nested file flows. Keep the fragments beside their parent. Run the HTTP journey against the same local evaluator.

```sh
miniperf compile v1.yaml
miniperf run v1.yaml --frozen --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1 --plain
```

Once the order is confirmed, the journey sends one receipt POST. The nested flow reads the current status. The browser journey uses a vision provider for page evidence. The page changes as the order progresses, which can invalidate a pending decision. Check the observed effects before retrying.

[AI flow control and limits](https://miniperf.io/library/ref-journey.html#ai-flow-control) · [Compare the seven execution targets](../../engines/load-lab/README.md#compare-the-seven-targets)
