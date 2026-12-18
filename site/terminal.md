## Watch a live k6 run

Open the [live control lab](../site/guides/controls.md) and start the [timed k6 example](../examples/engines/load-lab/k6-live.yaml) in an interactive terminal. Keep the fixture running in a separate terminal. These clips show actual screens from one local run. The pauses give you time to read each screen.

### Read the dashboard

Press **a** to compare all transactions with passing transactions for the selected scenario. In this capture every sample passed, so the selected, all and passed p95 values match. Press **Esc**, then **?** for the keyboard map.

[Watch the results GIF](assets/tours/terminal-results.gif) · [Open the dashboard](assets/tours/terminal-results.png) · [Open keyboard help](assets/tours/terminal-help.png)

[![Explain shows the same p95 for all transactions and for those that passed.](../assets/tours/terminal-explain.png)](assets/tours/terminal-explain.png)

### Change the load

Press **Esc** to leave help. Press **c**, enter **2** and press **Enter**. Check the scenario, current count and maximum before confirming with **y**. This k6 test only allows increases. Use **n** to cancel during review.

[Watch the controls GIF](assets/tours/terminal-control.gif) · [Open the confirmation screen](assets/tours/terminal-review.png)

Wait for the receipt. Here the revision advanced from 0 to 1 and the runner reported two users. Press **Esc** to return to the dashboard. Select any screenshot to open it at full size.

[![One change applied at revision 1. The k6 runner reports two observed users.](../assets/tours/terminal-applied.png)](assets/tours/terminal-applied.png)
