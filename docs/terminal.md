# Terminal view

The interactive view shows counts, p95 and p99 from the run’s result aggregator. The overview covers all scenarios at the selected tier and outcome. The scenario table and detail use the selected window. The status shows `STALE` when the selected tier has produced no observed bucket for five seconds during a running test. Missing histograms and unavailable historical outcome breakdowns appear as unavailable. Redirected and piped output keep their normal machine-readable formats.

To start a run with failed transactions excluded, use `miniperf --exclude-failed-transactions test.yml`. You can also save `filter: passed` under `modules.console`. The available values are `all`, `passed`, `failed_error_code` and `failed_assertion`. The initial population applies to interactive and plain output. Run verdicts and the retained KPI and error records still include every observed outcome.

For a screen reader or an append-only terminal transcript, run `miniperf -o modules.console.mode=plain test.yml`. Progress lines show the transaction count, known failures, p95 and p99. The final line for each scenario shows the same measurements for that scenario. If two executors contribute transactions to one scenario, the transcript labels the combined row `Multiple`. A saved run supports `miniperf inspect DIR --plain --exclude-failed-transactions`. Include `--show-evidence` to print retained exchanges for the selected failure population. Plain mode leaves the keyboard and terminal screen under the caller’s control.

## Compare the latest second with the whole run

Plain output includes both transaction summaries during execution and in `miniperf inspect DIR --plain`. The interactive terminal adds each summary beside its percentiles when the line fits.

```text
Latest second 2 VUs, 1 passed, 1 failed, avg 0.150 s | All-run avg 0.150 s, 50% failures
```

The latest second is the most recent observed transaction second, even when your filter matches no transactions in it. The all-run average weights each transaction equally. A configured ramp exclusion affects the all-run summary. Failure rates use up to two decimal places. One failure in 101 displays as `0.99%`. Rates between zero and `0.01%` display as `<0.01%`, and rates between `99.99%` and `100%` display as `>99.99%`. Both summaries follow the selected outcome. Switch to `all` before using the rate to diagnose a failed run.

With no samples, the counts and failure percentage are zero. Missing timings and virtual user measurements appear as `unavailable`. If a saved report lacks some verdicts, the terminal shows the unknown count and withholds the failure rate. Reading the summary leaves the underlying outcomes available to other reporters.

On color terminals, the status heading and selected row have visual emphasis. `NO_COLOR=1` uses the same text and selection marker without color. The scenario list scrolls around the selected row to leave room for details on compact terminals.

## Select a result population

| Key | Action |
| --- | --- |
| Tab | Switch between the scenario table and its labels. Escape returns to the scenario table after you close any detail pane. |
| Up / Down or `k` / `j` | Select a label, or select a scenario by its stable ID. A scenario remains selected when its count in the new scope is zero. |
| `t` | Cycle through transactions, steps and requests. Each count and percentile uses a single tier. |
| `f` | Cycle all outcomes, passed, failed by error code and failed by assertion. |
| `w` | Cycle whole run, latest observed second and last 30 seconds. From a pinned second, return to the whole run. |
| `,` / `.` | Pin the previous or next observed second in the selected tier, skipping gaps. At the end, `.` resumes following the latest second. |
| Enter or `e` | Expand the selected scenario or label to read the full name and error messages. Escape returns to the same row. |
| `[` / `]` | Scroll up or down one line in the detail or explanation pane. |
| `a` | Explain the selected scenario or label, tier, outcome and window. Press again or Escape to close. |
| `?` | Open keyboard help. Type to filter bindings. Escape returns to the current selection. |

**Find the request behind a slow checkout.** Select the checkout scenario, press `t` until the request tier appears, then press Tab. Each row shows one label's sample count, p95 and p99. The combined total is excluded. Select the slow label and press `a` to explain its results. Close the explanation with Escape, then use `f` to compare outcomes or `w` to narrow the window. Your label stays selected. Enter shows matching errors and, when available, the captured exchange for that label. Changing tiers returns you to scenarios. Extension panels opened with `p` still apply to the scenario.

The latest second follows the selected tier across all outcomes. For example, switching to failed requests can show zero failures in the latest request second even when an earlier request failed. The 30-second window ends at that same observed second and includes the preceding 29 seconds. A pinned UTC second stays fixed across refreshes and tier changes. All-run and latest-second percentiles remain visible beside the selected-window results.

