# Record a browser visit
<!-- navigation {"short":"Record a browser visit","group":"browser"} -->

Capture a reservation in Chrome and inspect the resulting YAML before replay. Start the Books server in another terminal.

Use Google Chrome and [start the Books server](first-api.md#start-the-books-server) before recording.

## Start from a browser

Run these commands from `examples/api/journey` with the fixture running. In the new browser, click Reserve and press Enter in your terminal. Choose a fresh output filename each time.

```sh
miniperf record http://127.0.0.1:41417/record --private --output recorded.yaml
miniperf plan recorded.yaml
```

Recording captures the initial URL, clicks, right clicks, text, Enter, selections, sliders, drag and drop, pointer drags, file picks, `confirm` and `prompt` answers, new tabs and downloads, including open shadow roots and nested same-origin frames. Shadow targets are saved as `host >> target` selectors. Manual address changes in a tab the page opened are outside the recording. A double click, or two quick clicks on one element, is saved as `doubleClick`. A right click is saved as `contextClick`, a drop as `drag`, plain text typed into editable content as `editContent`, and a slider or color value as `type`.

- A pointer drag, as on a sortable list, custom slider or canvas, is saved as `drag` with `sourcePosition` and `targetPosition`. Replay moves in a straight line between the two points. A curved stroke on a canvas or SVG is saved with `points`, each relative to that surface, and replayed through every one. A list that reorders while you drag can replay differently. Check the result.
- For a file pick, [replace the upload placeholders](#replay-a-recorded-upload) before compiling or replaying the recording.
- Several options picked in a list are saved as `select` with a list `value`.
- Answer `confirm` and `prompt` in the browser window. The answer is saved as a `dialog` step ahead of the action that raised it.
- A new tab is saved as `switchWindow`, a tab you close as `closeWindow`.

Editable content is saved as plain lines. Replay uses Shift+Enter between them outside origin-pinned frames. An Enter that the page takes for itself, as to send a message, is saved as `press`. A native drag that ends without a drop is saved as `drag` to the last element it moved over. A file picker on an input that is not on the page is saved as `upload` with `chooser: true`, which clicks the element and answers the picker it opens. A named key, such as an arrow or Escape, or a Control, Alt or Meta shortcut that the page takes is saved as `press` with that key, and so is a modified Enter, and an Escape that closes a modal dialog or popover. Formatted text in editable content, and a native drag cancelled over a drop target, cannot be recorded. Selecting text is ignored. The terminal reports one of these as soon as it happens, and saving fails. A press that moves more than a few pixels counts as a drag, so start again if your hand slipped. Add those steps to the saved project by hand. Sensitive fields use named secret bindings. Use `--private` to replace all typed values. Review the URL, selectors and selections for private data before sharing. Pick the browser to record in with `--browser NAME`, or point at a binary with `--executable PATH`.

To try a frame, repeat the example with `/frames` in place of `/record`. Type a sample name in **Reader**, click **Reserve book** inside the frame, then click **Finish** outside it. Check the saved steps for `switchFrame` with `css: "#library"` before typing and `switchFrame: default` before Finish. Saving fails for interactions in a closed shadow root or an untrusted cross-origin frame.

To record one cross-origin frame, such as a payment form, name its origin. MiniPerf saves it as `browser.frameOrigin` and refuses every other child origin.

```sh
miniperf record https://shop.example.com --frame-origin https://pay.example.com --output checkout.yaml
```

Replay types into that frame only while the frame has exactly this origin and every frame or page above it has this origin or the origin of the first `go`. In a pinned frame, `editContent` writes plain lines directly to the verified element and fires an input event. Markup stays literal. Replay refuses to overwrite a rich editor. Start the recording at the final URL, after redirects. Private inputs in same-origin frames cannot share a recording with the bound origin.

A click that starts a download is saved as `download` with a `file` name.

When you type a password or use `--private` inside a frame, the recording keeps the named secret reference and adds `browser.frameOrigin` to the scenario. The example uses `http://127.0.0.1:41417`. You can also write `frame-origin`. Use one spelling and a canonical HTTP or HTTPS origin without a trailing slash. The scheme, host and effective port must match, even on localhost. A different port requires reviewing the new destination and recording again. Keep each recording’s private frame inputs on one origin.

Use a MiniPerf reader supporting **journey-project 1.18.0** or later. Older readers reject this browser option before replay. Keep the guard in place. Earlier recordings and manual projects without it retain their existing behavior. Re-record older frame inputs before replaying with secrets. The guard covers child frame text fields. Check the trusted page, form destinations, selections and top-level inputs separately.

## Replay a recorded upload

The Books reservation above has no file picker. If you recorded a file pick on your own test site, the browser hid the local path. MiniPerf inserts a placeholder such as `${secret.UPLOAD_FILE_1}` in `upload.files`. Skip the recorder's suggestion to store a secret for that placeholder. The compiler needs literal file names to check their contents.

Create a harmless text file named `demo.txt` beside `recorded.yaml`. Replace the placeholder with `demo.txt`. Keep your recorded selector and any `chooser: true` setting. For example, an input with the ID `file` would have this step.

```yaml
- upload: {css: "#file", files: [demo.txt]}
```

For multiple files, replace every placeholder with a [project-relative path](https://miniperf.io/library/ref-browser.html#browser-action-options) in the original order. Check that the selected files contain only test data. From the directory containing the recording, compile to save the file hashes in `recorded.lock.yaml`.

```sh
miniperf compile recorded.yaml
```

Review the recording, lock, files and destination before granting access. Replay can send the selected files to the site. The `--trust-tools` flag also allows project tools and hooks to run. Continue only if you trust the entire project and have permission to upload the files.

```sh
miniperf run recorded.yaml --frozen --trust-tools --json
```

Check for one completed iteration and zero failures. If you change a file, review it and compile again before replay.

## Replay deterministically and diff the screen

Compare a recording against a named baseline without a model call. Run it once to write the baseline, then again to check it.

```sh
miniperf run recorded.yaml --deterministic --baseline main
```

The run answers browser requests from the project's `recordedResponses` (an unrecorded request fails the run and names `METHOD URL`), freezes `Date`, `Math.random` and `crypto.randomUUID`, waits for `aria-busy` and skeleton markers to clear, and compares a masked screenshot per step with `.miniperf/baselines/main`. It exits 3 and names the changed regions when a step drifts. Pass `--update-baseline` to accept the change. A project with no `recordedResponses` prints a notice and keeps the live network.

To keep a volatile area out of the diff, add selectors to the step (journey-project 1.30.0):

```yaml
- click: {css: '#place-order'}
  visualIgnore: ['.clock', '#ad-slot']
```

Add `.miniperf/baselines/` to `.gitignore` unless the team reviews baselines in the repository.

[MiniPerf browser reference](https://miniperf.io/library/ref-browser.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
