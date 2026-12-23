# CLI reference (additions)

## `miniperf inspect`

```sh
miniperf inspect [DIR] [--plain] [--tier=transaction|step|request] [--filter=all|passed|failed_error_code|failed_assertion] [--show-evidence]
miniperf inspect [DIR] --compare [DIR]
miniperf inspect [DIR] --html FILE [--force]
```

Without `DIR`, it opens the local run with saved results that ended last from the current folder (`.miniperf/last-run`) and exits 2 when there is none. `--compare` and `--html` are described in [why did my run fail](result-diagnosis.md#why-did-my-run-fail). Use one of them at a time.

## `miniperf bench`

Repository checkout only. See [bench.md](bench.md) for the summary schema and regression rules.

| command | flags |
| --- | --- |
| `miniperf bench run` | `--suite browser,api,load,runtime-ai` (default all), `--out DIR` (required), `--repeats N` (default 5), `--pricing FILE` |
| `miniperf bench compare` | `--base FILE` and `--head FILE` (required), `--max-regression PERCENT` (default 20); exit 0 no regression, 1 regression |