Press `a` in the results view to compare the same scenario and time window across all samples and passing samples. Each p95 comes from its own merged histogram. The explanation also shows the selected cohort’s known failures and any unavailable verdicts. For whole-run failure scopes with exchange capture enabled, it counts retained error-group and related-sample roles. Several roles can refer to one exchange. In saved runs, `--show-evidence` enables these role counts. The action runs locally and shows no request or response content.

When a scenario name or error ends in `…`, press Enter. The detail pane wraps long lines below the table on compact terminals and beside it at 120 columns or wider. The first line of the heading stays visible as you scroll. You can read error messages even when exchange capture is off.

For whole-run failures, the expanded pane also shows a captured exchange when enabled. Captures carry scenario, executor and label identity. A narrower time window, the passed filter or a scenario shared by multiple executors leaves exchange details unavailable. Press `p` to cycle extension panels. Press `q` to stop an active run, then `y` to confirm or `n` or Escape to cancel. Ctrl-C requests a stop immediately.

## Diagnose a slow extension panel

Press `p` during a live run to open an installed panel. The panel receives a snapshot of the current selection. Press Escape to dismiss it or `p` to move to the next panel. If the panel times out, the workload continues. Check the saved count with `miniperf inspect DIR --plain` after the run.

For a new plugin, define `contributions.panels` with a `renderView` function. MiniPerf runs each view in a worker with a five-second deadline and a 16 KiB text limit. Check the abort signal before starting expensive work. A worker exit or oversized response appears inside the panel. Install only trusted plugins. Legacy `render(context)` runs in the workload process and can block collection.

```js
const panels = {
  latency: {
    renderView(view, signal) {
      signal.throwIfAborted();
      const p99 = view.p99Ms === null ? 'unavailable' : view.p99Ms + ' ms';
      return `${view.sampleKind} (${view.outcome}) p99 ${p99}`;
    }
  }
};
```

## Embed the terminal

Call `attachTerminal({ aggregator, onStop })`, add observations to that same aggregator, and call `refresh()` after updates. Call `finish('completed')` or `finish('failed')`, then `dispose()` after cleanup to restore raw mode and the original screen. Optional `evidence` returns validated, already-redacted items; `evidenceEnabled` must be true before bodies display. Optional panels provide `{id, title, render, dispose?}`; their rendering runs asynchronously and failures appear in the panel. The caller owns evidence access, lifecycle cancellation, control authorization and sample aggregation.

When a control registry is attached, `c` opens the control sheet. Use `t` to choose a runner. Type a non-negative concurrency target, press Enter to preview, then press `y` to apply or `n` to cancel. Changing the write scope clears the draft. The result filters preserve their own selection.

Press `a` to select **All runners** in the chosen runner’s scenario, run and session. The standalone CLI normally registers one local runner. A local host that registers multiple runners can distribute a fleet target across them. The terminal divides the total evenly and assigns one extra unit to each of the first runners in actor ID order until it reaches the requested total. Requesting 3 across two runners plans 2 and 1. Requesting 1 plans 1 and 0, which asks the second runner to drain. The previous terminal rounded every share up. Check the planned shares, observed capacities and revisions before applying. An increase-only target rejects a decrease during review. Use the arrow keys to scroll through long lists.

In an SDK host, call `exactRunnerTarget(total, count, index)` from `@maxoperf/miniperf` with a zero-based index in the same actor order. The existing `runnerTarget` helper still returns a uniform rounded-up share for hosts that depend on that policy. Only the receipts and observations establish what actually ran.

