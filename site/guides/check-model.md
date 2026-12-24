# Check a model and estimate its cost
<!-- navigation {"group":"ai"} -->

Test a model with synthetic requests before a project depends on it. Then estimate how many requests a compile needs and what they cost.

## Check a model before sharing a project

Use `ai discover` to find an installed agent. Use `ai probe` to check one capability with generated data. The default preview stays offline. The `--send` flag authorizes inference, which can incur charges. The probe does not load a journey, open a page or run project tools. An installed agent uses its own credentials and service configuration. The turn limits below count MiniPerf requests to the adapter. An agent may make additional internal requests.

Replace MODEL with a model your local server serves. Inspect the preview before repeating the command with `--send`.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check vision --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check vision --json --send
```

| Check | Maximum turns | What earns a pass |
| --- | ---: | --- |
| `compile` | 1 | Return one click with the exact generated selector. The click is never executed. |
| `streaming` | 1 | Return the same click over a complete Chat Completions event stream. |
| `vision` | 2 | Distinguish two generated red and blue tiles in random order and return each decision with its observation ID. |
| `tools` | 2 | Ask the host for a synthetic selector and use the exact returned value. No MCP connection is required. |
| `runtime-tools` | 4 | Request a fresh reference color for each of two identical images. Pass one and fail the other based on the returned color. |
| `parallel` | 2 | Answer two simultaneous compile requests with their own selectors. A provider may queue them internally. |
| `auth` | 2 | Accept your credential. HTTP providers with a bound credential then receive a random invalid one. |
| `cancel` | 1 | Stop a request half a second after dispatch. |

For HTTP models, preview a streaming probe and then run it against your local server.

The file [`miniperf.yaml`](../../examples/api/journey/miniperf.yaml):

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json --send
miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model MODEL --stream
miniperf compile miniperf.yaml
```

With a shared HTTP provider use `--stream`. With separate providers add `--compile-stream` or `--runtime-stream` to the corresponding settings. The SDK option is `stream: true` on the provider. MiniPerf collects the response until it receives both a successful stop and `[DONE]` before using any actions or tool requests. A truncated stream fails without a second request. Installed agents and free MaxoPerf evaluation use their own transports. Use `--progress` to follow the test itself.

An `auth` result with `credentialRequired: false` means the endpoint also accepted the invalid credential. A `cancel` result of `not_observed` means the reply arrived first, so cancellation is unverified. A passed cancel confirms that MiniPerf stopped waiting and closed the connection or ended the agent process tree. The provider may still finish and bill the request.

If a gateway expects the key in its own header, add `--api-key-header NAME` next to `--api-key-env`. MiniPerf sends the variable's value verbatim in that header and omits bearer authorization. Include any scheme prefix in the value. Separate roles use `--compile-api-key-header` and `--runtime-api-key-header`.

```sh
miniperf ai use byo --endpoint https://gateway.example.com/v1 --model MODEL \
  --api-key-env GATEWAY_KEY --api-key-header api-key
miniperf compile
```

To call the Anthropic Messages API directly, run `miniperf ai use anthropic --model MODEL`. MiniPerf sends the key in `x-api-key`. A gateway can use `--api-key-header` and `--endpoint` as above. Streaming is not available for this provider.

```sh
miniperf ai probe --provider anthropic --model MODEL --api-key-env ANTHROPIC_API_KEY --check compile --json
```

## Estimate requests and cost

Every probe result carries an `estimate` with its request limit, concurrency and reply size limit. `miniperf doctor` adds one for a project with runtime AI steps, based on the planned users, iterations and follow-up decisions. Compilation requests are extra, and a duration or unbounded loop has no request limit. MiniPerf ships no price list. Pass your own price per request to get an upper bound in USD.

```sh
miniperf ai use codex
miniperf doctor miniperf.yaml --cost-per-request 0.01
```

Installed agents run at most four processes at once. Doctor warns when a project has more concurrent users.

For an installed CLI, try `miniperf ai probe --provider codex --check compile`. For a compatible HTTPS gateway, use `--provider byo --endpoint URL --model MODEL --api-key-env MY_KEY`. Supply the variable name only. The output omits the credential, endpoint and raw reply. A failed check exits with code 1. An installed agent reports `unauthorized` or `rate_limited` when its failure output says so. Sign in again with the agent's own login command. Check the account and credential for `unauthorized`, capacity for `rate_limited` and the selected role for `unsupported_operation`. If `tools` or `runtime-tools` returns `invalid_response` and `toolCalled: false`, the model failed to request a usable host tool. Test a different model before relying on its tool use. The CLI never switches providers automatically.

For Codex, MiniPerf starts a fresh read-only session for each turn and asks the CLI to disable shell execution, file image lookup, web search, additional agents and goal updates. The visual evaluator attaches the masked image directly. Tool requests travel through MiniPerf so the same project grants apply during compilation and runtime. Use a trusted CLI installation. Your installed version controls which built-in tools are available.

For Claude Code, MiniPerf requests restricted mode, disables built-in tools and slash commands, and uses strict MCP configuration. With an API key the CLI runs in bare mode. Without one, the CLI handles sign-in. Visual requests use streaming JSON in both directions. MiniPerf accepts a single successful result and ignores intermediate assistant messages.

To check a configured adapter, review the probe before sending a request. Use `--send` only with authorization for provider usage.

```sh
miniperf ai probe --provider codex --check compile --json
miniperf ai probe --provider claude --check vision --json
```

Agents should inspect `status`, require `passed` for the intended capability and keep `preview` separate from success. A pass applies to that request and configuration. It cannot certify sustained throughput, the user's MCP service or the correctness of a real test. Get authorization for each paid or external check.

```js
import {probeJourneyProvider} from '@maxoperf/miniperf';

const config = {
  provider: 'local',
  endpoint: 'http://127.0.0.1:8080/v1',
  model: 'MODEL',
  signal: AbortSignal.timeout(30000)
};
const preview = await probeJourneyProvider(config, 'compile');
console.log(preview.data, preview.maxTurns);
if (process.env.ALLOW_PROBE === 'yes') {
  const result = await probeJourneyProvider(config, 'compile', true);
  if (result.status !== 'passed') throw Error(result.status);
}
```
