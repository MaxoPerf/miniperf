// Loaded by the native Node worker. Only collect scalar network metrics for its current case.
import { createRequire } from 'node:module';

function install() {
  if (!process.send || !process.argv[1]) return;
  const native = createRequire(process.argv[1]);
  let playwright;
  try { playwright = native('playwright-core'); } catch { return; }
  // Playwright looks for the msedge channel in the system folder only, even when a path is given. MiniPerf's own Edge is handed over by path instead.
  const edge = process.env.MINIPERF_EDGE_PATH;
  if (edge) for (const [method, at] of [['launch', 0], ['launchPersistentContext', 1]] as const) {
    const original = playwright.chromium[method];
    playwright.chromium[method] = function (this: unknown, ...args: any[]) {
      // The test runner puts the project's `use` options into `_defaultLaunchOptions`, which the call's own options override.
      const options = { ...playwright._defaultLaunchOptions, ...args[at] };
      if (options.channel === 'msedge' && !options.executablePath) args[at] = { ...args[at], channel: undefined, executablePath: edge };
      return original.apply(this, args);
    };
  }
  const contexts = new WeakMap<object, () => Promise<void>>();
  playwright._instrumentation?.addListener({
    runAfterCreateBrowserContext(context: any) {
      let info;
      try { info = native('playwright/test').test.info(); } catch { return; }
      const owner = info;
      let status: number | null = null, connectTime: number | null = null, latency: number | null = null;
      let bytes = 0, available = true;
      const outstanding = new Set<object>(), sizes = new Set<Promise<void>>();
      context.on('response', (response: any) => {
        const request = response.request();
        outstanding.add(request);
        if (status !== null || !request.isNavigationRequest()) return;
        try {
          const frame = response.frame();
          if (frame !== frame.page().mainFrame()) return;
          const code = response.status();
          if (!(code >= 100 && code <= 599)) return;
          status = code;
          const timing = request.timing();
          if (timing.connectStart >= 0 && timing.connectEnd >= timing.connectStart) connectTime = timing.connectEnd - timing.connectStart;
          if (timing.requestStart >= 0 && timing.responseStart >= timing.requestStart) latency = timing.responseStart - timing.requestStart;
        } catch { /* Service-worker responses can lack a frame. */ }
      });
      context.on('requestfinished', (request: any) => {
        if (!outstanding.delete(request)) return;
        const pending = Promise.resolve(request.sizes()).then((size) => {
          if (size.responseBodySize >= 0 && size.responseHeadersSize >= 0) bytes += size.responseBodySize + size.responseHeadersSize;
          else available = false;
        }, () => { available = false; });
        sizes.add(pending);
        void pending.then(() => sizes.delete(pending));
      });
      contexts.set(context, async () => {
        try { if (native('playwright/test').test.info() !== owner) return; } catch { return; }
        await Promise.all(sizes);
        const row = {status, connectTime, latency, byteCount:available && !outstanding.size ? bytes : null};
        owner.attachments.push({name:'miniperf-browser-context-metrics', contentType:'application/json', body:Buffer.from(JSON.stringify(row))});
      });
    },
    async runBeforeCloseBrowserContext(context: object) {
      const flush = contexts.get(context);
      contexts.delete(context);
      await flush?.();
    },
  });
}
install();
