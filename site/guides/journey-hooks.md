# Call your code from a journey
<!-- navigation {"group":"extending"} -->

Run a JavaScript or TypeScript function as a step or a hook. Observe a run from your own program.

## Call a function from a Journey hook

First build and install the [`my-probe` package](extension.md#measure-a-file-read). It exports two named functions. Save this Journey as `books.yaml` beside its `run.yaml`. The `beforeEach` hook receives the current book ID and saves a key. The next step checks that the key belongs to this user and book.

<!-- file: books.yaml -->
```yaml
version: 1
tools:
  books:
    package: my-probe
    functions: {bookKey: {}, checkBook: {}}
scenarios:
  stock:
    steps:
      - forEach: [17, 23]
        as: book
        hooks:
          beforeEach:
            - call: books.bookKey
              with: {id: "${book}"}
              save: key
        steps:
          - call: books.checkBook
            with: {id: "${book}", key: "${key}"}
            save: matched
          - assert: "matched === true"
```

Inspect the declarations offline, then compile a lock. Review the installed functions before granting execution.

```sh
miniperf project tools books.yaml --json
miniperf compile books.yaml
miniperf run books.yaml --frozen --trust-tools --json
```

The catalog lists `books.bookKey` and `books.checkBook`. Expect one completed iteration with zero failures. Omit `--trust-tools` to check the refusal. A frozen lock pins the reviewed inputs. You still need permission to execute project code.

### Choose a source for the function

Use [tool declarations](https://miniperf.io/library/ref-journey.html#tool-declarations-and-calls) to select one source per namespace. A function can run as a `call` step or at a [lifecycle event](https://miniperf.io/library/ref-journey.html#lifecycle-hooks). Declare `functions` to restrict the methods. AI access also requires `ai: true` and a [grant on the specific step](ai-tools.md#let-ai-consult-a-tool).

| Source | Example | What to verify |
| --- | --- | --- |
| JavaScript or TypeScript `module` | [Build a URL before each loop item](../../examples/api/journey/loop-hooks.yaml) with [catalog.mjs](../../examples/api/journey/catalog.mjs) | Both book URLs match. Direct TypeScript files require Node.js 22.18 or later and erasable type syntax. |
| npm `package` | [Use the scaffold exports](../../examples/api/journey/sdk-hooks.yaml) | This standalone example names its package `measured-plugin`. Use `my-probe` for the package built above. |
| Page object | [Inject a page into a class](../../examples/browser/page-object/run.yaml) | Give the class `inject: [page]` and call it in a browser session. For code inside the page, [restrict script variable access](browser-sessions.md#run-reviewed-page-scripts). |
| Python, executable or HTTP | [Calculate a price and reserve stock](../../examples/browser/guided/tool-sources.yaml) | Python takes keyword arguments. The command uses stdin and stdout. HTTP uses POST. Both follow the [JSON request and result format](project-tools.md#extend-the-test). Expect a reserved amount of 240. |
| Model Context Protocol (MCP) server | [Look up stock over stdio](../../examples/api/journey/inventory.yaml) | [Inspect the namespace](project-tools.md#inspect-project-tools) before connecting. For HTTP, verify the origin, headers and allowed methods. |

For a header on every HTTP request, use [`beforeRequest` with `save: step.headers`](request-hooks.md). Use a step’s `before` hook for variables in its URL. The URL has already resolved by the time `beforeRequest` runs.

### Share helpers across projects

For reusable YAML, [call a flow](flows.md) and [pin the reviewed version](pinned-flows.md). For code, [add a library](project-tools.md#add-a-code-library) from a Git repository. The [login example](../../examples/extensions/git-library/README.md) copies `library/login.mjs` to `libraries/auth/login.mjs`. Preview a full commit SHA, review the files, then apply with the revision from that preview. Branch names and tags fail. Keep credentials out of the URL.

Declare `tools: {auth: libraries/auth/login.mjs}` in the project. Calling `auth.login` with `{user: ada}` returns `hello ada`. A later upstream commit leaves the local copy unchanged. Review changes and recompile after updating. Workspace library downloads depend on unreleased server support.

## Package a TypeScript hook and step

The SDK scaffold exports two named functions alongside its default executor plugin. The [SDK example](../../examples/api/journey/sdk-hooks.yaml) calls `measured.bookKey` in a loop hook, saves its return value and calls `measured.checkBook` in the body. The second function checks that the key belongs to the current user and book.

From a project with matching builds of the CLI and SDK installed, create the example package in a new directory. Inspect `measured-plugin/src/index.ts` before installing the tarball.

```sh
miniperf sdk scaffold measured-plugin --typescript
(cd measured-plugin && npm install && npm pack)
npm install ./measured-plugin/measured-plugin-0.1.0.tgz
cp node_modules/@maxoperf/miniperf/examples/api/journey/sdk-hooks.yaml books.yaml
miniperf compile books.yaml
miniperf run books.yaml --frozen --trust-tools --json
```

Expect one completed iteration with both assertions passing. Replacing the installed entry file or package manifest invalidates the lock. Keep your package manager lock and review the whole installed dependency tree. An older import-only package may need a default export condition pointing to the same compiled ESM file so the compiler can resolve its entry.

Use `JourneyTool<Input, Output>` for editor feedback. The host passes arguments as the first parameter and `JourneyToolContext` as the second. Validate values at runtime, check `signal` before effects and narrow optional fields for each caller. A run hook can execute outside any virtual user. The SDK supplies types and does not sandbox local code.

## Subscribe to Journey events in Node

The reporter package from the [CSV reader example](read-your-format.md#import-a-csv-and-report-failed-samples) also contributes `hooks`. Install it as shown there. Pass the installed package name in `plugins` to `runJourney` to subscribe. This runs the package’s event handlers in addition to the YAML loop hook. Save the following as `hooks.mjs` next to the compiled `books.yaml`.

```js
import { runJourney } from '@maxoperf/miniperf';
import { randomUUID } from 'node:crypto';

const result = await runJourney('books.yaml', {
  signal: AbortSignal.timeout(10000),
  directory: '.miniperf/results/' + randomUUID(),
  plugins: ['local-latency-reporter'],
  frozen: true,
  trustTools: true
});
console.log(result.completed, result.failed);
```

For this local run only, allow the unsigned reporter package. The separate `trustTools` option authorizes the named Journey functions.

```sh
MINIPERF_ALLOW_UNSIGNED_PLUGINS=1 node hooks.mjs
```

Expect `Hook afterRun`, `Hook teardown` and `1 0`. Remove the `plugins` line and the two hook messages disappear. To observe compilation, pass `plugins` to `compileJourney`. Subscribe only to the [events](https://miniperf.io/library/ref-journey.html#plugin-hook-events) you need and make cleanup safe to repeat. Managed workers refuse these plugin hooks.

## Use the Node API

Run `node sdk.mjs` from `examples/api/journey` with the [library server](../../examples/api/journey/server.mjs) running. The [complete example](../../examples/api/journey/sdk.mjs) imports the same planning, compilation and execution functions used by the CLI. Keep the abort signal alive for the entire run. The sample callback receives measurements as users execute. The returned report identifies the results directory. A failed operation can reject the promise, so collect results in a finally block when debugging failures.
