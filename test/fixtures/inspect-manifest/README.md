# Manifested inspection fixture

The KPI and error files are the output of the managed Python aggregate reporter's `aggregated_second` method. The 1.16.50 reference runtime supplied two independent KPI populations in the same one-second window. The catalog population contains 19 synthetic 10 ms successes. The checkout population uses the duration of one real Playwright assertion that expected a 200 response and observed a 503. The resulting label and COMBINED rows, histogram bins, error classification, and filenames are preserved as emitted. The fixture uses synthetic scenario identities.

Chromium navigated to `https://checkout.invalid/items`. A Playwright route fulfilled it locally with a 503 and the body `catalog unavailable`. The standalone Playwright adapter read its real trace and its evidence store wrote the retained first, last and last_n roles in the JSON file. The managed reporter and the public evidence writer were exercised locally. The fixture covers the retained directory layout and browser evidence, independently of hosted deployment.

The observed Playwright version was 1.59.1. The managed reporter source used for this capture has SHA-256 `b77ec60cc3c0e62f0400f5ef16d6b109856ce80a5ea23db60dbd3b046136b885`. The two named histogram populations contain nineteen samples at 10 ms and one at 533 ms.
