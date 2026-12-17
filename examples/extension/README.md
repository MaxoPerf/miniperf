# Extension example

The plugin in `plugin/` is unsigned. MiniPerf refuses an unsigned plugin unless you opt in with `--allow-unsigned-plugin` or `settings.pluginTrust.allowUnsigned: true`. Review the code, install it, then run it.

```sh
npm install ./plugin
miniperf run.yaml --allow-unsigned-plugin
```
