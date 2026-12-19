// Opens one page per check through a launcher the host or a test injects. The default launcher
// loads Playwright lazily, so the package stays installable where no browser is present.
const manifest = {
  id: 'example-browser', packageVersion: '1.0.0', sdkVersion: '^0.1.0',
  configSchema: { type: 'object', required: ['url'], properties: { url: { type: 'string', format: 'uri' } }, additionalProperties: false },
  hooks: [], sampleKinds: [], controls: [], capabilities: [],
};

async function launchPlaywright() {
  const { chromium } = await import('playwright-core');
  return chromium.launch();
}

/** @param {() => Promise<{newPage(): Promise<any>, close(): Promise<void>}>} launch */
export const browserProbe = (launch = launchPlaywright) => ({
  create({ url }) {
    let browser;
    return {
      async prepare({ signal }) { signal.throwIfAborted(); browser = await launch(); },
      async check(context) {
        const page = await browser.newPage();
        const started = performance.now();
        try {
          await page.goto(url);
          await context.emit({ kind: 'page', timestamp: Date.now(), url, title: await page.title(), elapsedMs: performance.now() - started });
        } finally { await page.close(); }
        return true;
      },
      // Runs on success, failure and cancellation, so the browser never leaks.
      async shutdown() { await browser?.close(); browser = undefined; },
    };
  },
});

/** @satisfies {import('@maxoperf/miniperf/sdk').Plugin} */
export default { manifest, contributions: { executors: { probe: browserProbe() } } };
