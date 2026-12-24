# Keep secrets out of a project
<!-- navigation {"group":"data"} -->

Store a token on your machine or in a MaxoPerf workspace, and use its name in YAML. The value never appears in the project, the lock or the results.

## Store local secrets

You can also use your secret manager to supply an environment variable to the run process and pass `--secret NAME` for each approved name. Keep the values out of the command line.

MiniPerf finds every `${secret.NAME}` in the project and its frozen lock, so a local run never needs `--secret` to name them. For each name it uses the first value found, in this order:

1. `--secret NAME`, which reads the environment variable of that name.
2. `.miniperf/secrets.env` beside the project, one `NAME=value` per line. Add this file to `.gitignore`.
3. The user store managed with `miniperf secret set NAME --for FILE`, only for a project it allows (see below).
4. A hidden prompt on a terminal, which offers to save the value. If an environment variable `NAME` exists and does not look like another system's credential, the prompt first asks `Use $NAME from the environment? [y/N]`. Without a terminal the run stops with `Missing secret NAME. Run: miniperf secret set NAME --for FILE`.

A project file is untrusted input, so MiniPerf never reads the environment for a name the project mentions unless you pass `--secret NAME` or answer yes at the prompt. The prompt offer skips names that usually hold other credentials: `AWS_*`, `GITHUB_*`, `GH_*`, `NPM_*`, `SSH_*`, `GOOGLE_*`, `AZURE_*`, `ANTHROPIC_*`, `OPENAI_*`, `MAXOPERF_*`, `MINIPERF_*` and common vendor token names. `miniperf doctor` also reads only the stores, never the environment.

Use an unused name and an existing project file. Setting a name replaces its value and access list. Run the following commands separately from the directory containing `examples/`. Enter a disposable value at the hidden prompt. Check that the name lists only the sign-in file, then remove the test value.

The file [`sign-in.yaml`](../../examples/api/journey/sign-in.yaml):

<!-- file: examples/api/journey/sign-in.yaml -->
```yaml
# Sign in and out of an existing account
version: 1
scenarios:
  sign-in:
    steps:
      - go: https://demo.maxoperf.com/login
      - ai: "Type ${secret.SHOPPER_EMAIL} into #login-email"
      - ai: "Type ${secret.SHOPPER_PASSWORD} into #login-password"
      - ai: Click button "Sign in"
      - ai:
          instruction: Check Logout is visible
          directives: [{file: maxomart-shop.md}]
      - ai:
          instruction: Click Logout
          directives: [{file: maxomart-shop.md}]
```

```bash
miniperf secret set SHOPPER_PASSWORD --for examples/api/journey/sign-in.yaml
miniperf secret list
miniperf secret rm SHOPPER_PASSWORD
```

A cloned project can name any secret, so the user store records which projects may use each name, by the real path of the project file, in `secret-projects.json` beside `secrets.json`. `secret set NAME` allows the project in the current directory (`miniperf.yaml`) by default. If that file is missing, omitting `--for` allows every project. Repeat `--for FILE` in the same command to allow several trusted files. The `--any-project` flag overrides those limits. For a project outside the allowed list, MiniPerf asks `Project PATH wants NAME. Allow? [y/N]` on a terminal and remembers a yes. Without a terminal the run fails with `Missing secret NAME for this project. Run: miniperf secret set NAME --for PROJECT`. `.miniperf/secrets.env` is implicitly allowed for the project beside it only, and `--secret` is unchanged. Entries stored before project lists existed stay usable by any project, and `secret list` says so once. An invalid `secrets.json` stops with `Secret store PATH is not valid JSON. Fix or delete it.`, and `miniperf doctor` reports it as a check error. A relative or empty `XDG_CONFIG_HOME` is ignored.

`secret set` writes `$XDG_CONFIG_HOME/miniperf/secrets.json` (default `~/.config/miniperf`) with mode 0600. Values never appear in output, locks or results. Managed assignments, public bindings and tunnels ignore all of this and use only their reviewed bindings.

## Send a token to a local MCP server

A frozen journey that [reads fixed MCP resources](bind-project.md#register-workspace-tunnels) can reach a server that requires a bearer token, such as a capability published with [`miniperf connect`](../../docs/connect.md). Store the token as a workspace secret. Add its ID to the tunnel reference:

```json
{"stock": {"id": "tun-0123456789", "origin": "https://stock.example.com", "tokenSecretId": "sec-0123456789"}}
```

The alias must be usable as a secret name (letters, digits and underscores, not starting with a digit), and `--resource-sha256` is required. Registration shows the secret ID for approval. Each worker retrieves the current value when it starts and sends it only as the `Authorization` header to that alias. The value never appears in the project, the review file, the environment or the results. Do not declare secret bindings in the same project. A wrong, deleted or revoked token fails the run. This requires matching MaxoPerf server and worker releases.
