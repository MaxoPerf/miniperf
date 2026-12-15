# Shared state across virtual users

`handoff.yaml` pushes an order to a shared queue, pops it in a second user, increments a shared counter and waits at a barrier. It needs no browser, provider or external service. `verify.test.mjs` runs it with the CLI and expects two completed users and no failures.
