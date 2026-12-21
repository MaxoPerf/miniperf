# CLI reference (additions)

## `miniperf bench`

Repository checkout only. See [bench.md](bench.md) for the summary schema and regression rules.

| command | flags |
| --- | --- |
| `miniperf bench run` | `--suite browser,api,load,runtime-ai` (default all), `--out DIR` (required), `--repeats N` (default 5), `--pricing FILE` |
| `miniperf bench compare` | `--base FILE` and `--head FILE` (required), `--max-regression PERCENT` (default 20); exit 0 no regression, 1 regression |
