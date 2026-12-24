# Tutorial: from laptop to MaxoPerf

This guide takes one sample, [`examples/integrations/maxoperf-walkthrough/miniperf.yaml`](../examples/integrations/maxoperf-walkthrough/miniperf.yaml), through the whole path: write and check it locally, push it to a MaxoPerf project, bind a secret, launch it, steer and edit it in the console, pull a teammate's change, resolve a conflict and rerun. Steps marked **offline** run without a network and are verified by `examples/integrations/maxoperf-walkthrough/verify.test.mjs`. Steps marked **hosted** need your MaxoPerf project and are checked there on a PR preview; their command lines are checked against `miniperf cloud --help`.

Set these once. Keep the token out of YAML and shell history.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" --name shop --token-env MAXOPERF_TOKEN)
```

## 1. Check and review it locally (offline)

<!-- file: examples/integrations/maxoperf-walkthrough/miniperf.yaml -->
```yaml
# Run one project locally and in the cloud
# The same file runs on your machine and on MaxoPerf managed workers.
# The API key is a secret reference: pass it with --secret SHOP_API_KEY, never as a value in this file.
version: 1
scenarios:
  browse:
    steps:
      - request:
          url: https://example.com/
          method: GET
          status: 200
          headers:
            X-Api-Key: ${secret.SHOP_API_KEY}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```bash
miniperf check examples/integrations/maxoperf-walkthrough/miniperf.yaml
miniperf plan examples/integrations/maxoperf-walkthrough/miniperf.yaml
miniperf project pack examples/integrations/maxoperf-walkthrough/miniperf.yaml
```

`check` reports problems with line and column. `plan` lists the steps without sending traffic. `project pack` previews the files and the revision hash that a push would send. The sample names one secret, `SHOP_API_KEY`. Its value never appears in the project.

## The short path (hosted)

One command uploads, registers and starts after one approval. Set `MAXOPERF_API_KEY` and map the secret as in step 3.

```bash
miniperf cloud run examples/integrations/maxoperf-walkthrough/miniperf.yaml --region us-east-1 --seconds 600 --secret-refs secrets.json
```

This file has no duration, so `--seconds` limits the run. The limit covers the start of the machine too, which can take a few minutes.

The steps below do the same one at a time, for a team that reviews each of them.

## 2. Push the project (hosted)

```bash
miniperf cloud diff examples/integrations/maxoperf-walkthrough/miniperf.yaml "${target[@]}"
miniperf cloud push examples/integrations/maxoperf-walkthrough/miniperf.yaml "${target[@]}" --json
miniperf cloud push examples/integrations/maxoperf-walkthrough/miniperf.yaml "${target[@]}" --apply --revision REVISION --base new
```

Copy `REVISION` from the preview. Applying sends the files you reviewed and nothing else. Save the revision from the receipt; later steps refer to it.

## 3. Bind the secret and launch (hosted)

Create a workspace secret named for your target, then map the project's name to its ID in `secrets.json`: `{"SHOP_API_KEY": "SECRET_ID"}`. Register reviews the launch without sending load.

```bash
miniperf cloud register "${target[@]}" --revision REVISION --region us-east-1 --workers 1 --seconds 600 --key launch-1 --output review.json --secret-refs secrets.json
miniperf cloud run review.json "${target[@]}" --key launch-1
miniperf cloud run review.json "${target[@]}" --key launch-1 --apply --confirm SHA256 --authorize-load
miniperf cloud status review.json "${target[@]}" --key launch-1
```

Only the last `run` starts billable load. `--confirm` takes the hash the preview printed. A lost review file is recoverable with `miniperf cloud review --test ID`.

## 4. Steer the run (hosted)

While the run is active, change virtual users or stop it from the MaxoPerf console or with `cloud cancel`. Local runs use the controls in [Local workload controls](live-control.md). A cancel is a preview first.

```bash
miniperf cloud cancel review.json "${target[@]}" --key launch-1
miniperf cloud cancel review.json "${target[@]}" --key launch-1 --mode graceful --apply --confirm SHA256
```

## 5. Edit visually in the console (hosted)

Open the test in the MaxoPerf console and change a step, for example the expected status. The console saves a new project revision. It never edits your local files.

## 6. Pull, and resolve a conflict (hosted)

Pull the console's version into a fresh directory, never over your work.

```bash
miniperf cloud pull "${target[@]}"
miniperf cloud pull "${target[@]}" --apply --revision REVISION --output shop-from-console
```

Meanwhile you changed the local file too. Pushing from your old base stops, because the project head moved:

```bash
miniperf cloud push examples/integrations/maxoperf-walkthrough/miniperf.yaml "${target[@]}" --apply --revision LOCAL_REVISION --base OLD_BASE
```

The refusal is the conflict. Compare the two copies, merge by hand into your working file, preview again with the new head as `--base`, then apply. `miniperf cloud sync ... --direction pull` previews the same comparison. Repeating an unchanged push leaves the head alone.

## 7. Rerun (hosted)

Launch the merged revision with a fresh key, exactly as in step 3. To reproduce the earlier run, use `--at` with the saved revision:

```bash
miniperf cloud diff examples/integrations/maxoperf-walkthrough/miniperf.yaml "${target[@]}" --at REVISION
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --at REVISION
```

See [Exchange projects with MaxoPerf](../site/guides/exchange.md#exchange-projects-with-maxoperf) for every option and failure case.
