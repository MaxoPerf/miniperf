# Share tools through a Git repository
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js","Git"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Install Git first. Review [login.mjs](./library/login.mjs). The verifier creates a temporary local repository and executes its pinned code.

```sh
node --test examples/extensions/git-library/verify.test.mjs
```

The greeting should match Ada. A changed expectation must fail. Review remote sources before importing any tool. Remove the disposable checkout after saving any results.

[Watch the library preview](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/cmd-project-add-library.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/cmd-project-add-library.png)

The clip runs:

<!-- file: miniperf.yaml -->
```yaml
version: 1
scenarios:
  main:
    steps:
      - go: http://127.0.0.1:41417/record
```

```sh
miniperf project add-library auth --git "file://$PWD/repo" --commit "$(git -C repo rev-parse HEAD)" --path pages
miniperf run miniperf.yaml
```

Commit the `library` folder to a Git repository. In your project, preview the files at a full commit hash, then apply the revision the preview printed.

Save this as `run.yaml`.

<!-- file: run.yaml -->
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

```sh
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path library --json
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path library --apply --revision REVISION --json
miniperf run run.yaml --trust-tools
```

The library is copied into `libraries/auth`, so a later commit on the branch does not change your test. Review the code before `--trust-tools`.

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
