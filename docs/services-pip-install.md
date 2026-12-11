# Python package installation

Add `pip-install` to an explicitly authored local configuration to make Python packages available to the run. The service invokes `python3 -m pip` on POSIX and `python -m pip` on Windows. The interpreter comes from `PATH`. Use an interpreter matching the Python workload.

```yaml
services:
  - module: pip-install
    packages:
      - ./wheelhouse/project_helpers-1.0-py3-none-any.whl
      - example-library==2.0
      - name: another-library
        version: '1.0'
```

A package can also be an unpinned name or a bounded requirement such as `example-library>=1.4,<2,!=1.6`. Each missing requirement is passed to pip as a literal argument. Pip uses the project's working directory for relative wheel paths. For offline installation, set `PIP_NO_INDEX=1` and `PIP_FIND_LINKS` to a trusted local directory containing wheels for all requirements and their dependencies.

By default, the service installs missing packages in `python-packages/<python-version>` under the run's artifact directory. Set `modules.pip-install.temp` to `false` to reuse packages from `~/.bzt/python-packages/<python-version>`. A service entry's `temp` takes precedence. A Python workload inherits the existing `PYTHONPATH`, followed by the run and reusable directories. A later local run also exposes matching persisted packages when it omits the service. When both package directory trees are absent, this lookup never starts Python. On POSIX, post-processing removes the temporary package target after an installation attempt. Windows retains it.

Preparation checks for pip and lists installed packages, even with an empty package list. For plain names and version ranges, the check ignores case and treats runs of hyphens, underscores and periods as equivalent. It includes installed prereleases when testing bounds and exclusions. An explicit `name==version` pin or mapped `version` must match the installed version text exactly. Requirements with extras, environment markers, direct URLs or local paths go to pip for resolution. Installation uses the `setuptools==79.0.1` constraint. If pip rejects the installation, the service reports the failure and continues. A missing interpreter, unavailable pip or failed inventory stops preparation. Define a module with `class: bzt.modules.services.PipInstaller` to select this service under your own alias.

A version-only entry has no package name. The service reports that the install was skipped and lets the workload start.

Standard Python console entry points for pytest, Selenium, Apiritif, Robot, Locust and Molotov use the package directories matching the child interpreter’s full version. This also applies during version checks and isolated pytest collection. Existing customer `PYTHONPATH` entries retain their order. A custom executable that selects its interpreter inside an opaque wrapper inherits the supplied environment.
