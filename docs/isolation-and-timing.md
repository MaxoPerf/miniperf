# Isolate cases and compare local and cloud timing

## Isolate independent cases

Set `modules.playwright.caseIsolation: true` only for independent tests, with a single test file and the default Playwright project. Each admitted case runs in a fresh Playwright process with one native worker. Browser sessions, module globals and worker-scoped state do not persist across cases. Mocha has the same option, and isolated cases cannot be combined with the `-k` and `-m` selectors.

Use it to measure one case per attempt and to scale cases live. Leave it off when tests deliberately share state, because every isolated case pays the process and browser start-up cost. See [live control](live-control.md#isolated-playwright-cases) and [executors](executors.md).

<!-- file: checkout.yml -->
```yaml
execution:
  - executor: playwright
    scenario: checkout
    concurrency: 2
    holdFor: 1m
scenarios:
  checkout:
    script: checkout.spec.js  # Your Playwright test.
```

```sh
miniperf checkout.yml -o modules.playwright.caseIsolation=true
```

## Compare local and cloud timing

A local run times each sample on your machine. A remote Playwright worker starts its clock before Playwright launches, so `holdFor` includes test discovery and browser startup. At the deadline the worker asks Playwright to interrupt and allows up to five seconds for results. Report transfer can add more time, and an interrupted attempt contributes no verdict. See [remote workers](remote.md).

A cloud report widens its time buckets when a run exceeds 50,000 buckets, 100,000 timing bins or 8 MiB. Totals and percentiles are kept. Compare like with like: the same percentile source and the same population. See [MaxoPerf](maxoperf.md).

```sh
miniperf checkout.yml
miniperf checkout.yml -o provisioning=maxoperf -o modules.maxoperf.test-id=tst-0123456789 \
  -o modules.maxoperf.project-id=prj-0123456789 -o modules.maxoperf.workspace-id=ws-0123456789
```

The second command needs `MAXOPERF_API_KEY` and shows what it uploads before asking for approval.
