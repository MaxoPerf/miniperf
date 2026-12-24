# MiniPerf bench

`miniperf bench` runs a fixed public corpus (`examples/bench-corpus/<suite>/<case>/`) and writes a summary. It ships in the
repository checkout only (it needs the corpus and `scripts/api-engine-bench-lib.mjs`); an installed package prints an error.

```text
miniperf bench run --suite browser,api,load,runtime-ai --out DIR [--repeats N] [--pricing FILE]
miniperf bench compare --base baseline.json --head DIR/summary.json [--max-regression 20]
```

`--repeats` defaults to 5 (each case is compiled and replayed that many times; p95 is taken over the repeats).
`--suite` defaults to all four suites. A provider is discovered like `miniperf compile` does (environment, then `miniperf ai use`);
without one, scripted answers that ship with the corpus stand in, no model is called and `aiDecisions` is `null`.

| command | flags |
| --- | --- |
| `miniperf bench run` | `--suite browser,api,load,runtime-ai` (default all), `--out DIR` (required), `--repeats N` (default 5), `--pricing FILE` |
| `miniperf bench compare` | `--base FILE` and `--head FILE` (required), `--max-regression PERCENT` (default 20); exit 0 no regression, 1 regression |

## Corpus

Every case directory holds its fixture and `expected.json`. `corpusHash` is a hash over the selected suites' files, so a
changed corpus is visible in `summary.json`; compare numbers only when the hash matches. Nothing is excluded silently: a case
that cannot be judged on this machine is reported as `untested`, never dropped.

## Output

`summary.json` is `{meta, rows}`; `summary.md` is the same table for humans. `meta`: `corpusHash`, `generatedAt`, `args`.
One row per case:

| field | meaning |
| --- | --- |
| `suite`, `caseId` | row key (`suite/caseId`) |
| `corpusHash` | hash of the corpus this row ran against |
| `versions` | `miniperf`, `node`, `os` |
| `pass` | `true`, `false`, or `null` when untested |
| `compileSuccess` | the journey compiled |
| `deterministicReplay` | the frozen plan was identical on every repeat |
| `falsePass` | a negative case that wrongly passed |
| `aiDecisions` | `{total, matched}` vs. `expected.json`, or `null` with no provider |
| `costUsd` | token cost from the pricing table |
| `p95OverheadMs` | p95 overhead over the repeats |
| `rateRatio` | sustained rate of the engine vs. the baseline driver (load suite), else `null` |
| `notes` | semicolon-joined diagnostics (unknown pricing entry, engine failure, ...) |
| `untested` | `true` when the case could not be judged here |

### The untested convention

`untested: true` with `pass: null` means "could not run here" (runtime-ai without a provider, load without a configured native
engine). It is not a pass. Load engines are enabled by the same variables as `scripts/benchmark-api-engines.mjs`:
`MINIPERF_K6_PATH`, `MINIPERF_JMETER_PATH`, `MINIPERF_LOCUST_PATH`, `MINIPERF_GATLING_PROJECT`; `rateRatio` reuses that script's
shared helpers (`scripts/api-engine-bench-lib.mjs`).

### Pricing

`costUsd` uses built-in prices (`local/*` free, `openai/gpt-4o-mini` $0.15 in / $0.60 out per million tokens). Override or extend
with `--pricing FILE`, a JSON object `{"provider/model": {"inputPerM": n, "outputPerM": n}}` (`provider/*` wildcards allowed).
A provider/model with no entry costs 0 and says so in `notes`: a cost of 0 with a note means "unpriced", not "free".

## Compare

`compare` is a pure diff of two `summary.json` files: it runs nothing. Rows are matched by `suite/caseId`. Exit 1 and a table of
reasons when any of these hold, otherwise exit 0:

1. a case in `--base` is missing from `--head` (new cases in `head` are listed and allowed);
2. `pass` got worse: `true -> false` or `true -> null` (a previously passing case that is now untested). `null -> null` is unchanged;
3. `costUsd` grew by more than `--max-regression` percent (default 20). `p95OverheadMs` must grow by more than `--max-regression`
   percent and by more than 50 ms absolute (smaller moves are scheduler jitter). When the base value is 0 there is no
   percentage: it regresses only above an absolute floor, 0.01 USD or 50 ms.

An unreadable file or one without a `rows` array fails with a usage error (non-zero exit), never a silent pass.
