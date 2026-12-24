# Reach a private service with a tunnel

A local binding can point straight at a service on your laptop. A workspace tunnel gives managed workers an HTTPS route to that service. The journey keeps the same alias, `library`, in both cases.

Use the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html), Chrome and Bash. The cloud steps require a compatible MaxoPerf deployment, editor access to the project and permission to run the test. For a service that must stay off the public internet, run locally or use an approved private network. A reverse tunnel creates a public HTTPS endpoint. Configure access controls before connecting it.

## Run locally with no public endpoint

Start the [library fixture](../../examples/api/journey/server.mjs) from the MiniPerf checkout.

```bash
node examples/api/journey/server.mjs
```

Open another terminal at the checkout root. The [browser journey](../../examples/api/journey/tunnel.yaml) navigates to `${tunnel.library}/record`, clicks the reserve button and checks that the status reads **Reserved**. Live compilation clicks the button too. Use disposable data.

```bash
set -euo pipefail
mkdir library
cp examples/api/journey/tunnel.yaml library/tunnel.yaml
export LIBRARY=http://127.0.0.1:41417
miniperf plan library/tunnel.yaml --explain
miniperf compile library/tunnel.yaml --live --tunnel library=LIBRARY
miniperf run library/tunnel.yaml --frozen --tunnel library=LIBRARY --json
miniperf project pack library/tunnel.yaml --json
```

Expect one completed iteration, zero failures and two packed files, `tunnel.yaml` and `tunnel.lock.yaml`. The argument after `=` is the environment variable **name**. MiniPerf resolves the origin at execution time. It opens no listener. Keep paths in YAML, use HTTPS away from loopback and supply exactly the aliases the plan lists.

For a service you already reach through an approved HTTPS endpoint, set `LIBRARY` to that origin and repeat the frozen run. Review the destination before sending traffic. The same alias works in an HTTP journey.

```yaml
# The alias stays in YAML. Supply the actual URL at the execution boundary.
version: 1
scenarios:
  browse:
    steps:
      - request:
          method: GET
          url: "${tunnel.library}/record"
          followRedirects: false
          status: 200
```

## Connect an existing workspace tunnel

In MaxoPerf, create a named tunnel in the project's workspace. Record its ID and assigned HTTPS origin. Apply access controls suitable for the managed workers. Expose only a dedicated test service. Every route on the forwarded port can receive requests.

In a third terminal on the fixture host, set `MAXOPERF_TUNNEL_TOKEN` to its client token through a secret manager. Set `TUNNEL_NAME` to the assigned name. The guard prevents an accidental guest session. For a custom gateway set `MAXOPERF_TUNNEL_SERVER` to its approved host and port.

```bash
: "${MAXOPERF_TUNNEL_TOKEN:?Set the workspace tunnel client token}"
npx @maxoperf/tunnel http 41417 --local-host 127.0.0.1 --name "${TUNNEL_NAME:?Set the tunnel name}"
```

Wait for the online message. Match the printed URL to the workspace entry. The server assigns the URL. Keep the client running until the test finishes. Never put the client token in the YAML, review file or command arguments.

For a disposable demo safe for anyone to reach, MiniPerf also supports `--expose library=41417` in place of `--tunnel library=LIBRARY` on a local run with `@maxoperf/tunnel` installed beside the runner. This opens a temporary public guest endpoint. A browser warning can interrupt automation. Managed registration requires an active workspace tunnel.

## Bind the tunnel at registration

In the second terminal, save `library.tunnels.json` beside the `library/` directory. Replace both values with those of your workspace tunnel.

```json
{"library":{"id":"tun-0123456789","origin":"https://myapp.maxoperf-tunnel.com"}}
```

Use the exact HTTPS origin without a trailing slash, path, query, credentials or fragment. Supply 1 to 32 unique aliases. Use a letter or underscore first, then letters, digits, underscores or dashes, up to 63 characters. The names `__proto__`, `prototype` and `constructor` are reserved.

Set `MAXOPERF_ORIGIN` to your HTTPS API origin, `MAXOPERF_ACCOUNT_ID` and `MAXOPERF_PROJECT_ID` to the destination IDs and `MAXOPERF_TOKEN` to your bearer token. This is separate from the tunnel client token. Set `REVISION` to the full hash from the pack command.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$MAXOPERF_ACCOUNT_ID"
        --project "$MAXOPERF_PROJECT_ID" --name library --token-env MAXOPERF_TOKEN)
miniperf cloud push library/tunnel.yaml "${target[@]}" --json
```

Check the files, revision and destination. Use the next command only for a new entry with `base: new`. For an existing entry, review the diff and replace `--base new` with `--base "$BASE" --base-sequence "$SEQUENCE"` from the push preview. Choose an available region and a new registration key.

```bash
miniperf cloud push library/tunnel.yaml "${target[@]}" --apply --revision "$REVISION" --base new
save=(cloud register "${target[@]}" --revision "$REVISION" --region us-east-1
      --workers 1 --seconds 600 --key save-library-001 --output library.review.json
      --tunnel-refs library.tunnels.json)
