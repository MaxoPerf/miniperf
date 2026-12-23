# Review changes from an editor agent
<!-- navigation {"short":"Review changes from an editor agent","group":"agents","destination":"Integrations"} -->

Connect your editor with limited access. Review the proposed change against the on-disk revision before granting writes.

## Connect an editor agent

Launch `miniperf mcp --workspace /absolute/path/to/project` as a stdio server. Start with `project_validate` and a relative path. Call `journey_compile` with `{"path":"miniperf.yaml","frozen":true}` to check a lock offline. Omit frozen to preview deterministic compilation. Neither call executes the test.

For edits to an existing file, use `project_preview` with the path and proposed content. Review the diff. Applying requires a server started with `--allow-writes`, the original content proposal, preview ID, base digest, explicit confirmation and client approval. A changed flow invalidates the preview. Use fresh previews after edits. For a local HTTP fixture, start the server with `--workspace /absolute/path/to/project --allow-local-run http://127.0.0.1:41417`. Try this project with the library server.

```yaml
# part of a file
scenarios:
  check:
    steps:
      - request: {url: http://127.0.0.1:41417/record, status: 200}
      - request: {url: http://127.0.0.1:41417/api/books, status: 200}
```

Call `journey_debug` with `{"schemaVersion":"1.0.0","path":"check.yaml"}`. Review the exact requests in the approval prompt. The second request should fail because it lacks the required reader header. Change its expected status to 401 to test access denial, then run again. The report lists each attempt in order with its outcome and elapsed milliseconds. It excludes response bodies.

For API extraction and Chrome actions in the same session, [step through a mixed journey](../../docs/assistants.md#step-through-a-mixed-journey). This uses a separate permission and an offline browser.

The debug command accepts one scenario with up to ten literal GET attempts to the configured origin, including [retries](protocols.md#retry-a-busy-http-endpoint). Review `maxRequests` and each retry policy before accepting. It disables redirects and cookies, caps each response at 1 MiB and allows 15 seconds for execution. To evaluate the status and masked body with a local model, use [the separately approved HTTP assertion tool](../../docs/assistants.md#check-a-local-api-response-with-a-model). For custom headers or project tools, use the CLI or Node API. The MCP run operator has a separate local workload contract.

## Keep edits reviewable

An editor can work directly with the YAML string using the package exports below. This example changes a scalar in memory. Preview the diff and validate the result before saving.

```js
import {inspectJourney, editJourney} from '@maxoperf/miniperf';

const source = 'scenarios: {demo: {steps: [{go: "https://example.test/"}]}} # keep\n';
const view = inspectJourney(source, 'demo.yaml');
const step = view.steps[0];
if (step && !step.readOnly) {
  const next = editJourney(source, [
    {path: [...step.path, 'go'], value: 'https://example.test/cart'}
  ]);
  console.log(next);
}
```

Source inspection returns step locations and read-only flags. An empty draft can be edited before it has executable steps. Scalar edits preserve surrounding text. Use a text editor for structural changes or unsupported constructs.

### Change a named flow without losing comments

For a line such as `- Use Cart # customer path`, pass the step's own path to `editJourney`. For `- ai: Use Cart`, append `'ai'` to that path. The [SDK example](../../examples/api/journey/edit-flow.mjs) changes one call from Cart to Checkout, checks the surrounding text byte for byte and confirms both resolved AI steps came from the new flow. Run `node examples/api/journey/edit-flow.mjs` in a built checkout. It writes only a temporary project and makes no requests.

If a mapping contains two actions, `miniperf plan` reports both locations. For example, a diagnostic like `flow.yaml:3:5 request conflicts with use at 2:5` points to the second key first. Move the request to a separate list item. These checks also cover nested branches, loops and imported flows. Request bodies and tool arguments can still contain keys named after actions.

To create a file through MCP, start the server with `--allow-writes` and call `project_create` with a filename such as `demo.yaml` and the proposed YAML in `content`. Review the proposal before accepting the client prompt. Creation only accepts new YAML files at the workspace root. It cannot replace an existing project or lock.

## Configure an offline YAML editor

Run `miniperf lsp` as your editor's language server for diagnostics, completion, go to definition, references and rename. `miniperf check` reports the same problems in a terminal or CI job, plus dataset-capacity failures the language server does not. See [editor support and authoring commands](../../docs/editor.md). The schema comment below also works with a general YAML language server.

Run this once from your project directory with the installed MiniPerf CLI. Commit the result alongside your journey so editors and agents can validate the same version without network access.

```sh
miniperf project schema > journey.schema.json
```

Put this comment at the top of a project next to the schema. Editors that use the YAML language server will offer completions and flag structural mistakes as you type.

```yaml
# yaml-language-server: $schema=./journey.schema.json
version: 1
scenarios:
  stock:
    steps:
      - request: 'http://127.0.0.1:8080/stock'
```

For a local npm installation you can point the comment directly at `./node_modules/@maxoperf/miniperf/schemas/journey-v1.schema.json`. If you copied the schema, regenerate it and review the diff when upgrading MiniPerf.

For HTTP journeys, project and scenario `headers` each accept a mapping or a single reference such as `headers: "${config.defaultHeaders}"`. The reference must resolve to a mapping. Scenario headers override matching project headers regardless of case. If your editor flags the reference, refresh the project schema to 1.17.0 or later. Keep `version: 1` in your YAML.

To check the same document from a Node.js script, install `yaml` alongside MiniPerf and save this as `validate.mjs`. Run `node validate.mjs stock.yaml`.

```js
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { inferVersion, validate } from '@maxoperf/miniperf/schemas';

const project = parse(readFileSync(process.argv[2], 'utf8'));
const id = 'journey-project';
const errors = validate(id, inferVersion(id, project), project);
for (const error of errors) console.error(error);
if (errors.length) process.exitCode = 1;
```

Try deleting `url` or putting `click` and `request` on the same step. Both fail before any traffic. The schema covers native project structure, including nested steps, tool sources, browser options and hooks. Separate flow files and legacy load configurations use different formats. Follow up with `miniperf plan stock.yaml --explain` to resolve project dependencies. A structural check cannot tell you whether the target is reachable, credentials work or a browser can find an element.

[MiniPerf operator reference](https://miniperf.io/library/ref-operator.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
