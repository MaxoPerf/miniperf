# Share tools through a Git repository

Commit the `library` folder to a Git repository. In your project, preview the files at a full commit hash, then apply the revision the preview printed.

```sh
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path library --json
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path library --apply --revision REVISION --json
miniperf run run.yaml --trust-tools
```

Save this as `run.yaml`.

```yaml
version: 1
tools:
  auth: libraries/auth/login.mjs
execution:
  - scenario: greet
    concurrency: 1
    iterations: 1
scenarios:
  greet:
    steps:
      - call: auth.login
        with: {user: ada}
        save: greeting
      - assert: {expression: "greeting == 'hello ada'"}
```

The library is copied into `libraries/auth`, so a later commit on the branch does not change your test. Review the code before `--trust-tools`.
