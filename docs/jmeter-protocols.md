# MQTT and terminal sessions with JMeter

JMeter plugins add protocols that a journey does not speak. The settings for gRPC are in [JMeter gRPC settings](jmeter-grpc.md).

## MQTT with JMeter

A generated JMeter scenario can select `protocol: mqtt`. Its first MQTT sampler downloads the checksum-pinned XMeter 2.0.2 plugin into the normal tool cache during plan preparation. A prewarmed cache also works with `modules.jmeter.downloads-disabled: true`. An authored JMX can select the same plugin with `modules.jmeter.plugins: [mqtt-xmeter=2.0.2]`.

```yaml
execution:
  - executor: jmeter
    scenario: messages
scenarios:
  messages:
    protocol: mqtt
    requests:
      - {cmd: connect, addr: 127.0.0.1}
      - {cmd: publish, topic: readings, message: sample}
      - {cmd: subscribe, topic: commands, time: 2s, min-count: 1}
      - {cmd: disconnect}
```

The generated connection uses MQTT 3.1 over TCP port 1883 and a clean session. Publish and subscribe use QoS 0. Published payloads include the plugin’s timestamp prefix and are sent with retain disabled. A subscriber needs a retained broker message or a concurrent publisher. The generator truncates `time` to whole seconds before emitting the receive window in milliseconds. Each command defaults to its command name as the sample label. A positive integer `min-count` fails the subscriber result when its native received count is below the requested minimum.

