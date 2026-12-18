import { test as base, expect } from '@playwright/test';

export { expect, type Locator, type Page } from '@playwright/test';

// A cold Helium process can reload its first local page during startup.
// Keep that navigation in a disposable context before the first route edit.
export const test = base.extend({
  browser: async ({ browser, launchOptions }, use, worker) => {
    const { baseURL } = worker.project.use;
    if (baseURL && /(^|[/\\])helium(\.exe)?$/i.test(launchOptions.executablePath ?? '')) {
      const probe = await browser.newPage({ baseURL });
      try {
        // Only the blank page and the static probe wait for quiet. The
        // application and its requests run once, under normal assertions.
        await probe.waitForLoadState('networkidle');
        await expect(async () => {
          const response = await probe.goto('/icon.svg', { waitUntil: 'networkidle', timeout: 5000 });
          expect(response?.ok()).toBe(true);
        }).toPass({ timeout: 10000 });
      } finally { await probe.close(); }
    }
    await use(browser);
  },
});