For [native journeys](journeys.md#pause-one-scenario-locally), use the advertised pause, resume and stop keys. These affect next-iteration admission. For a [resizable timed journey](journeys.md#resize-a-timed-journey), enter a total from zero to the displayed maximum. Refresh the active and draining counts after a timeout.

Confirmation refreshes the selected targets before issuing commands. Duplicate runner identities, incompatible concurrency units or directions, an unavailable observation, or a changed membership, registration, capacity or revision require a new review. The receipt list shows each runner’s status, observed state and reason when available. A missing or mismatched reply is shown as an unknown outcome. Review current state before issuing another command.

The interactive view, plain inspection and JSON inspection use the same evidence selection for the current tier. A matching error group has the same response code and message on the selected scenario, executor, tier, native label and step dimension. If that label has both error-code and assertion failures, the pair must identify exactly one failure class. If it has just one classified failure class, a child exchange with a different response can appear as a related sample. For example, an HTTP 503 captured during a browser assertion failure can be related to that assertion. JSON and plain inspection add `evidence_match` to each displayed role, with value `error_group` or `related_sample`.

In exchange detail, `r` cycles available first, last and recent captures. Body content wraps to the pane width and can be scrolled; binary bodies are identified as base64 and truncated bodies are marked.

To inspect one retained run without starting a workload, use `miniperf inspect <artifact-dir>`. The interactive view is read-only; `q` exits and restores the terminal. Add `--filter=passed`, `--filter=failed_error_code`, or `--filter=failed_assertion` to select an initial population. Redirected output is one versioned JSON summary. Captured exchanges are hidden unless `--show-evidence` is explicitly supplied. A legacy blended stream retains its unavailable cohort and histogram states.

Saved inspection shows the **original run verdict** above the selected results. For example, a run that triggered a failure criterion can show `Original run FAILED · exit 3` while the passing view shows one sample and zero failures. JSON exposes the same outcome in `run_verdict`. A successful inspection exits 0. Changing the outcome, tier, time window or selected scenario changes only the sample view.

A criterion verdict identifies its one-based rule number in the effective configuration. Run criteria count the pass/fail rules in service order followed by reporter order. Execution criteria identify the one-based execution and count its rules before the scenario’s rules. The record stores positions and a fixed reason code. Custom messages, match patterns and labels are omitted. A normal completion records exit 0, including runs with observed errors below a configured threshold. Graceful termination by SIGTERM records the signal and a null exit code.

Keep `miniperf-run-id.json` and `miniperf-verdict.json` with the original result streams (including matching numeric suffixes). The first record identifies the local invocation. The second is written after finalization and identifies the exact stream bytes by SHA-256. Legacy copies, unfinished runs, invalid or mismatched records and per-scenario streams assembled from other runs show `Original run verdict unavailable`. Sample data remains independently inspectable.

Use `miniperf inspect DIR --tier=request --filter=passed` to see passing request counts and percentiles from a saved Vegeta run. The accepted tiers are `transaction` (default), `step` and `request`. Both `--tier=request` and `--tier request` work in JSON, plain and interactive mode. Each summary counts only its selected tier. The interactive view starts there and `t` cycles tiers. The existing `--exclude-failed-transactions` option selects passing samples within the chosen tier.

When supplied, the tier appears in the redirected JSON as `tier`. The `evidence_retained` field indicates that the directory contains an exchange snapshot. With `--show-evidence`, step and request views include only exchanges whose producer recorded that exact `sample_kind`. A `step_label` identifies the native step, and an empty or omitted step on a typed item selects the root dimension. Older captures without `sample_kind` remain in the transaction view. Separate tiers and steps retain independent first, last and recent roles even when they share the same label and error. Saved error frequencies from a tier-aware writer carry the same dimensions, so an exact code and message can identify the matching error group.

For a local run, keep one KPI file and its matching error and untimed files together. For managed per-scenario streams, place the run’s `maxoperf-scenarios.json` in the artifact directory and retain one `maxoperf-kpis.<artifactStem>.ldjson` per listed execution. Error streams and untimed sidecars use the corresponding stem. The manifest binds each row to its scenario ID, reference and executor. Inspection rejects missing KPI streams, mixed filename layouts, duplicate populations and conflicting identities. Keep files from each run in a separate directory. The managed v1 manifest identifies scenarios and can recur across runs.

A retained `maxoperf-error-bodies.<stem>.json` snapshot contains transaction roles from the historical format. Explicit request, step and named-step transaction roles use a sibling `miniperf-scoped-error-bodies.v1.<stem>.json`. A run with only child captures writes an empty historical array. Earlier inspectors can therefore open the same directory and keep their original transaction view. Keep the two files together. Use one stem per run or one per declared scenario. Both files share the same retention and read limits. Raw hook JSONL precedes redaction and role selection. The inspector reads the retained JSON snapshots for `--show-evidence`. Inspection allows 64 MiB total per KPI, error or untimed stream type and 193 MiB of evidence snapshots per directory. The evidence allowance covers a 64 MiB ring materialized into first, last and recent roles.
