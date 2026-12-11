# Terminal view

The interactive view shows counts, p95 and p99 from the run’s result aggregator. The overview covers all scenarios at the selected tier and outcome. The scenario table and detail use the selected window. The status shows `STALE` when the selected tier has produced no observed bucket for five seconds during a running test. Missing histograms and unavailable historical outcome breakdowns appear as unavailable. Redirected and piped output keep their normal machine-readable formats.

To start a run with failed transactions excluded, use `miniperf --exclude-failed-transactions test.yml`. You can also save `filter: passed` under `modules.console`. The available values are `all`, `passed`, `failed_error_code` and `failed_assertion`. The initial population applies to interactive and plain output. Run verdicts and the retained KPI and error records still include every observed outcome.

For a screen reader or an append-only terminal transcript, run `miniperf -o modules.console.mode=plain test.yml`. Progress lines show the transaction count, known failures and p95. The final line for each scenario uses the same filtered populations as the interactive display. A saved run supports `miniperf inspect DIR --plain --exclude-failed-transactions`. Include `--show-evidence` to print retained exchanges for the selected failure population. Plain mode leaves the keyboard and terminal screen under the caller’s control.

On color terminals, the status heading and selected row have visual emphasis. `NO_COLOR=1` uses the same text and selection marker without color. The scenario list scrolls around the selected row to leave room for details on compact terminals.

## Select a result population

| Key | Action |
| --- | --- |
| Up / Down or `k` / `j` | Select a scenario by its stable ID. A scenario remains selected when its count in the new scope is zero. |
| `t` | Cycle through transactions, steps and requests. Each count and percentile uses a single tier. |
| `f` | Cycle all outcomes, passed, failed by error code and failed by assertion. |
| `w` | Cycle whole run, latest observed second and last 30 seconds. From a pinned second, return to the whole run. |
| `,` / `.` | Pin the previous or next observed second in the selected tier, skipping gaps. At the end, `.` resumes following the latest second. |
| `a` | Explain the selected scenario, tier, outcome and window. Press again or Escape to close. |
| `?` | Open keyboard help. Type to filter bindings. Escape returns to the current selection. |

The latest second follows the selected tier across all outcomes. For example, switching to failed requests can show zero failures in the latest request second even when an earlier request failed. The 30-second window ends at that same observed second and includes the preceding 29 seconds. A pinned UTC second stays fixed across refreshes and tier changes. All-run and latest-second percentiles remain visible beside the selected-window results.

Press `a` in the results view to compare the same scenario and time window across all samples and passing samples. Each p95 comes from its own merged histogram. The explanation also shows the selected cohort’s known failures and any unavailable verdicts. For whole-run failure scopes with exchange capture enabled, it counts retained error-group and related-sample roles. Several roles can refer to one exchange. In saved runs, `--show-evidence` enables these role counts. The action runs locally and shows no request or response content. Use `[` and `]` to scroll the detail pane.

Press `e` to open a captured exchange for a whole-run failure in the selected tier when capture is enabled. Captures carry scenario, executor and label identity. A narrower time window, the passed filter or a scenario shared by multiple executors leaves exchange details unavailable. Press `p` to cycle extension panels. Press `q` to stop an active run, then `y` to confirm or `n` or Escape to cancel. Ctrl-C requests a stop immediately.

Call `attachTerminal({ aggregator, onStop })`, add observations to that same aggregator, and call `refresh()` after updates. Call `finish('completed')` or `finish('failed')`, then `dispose()` after cleanup to restore raw mode and the original screen. Optional `evidence` returns validated, already-redacted items; `evidenceEnabled` must be true before bodies display. Optional panels provide `{id, title, render, dispose?}`; their rendering runs asynchronously and failures appear in the panel. The caller owns evidence access, lifecycle cancellation, control authorization and sample aggregation.

When a control registry is attached, `c` opens the control sheet. Use `t` to choose a runner. Type a non-negative concurrency target, press Enter to preview, then press `y` to apply or `n` to cancel. Changing the write scope clears the draft. The result filters preserve their own selection.

Press `a` to select **All runners** in the chosen runner’s scenario, run and session. The standalone CLI normally registers one local runner. A local host that registers multiple runners can distribute a fleet target across them. Each runner receives the rounded-up share. Requesting 3 across two runners previews 2 each and 4 effective. A target of zero requests zero on each selected runner. The preview lists observed capacities and revisions. Use the arrow keys to scroll through long lists.

Confirmation refreshes the selected targets before issuing commands. Duplicate runner identities, incompatible concurrency units or directions, an unavailable observation, or a changed membership, registration, capacity or revision require a new review. The receipt list shows each runner’s status, observed state and reason when available. A missing or mismatched reply is shown as an unknown outcome. Review current state before issuing another command.

The interactive view, plain inspection and JSON inspection use the same evidence selection for the current tier. A matching error group has the same response code and message on the selected scenario, executor, tier, native label and step dimension. If that label has both error-code and assertion failures, the pair must identify exactly one failure class. If it has just one classified failure class, a child exchange with a different response can appear as a related sample. For example, an HTTP 503 captured during a browser assertion failure can be related to that assertion. JSON and plain inspection add `evidence_match` to each displayed role, with value `error_group` or `related_sample`.

In exchange detail, `r` cycles available first, last and recent captures. Body content wraps to the pane width and can be scrolled; binary bodies are identified as base64 and truncated bodies are marked.

To inspect one retained run without starting a workload, use `miniperf inspect <artifact-dir>`. The interactive view is read-only; `q` exits and restores the terminal. Add `--filter=passed`, `--filter=failed_error_code`, or `--filter=failed_assertion` to select an initial population. Redirected output is one versioned JSON summary. Captured exchanges are hidden unless `--show-evidence` is explicitly supplied. A legacy blended stream retains its unavailable cohort and histogram states.

Use `miniperf inspect DIR --tier=request --filter=passed` to see passing request counts and percentiles from a saved Vegeta run. The accepted tiers are `transaction` (default), `step` and `request`. Both `--tier=request` and `--tier request` work in JSON, plain and interactive mode. Each summary counts only its selected tier. The interactive view starts there and `t` cycles tiers. The existing `--exclude-failed-transactions` option selects passing samples within the chosen tier.

When supplied, the tier appears in the redirected JSON as `tier`. The `evidence_retained` field indicates that the directory contains an exchange snapshot. With `--show-evidence`, step and request views include only exchanges whose producer recorded that exact `sample_kind`. A `step_label` identifies the native step, and an empty or omitted step on a typed item selects the root dimension. Older captures without `sample_kind` remain in the transaction view. Separate tiers and steps retain independent first, last and recent roles even when they share the same label and error.

For a local run, keep one KPI file and its matching error and untimed files together. For managed per-scenario streams, place the run’s `maxoperf-scenarios.json` in the artifact directory and retain one `maxoperf-kpis.<artifactStem>.ldjson` per listed execution. Error streams and untimed sidecars use the corresponding stem. The manifest binds each row to its scenario ID, reference and executor. Inspection rejects missing KPI streams, mixed filename layouts, duplicate populations and conflicting identities. Keep files from each run in a separate directory. The managed v1 manifest identifies scenarios and can recur across runs.

A retained `maxoperf-error-bodies.*.json` snapshot contains the captured exchange roles. Use one combined snapshot or one snapshot per declared scenario stem. Raw hook JSONL precedes redaction and role selection. The inspector reads the retained JSON snapshots for `--show-evidence`. Inspection allows 64 MiB total per KPI, error or untimed stream type and 193 MiB of evidence snapshots per directory. The evidence allowance covers a 64 MiB ring materialized into first, last and recent roles.
