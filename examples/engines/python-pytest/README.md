# Run local pytest cases as transactions

From the folder containing `examples/`, use the installed MiniPerf CLI. Install Python, pytest and pytest-xdist in your test environment. Review [test_books.py](suite/test_books.py) before running local code.

The file [`run.yaml`](run.yaml):

<!-- file: examples/engines/python-pytest/run.yaml -->
```yaml
# Run from this directory: miniperf -n run.yaml
execution:
  - executor: pytest
    concurrency: 1
    iterations: 1
    scenario:
      script: suite
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
cd examples/engines/python-pytest
miniperf -n run.yaml
```

Expect two passing transactions. Set `MINIPERF_EXAMPLE_FAIL=1` for one failed case and exit 1. Unset it and discard the working copy.

[Watch both pytest transactions](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-python-pytest-run-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-python-pytest-run-yaml.png)

The clip runs:

```sh
miniperf run.yaml
```

## Project files

- [Run a pytest suite as a load step](run.yaml)

[All examples](../../README.md)