A command supplies one transaction and its native elapsed time. The plugin can report zero elapsed milliseconds for a timed subscription. The native result code 200 can accompany a failed message-count check. The live reader uses the authored minimum and the native result message to recognize that check. Raw JTL preserves the plugin’s original verdict, timing and code. MQTT messages have no HTTP request or response body fields. [XMeter plugin](https://github.com/emqx/mqtt-jmeter)

## JMeter terminal sessions

Use the installed MiniPerf CLI and Java to run a local RTE session. MiniPerf stages the SHA-256 verified bzm-rte 3.3.1 sampler and its four dependencies. Register the RTE handler explicitly even when the plugin is cached.

For a synthetic VT420 session, start this loopback server in one terminal. It displays `READY` and answers ENTER with `ACCEPTED`.

```sh
node -e "require('node:net').createServer(s => {
  s.write('READY\r\n')
  s.on('data', b => { if (b.includes(13)) s.write('ACCEPTED\r\n') })
}).listen(2323, '127.0.0.1')"
```

Save this as `terminal.yaml`.

<!-- file: terminal.yaml -->
```yaml
modules:
  jmeter:
    protocolHandlers: {rte: rte} # Required for generated terminal requests.
execution:
  - executor: jmeter
    scenario: terminal
    concurrency: 1
    iterations: 1
scenarios:
  terminal:
    protocol: rte
    rteServer: 127.0.0.1:2323
    rteProtocol: VT420
    rteConfig:
      ssl: NONE # Explicit plaintext for this loopback fixture only.
      terminalType: VT420-7
      connectionTimeout: 4s
    requests:
      - label: Open
        rteAction: CONNECT
        waitFor: {text: {regex: READY, timeout: 2s}}
      - label: Enter
        rteAction: SEND_INPUT
        attentionKey: ENTER # Omit fields when sending only ENTER.
        waitFor: {text: {regex: ACCEPTED, timeout: 2s}}
      - {label: Close, rteAction: DISCONNECT}
```

Run in a second terminal and check for three successful samples, one per action.

```sh
miniperf -n -o settings.artifactsDir=terminal-out terminal.yaml
miniperf inspect terminal-out --plain
```

To test a timeout, change `ACCEPTED` to `ABSENT` in the YAML and use a new output directory. Look for a failed Enter sample. Stop the server with Ctrl+C.

For TN3270 and TN5250, use a matching local emulator. The simple server above handles VT420 only. These are the synthetic profiles in the MiniPerf source checkout.

| `rteProtocol` | `rteConfig.terminalType` | Fixture under `test/fixtures/` |
| --- | --- | --- |
| `VT420` | `VT420-7` | `jmeter-rte.mjs` |
| `TN3270` | `IBM-3278-M2` | `tn3270.mjs` |
| `TN5250` | `IBM-3179-2` | `tn5250.mjs` |

From the checkout root, start one fixture in place of the simple server. For TN5250, change the filename to `tn5250.mjs`.

```sh
node --input-type=module -e "import {terminalFixture} from './test/fixtures/tn3270.mjs'
const server = await terminalFixture()
console.log('127.0.0.1:' + server.port)"
```

Copy the printed address to `rteServer`, set both profile values from the table and rerun with a fresh output directory. Both fixtures support the same `READY` and `ACCEPTED` checks. Stop each fixture with Ctrl+C. These checks cover synthetic screens on loopback. For another endpoint, verify its transport and terminal model and adapt the waits to its actual screens. Always specify `ssl`. Keep credentials out of terminal logs.

The equivalent kebab-case keys such as `rte-config`, `terminal-type` and `attention-key` remain valid. Pick one spelling per key. Existing `fields: []` works for ENTER. For an offline installation check, use a separate local file with `modules.jmeter.plugins: [bzm-rte=3.3.1]` and select `jmeter` in the install-checker service to verify all five cached files.

**Review a portable session.** Restore the `ACCEPTED` wait and keep the handler registration exactly as shown. Run the first command and substitute its full revision digest for `REVISION` in the next two. Use a fresh output filename.

```sh
miniperf project pack terminal.yaml --json
miniperf project pack terminal.yaml --revision REVISION --output terminal.json
miniperf project inspect terminal.json --revision REVISION --frozen --workers 1 --json
```

Look for `plan.jmeterRte: true`, one user and one iteration. These commands do not connect to the terminal. The archive contains the YAML. The local server and plugin files stay outside it. Before [managed registration](#package-a-jmeter-terminal-session), select an authorized destination reachable by the worker, check the transport and repeat the review. Disable failed-exchange capture.

## Package a JMeter terminal session

Use the [terminal example](#jmeter-terminal-sessions) for a one-user, one-iteration session. All three synthetic profiles can use the same portable request sequence. Choose the protocol and terminal model together.

| `rteProtocol` | `rteConfig.terminalType` |
| --- | --- |
| `VT420` | `VT420-7` |
| `TN3270` | `IBM-3278-M2` |
| `TN5250` | `IBM-3179-2` |

Keep exactly three root keys for this example. Alongside `execution` and `scenarios`, include this handler registration.

```yaml
modules:
  jmeter:
    protocolHandlers: {rte: rte} # The only portable module setting.
```

You can spell the key `protocol-handlers` instead. Keep binary paths, plugin lists and installation checks in separate local settings.

- Set `executor: jmeter`, a scenario name and fixed positive integer `concurrency` and `iterations`. Use `protocol: rte` in that scenario.
- Give `rteServer` a literal hostname or IPv4 address and port. Include only `ssl`, `terminalType` and an optional `connectionTimeout` in `rteConfig`. Choose `TLS` for a compatible encrypted endpoint or `NONE` for a plaintext fixture. Keep every value static and public.
- Start with `CONNECT`, send one or more `SEND_INPUT` actions with `attentionKey: ENTER` and finish with `DISCONNECT`. Label each action. Omit `fields` or pass `[]`. On CONNECT or SEND_INPUT, use `waitFor: {text: {regex: READY, timeout: 2s}}` for an optional screen check. Use simple literal text and include a timeout with each wait.
- Leave out dynamic placeholders, credentials, text entry, custom samplers, extractors and control flow. Keep failed-exchange capture off.

Follow the [pack and frozen inspection commands](#jmeter-terminal-sessions). Check the revision, `plan.jmeterRte: true`, worker split and planned users before sharing. A successful local inspection confirms the archive shape. It cannot verify server reachability or worker support.

For [project exchange](../site/guides/exchange.md#exchange-projects-with-maxoperf), replace loopback with a reachable authorized target, rerun locally, then repack and inspect the new revision. Upload `terminal.yaml` under a fresh project entry name. Use a MaxoPerf release and worker image certified for this terminal profile. At [registration](../site/guides/launch.md#register-and-launch-a-managed-revision), select `--workers 1` for this example. Omit runtime AI, project tools, public environment bindings, workspace secrets and tunnels. Review the saved test and obtain separate launch approval before sending traffic.
