# virtual-display service: run a headless X display

Starts an Xvfb display and sets `DISPLAY` for the run's local processes. Use it to run headed browsers on a server without a screen.

The example needs Linux or another system with `Xvfb` installed.

<!-- file: virtual-display.yaml -->
```yaml
services:
  - module: virtual-display
    width: 1280
    height: 720
  - module: shellexec
    startup: echo "display $DISPLAY"
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf virtual-display.yaml
```

The log shows `display :N`, the number that Xvfb chose.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `width` | integer, `1024` | 1 to 8192. |
| `height` | integer, `768` | 1 to 8192. |
| `modules.virtual-display.path` | string, `Xvfb` | The executable. |

The color depth is 24 bits and TCP listening is off. The previous `DISPLAY` returns after the run. Repeated entries merge into one display.

## Limits and errors

- The entry accepts no other keys, so `runAt` is rejected.
- Xvfb must report its display within 10 seconds.
- One virtual display per MiniPerf process. An early exit of Xvfb fails the run.
- Windows prints a warning and continues without a display.

## Related

- [Local services](../../../../docs/services.md#virtual-display)
