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

A package can also be an unpinned name. Each requirement is a literal pip argument. Pip uses the project's working directory for relative wheel paths. For offline installation, set `PIP_NO_INDEX=1` and `PIP_FIND_LINKS` to a trusted local directory containing wheels for all requirements and their dependencies.

By default, the service installs missing packages in `python-packages/<python-version>` under the run's artifact directory. Set `modules.pip-install.temp` to `false` to reuse packages from `~/.bzt/python-packages/<python-version>`. A service entry's `temp` takes precedence. A Python workload inherits the existing `PYTHONPATH`, followed by the run and reusable directories. A later local run also exposes matching persisted packages when it omits the service. When both package directory trees are absent, this lookup never starts Python. On POSIX, post-processing removes the temporary package target after an installation attempt. Windows retains it.

Preparation checks for pip and lists installed packages, even with an empty package list. It skips an installed package when its requested version matches or the requirement is unpinned. Installation uses the `setuptools==79.0.1` constraint. If pip rejects the installation, the service reports the failure and continues. A missing interpreter, unavailable pip or failed inventory stops preparation. Define a module with `class: bzt.modules.services.PipInstaller` to select this service under your own alias.

A version-only entry has no package name. The service reports that the install was skipped and lets the workload start.
