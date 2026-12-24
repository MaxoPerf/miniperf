# HTTP transports

A transport sends the HTTP requests of a journey scenario and returns the response bytes.

Leave the `transport` key out to use the built-in one. Set `scenarios.<name>.transport` to select another part by name: `miniperf:NAME` for a built-in part, `ID:NAME` for a part of the plugin `ID`. A transport applies to HTTP `request` steps. `websocket` and `grpc` steps bypass it, and a browser scenario refuses it.

To send requests your own way, [write a transport plugin](../../guides/engine-plugins.md#transport).
