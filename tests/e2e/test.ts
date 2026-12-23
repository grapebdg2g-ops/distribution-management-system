import { test as base, expect, type BrowserContext } from "@playwright/test";

/**
 * The `test` of every spec file (Phase 6 Step 3): a test fails when the browser's Content-Security-Policy blocks
 * anything on any page it opens, in any window. Both the browser's event and its console message are watched.
 */
export * from "@playwright/test";

const blocked: string[] = [];
/** What was blocked since the last call. */
export const takeBlocked = () => blocked.splice(0);

const watched = new WeakSet<BrowserContext>();
async function watch(ctx: BrowserContext) {
  if (watched.has(ctx)) return ctx;
  watched.add(ctx);
  await ctx.exposeBinding("__cspBlocked", ({ page }, what: string) => { blocked.push(`${page.url()}: ${what}`); });
  await ctx.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __cspBlocked: (s: string) => void }).__cspBlocked(`${e.effectiveDirective} blocked ${e.blockedURI} ${e.sourceFile ?? ""}:${e.lineNumber} ${e.sample}`);
    });
  });
  ctx.on("console", (m) => { if (/Content Security Policy/i.test(m.text())) blocked.push(`${m.page()?.url()}: ${m.text()}`); });
  return ctx;
}

export const test = base.extend<{ nothingBlocked: void }, { watchedBrowser: void }>({
  watchedBrowser: [async ({ browser }, run) => {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (o) => watch(await newContext(o));
    await run();
  }, { scope: "worker", auto: true }],
  context: async ({ context }, run) => { await run(await watch(context)); },
  nothingBlocked: [async ({}, run) => {
    takeBlocked();
    await run();
    expect(takeBlocked(), "blocked by the Content-Security-Policy").toEqual([]);
  }, { auto: true }],
});