miniperf "${save[@]}" --json
```

Verify the alias, tunnel ID, origin, placement and duration. Save the private review file and preview a launch with a separate key.

```bash
miniperf "${save[@]}" --apply
launch=(cloud run library.review.json "${target[@]}" --key run-library-001)
miniperf "${launch[@]}" --json
```

Review the destination and billable usage. The tunnel grants no permission to share AI evidence. If your own journey uses runtime AI, separately approve the exact origin and decision budget at registration. This example uses a compiled click.

**The first command below starts billable traffic.** Set `CONFIRM` to the approved launch preview's `confirm` digest. Keep the original key for status checks.

```bash
miniperf "${launch[@]}" --apply --authorize-load --confirm "$CONFIRM" --json
miniperf cloud status library.review.json "${target[@]}" --key run-library-001 --json
```

After the run reaches a terminal state, stop the tunnel client and the fixture with Ctrl+C. Disable or delete the workspace tunnel if you no longer need it.

## Diagnose connectivity

- **Missing or unused binding.** Check the case of the alias in `plan --explain`. For local replay, export the variable in the shell that runs MiniPerf.
- **Offline tunnel.** Verify that the client can reach the local service and its gateway. Registration can succeed before the client connects. Launch and worker setup require an online client.
- **Origin or workspace mismatch.** Verify both fields against the same active workspace entry. A changed mapping requires a fresh registration and launch preview.
- **Dropped connection.** Check the original run ID and receipt first. The client can reconnect without replaying in-flight requests. Starting with a new key can duplicate work.
- **Load plan rejected.** Managed tunnel references work with HTTP, browser and mixed journeys. The portable JMeter, k6 and Locust load format needs a directly reachable target.

## Reach a local application through a named tunnel

For a managed run, [register an active workspace tunnel](bind-project.md#register-workspace-tunnels). The following commands configure local execution.

Use `${tunnel.library}` wherever a journey needs the library origin. The [example](../../examples/api/journey/tunnel.yaml) clicks Reserve and checks the result. Keep the fixture running in one terminal and try this from the checkout root in another.

The file [`tunnel.yaml`](../../examples/api/journey/tunnel.yaml):

<!-- file: examples/api/journey/tunnel.yaml -->
```yaml
# Bind a browser destination by tunnel name
# The go step appends /record to the library tunnel binding. The instruction names
# #reserve and the final text check looks for Reserved.
version: 1
name: Library through a named tunnel
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: "${tunnel.library}/record"
      - ai: "Click #reserve"
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
```

```sh
export LIBRARY=http://127.0.0.1:41417
miniperf plan examples/api/journey/tunnel.yaml --explain
miniperf compile examples/api/journey/tunnel.yaml --live --tunnel library=LIBRARY
miniperf run examples/api/journey/tunnel.yaml --frozen --tunnel library=LIBRARY --json
```

Check for one completed iteration. Live compilation also clicks the button, so use disposable data. Planning lists required names without connecting. The selected profile and flows determine which names you need. Supply each once. Replace the environment value with an existing HTTPS tunnel origin to use a remote endpoint. Omit paths, credentials and query strings. Only loopback allows HTTP. You own the lifetime of an existing endpoint.

**Public exposure requires an explicit choice.** With `@maxoperf/tunnel` installed alongside MiniPerf, replacing `--tunnel library=LIBRARY` with `--expose library=41417` makes the whole local HTTP service publicly accessible through a temporary guest tunnel. Only use this for disposable services safe for public access. A guest warning page can interrupt browser automation. Use a configured authenticated tunnel for unattended browser runs. Managed assignments reject local port exposure.

For a token-backed session in Node, install both packages and supply a fresh handle per invocation. Keep the token outside the project.

```js
import tunnel from '@maxoperf/tunnel';
import {runJourney} from '@maxoperf/miniperf';

const token = process.env.LIBRARY_TUNNEL_TOKEN;
if (!token) throw Error('Set LIBRARY_TUNNEL_TOKEN');
const library = () => tunnel.runTunnelClient({
  host: '127.0.0.1', port: 41417, server: 'app.maxoperf.com:443',
  token, maxReconnects: 0
});
await runJourney('examples/api/journey/tunnel.yaml', {
  frozen: true, tunnels: {library}, signal: AbortSignal.timeout(60000),
  directory: 'library-results'
});
```

The SDK waits up to 20 seconds for each handle, then shares its origin across the invocation. It closes acquired handles on exit, including partial startup failure. If a session disconnects, execution stops. Check the target for partial writes before starting a new run. Review logs, traces and screenshots for resolved origins before sharing artifacts. Cloud operators must provide their own bindings. Uploading YAML does not forward a port.
