# Run a local workload on MaxoPerf

[Choose between MiniPerf and the MaxoPerf CLI](cli-boundaries.md)

Run your workload locally with `miniperf checkout.yml`. To use a saved MaxoPerf test, supply its test, project and workspace IDs on the command line. This keeps local runs independent of hosted credentials. Set `MAXOPERF_API_URL`, `MAXOPERF_ACCOUNT_ID` and `MAXOPERF_API_KEY` in your environment. Set `MAXOPERF_CONSOLE_URL` to your console origin to print a link when the API accepts a run.

```sh
miniperf checkout.yml -o provisioning=maxoperf \
  -o modules.maxoperf.test-id=tst-0123456789 \
  -o modules.maxoperf.project-id=prj-0123456789 \
  -o modules.maxoperf.workspace-id=ws-0123456789
```

The first prompt lists the entrypoint, its SHA-256, file changes, saved load settings and locations. For YAML and JSON configurations, the CLI follows literal includes and lists the scenario scripts and data sources it finds in the same directory. Check their names and digests before approving. Use `modules.maxoperf.assets` to supply an explicit file list, including resources opened by engine code. The hosted upload API uses flat file names. Automatic discovery reports references that need a directory layout. Remote files outside that manifest stay in the test. The second prompt confirms starting the saved test. The CLI rechecks the reviewed state before each operation and prints the run ID after the platform accepts it. Piped input declines the prompts. Read `cost: unavailable` as an unknown price. Capacity and entitlement also depend on the platform.

To create a new uploaded test, omit `test-id` and supply `name`, `engine-kind`, `load-profile`, and either `location-plan` or `private-datacenter-id` under `modules.maxoperf`. The CLI asks for approval to create the test before it asks to apply files and start the run.
