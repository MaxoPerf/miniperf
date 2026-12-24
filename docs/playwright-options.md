# Playwright settings and measurements

Choose what a Playwright Test project reports to MiniPerf. To run your first test, follow [Run Playwright tests](../site/guides/playwright.md).

## Choose Playwright measurements

```yaml
execution:
  - executor: playwright
    concurrency: 1
    iterations: 2
    scenario: shop
scenarios:
  shop:
    script: checkout.spec.js
    reportGranularity: step-leaf
    reportExcludePrefix: "setup:"
```

This runs each test twice. For an ordinary suite MiniPerf sets the worker count
from `concurrency` and repeats each test `concurrency × iterations` times.
Isolated cases use their own scheduling. Choose the unit to measure for each attempt.

| reportGranularity | For a test called Checkout with an outer Pay step containing two Confirm steps |
| --- | --- |
| `test` | One Checkout measurement |
| `step` | One Pay measurement |
| `step-leaf` | Two Confirm measurements, even with identical labels |
| `auto` | One Pay measurement, or Checkout when no top-level user step survives |

Use Playwright's `test.step` for named steps. The prefix is case-sensitive and
excludes matching tests and entire matching step trees. Skipped tests have no test row. If a test calls `test.skip()` after finishing a measured step, that step still appears. MiniPerf orders overlapping steps by completion time and omits unfinished steps, including those interrupted by a timeout.
An assertion outside the measured steps adds a zero-duration
`__untracked_failure__` when no selected step already records the failure.
A completed failing attempt contributes to the results. Interrupted runs and
missing or malformed reports remain execution errors.

The same options work with `remote-playwright`. You can spell them
`report-granularity` and `report-exclude-prefix`. Choose one spelling per option
in each mapping. Unknown modes fail validation. With no reporting options and
no repeats, MiniPerf retains the final attempt and its nested step timings.
Set `reportGranularity: auto` explicitly to select measurements even for a single run.

## Record Playwright steps alongside MiniPerf results

On a worker configured for recording, the host can append its Playwright reporter to the MiniPerf reporter list. MiniPerf keeps the JSON results, navigation metrics and any isolated case checks. The host owns recording files and their upload. For example, a test named `Checkout` can record an `Open cart` step while `reportGranularity: test` counts one checkout.

Use `modules.playwright.caseIsolation: true` or `modules.playwright.case-isolation: true` for independently scheduled tests. Discovery lists cases without recording them. Keep recording directories separate for independent Playwright processes because each process starts numbering worker slots at zero.

For a host integration, set `MINIPERF_PLAYWRIGHT_REPORT_DIR` only when supplying a compatible per-slot network metrics producer. MiniPerf reads one complete new context record for the current attempt from `.maxoperf-netmetrics.pw-<slot>.jsonl`. Ambiguous or partial records leave network measurements unavailable. The legacy report directory setting remains a fallback. Local runs use built-in browser instrumentation when no directory is configured. Keep preloads, reporter paths and recording permissions under host control.
