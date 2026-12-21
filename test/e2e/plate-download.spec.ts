import { test, expect, type Locator } from '@playwright/test';

type StreamingWindow = Window & typeof globalThis & {
  plateDownloadFixture: { requests: number; advance: () => void; finish: () => void };
};

async function expectHalfwayLayout(meter: Locator) {
  await expect.poll(() => meter.evaluate(element => {
    const stage = element.closest('.procedure-page-stage')!;
    const area = element.closest('.procedure-page-loading')!.getBoundingClientRect();
    const group = element.closest('.procedure-download')!.getBoundingClientRect();
    const track = element.getBoundingClientRect();
    const fill = element.querySelector('span')!.getBoundingClientRect();
    return Math.abs(track.left - area.left) <= 1 && Math.abs(track.right - area.right) <= 1 &&
      Math.abs(group.top - area.top - (area.height - group.height) / 2) <= 1 &&
      Math.abs(fill.width - track.width / 2) <= 1 &&
      stage.scrollWidth === stage.clientWidth && stage.scrollHeight === stage.clientHeight;
  })).toBe(true);
}

for (const supplement of [false, true]) {
  test(`${supplement ? 'CS' : 'TPP'} shows live download progress, resumes it on reopen, and reuses only its saved regional book`, async ({ page }, testInfo) => {
    await page.setViewportSize(supplement ? { width: 1280, height: 900 } : { width: 393, height: 852 });
    // Hold a real PDF response at known byte boundaries, without timing-dependent sleeps.
    await page.addInitScript(() => {
      const fixture = (window as StreamingWindow).plateDownloadFixture = {
        requests: 0, advance: () => {}, finish: () => {},
      };
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        if (!new URL(response.url).pathname.endsWith('/book.pdf')) return response;
        fixture.requests++;
        const bytes = new Uint8Array(await response.arrayBuffer());
        let offset = Math.ceil(bytes.length / 2);
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, offset));
            fixture.advance = () => {
              const next = Math.ceil(bytes.length * 0.75);
              controller.enqueue(bytes.slice(offset, next));
              offset = next;
            };
            fixture.finish = () => {
              controller.enqueue(bytes.slice(offset));
              controller.close();
            };
          },
        }), { status: response.status, headers: response.headers });
      };
    });
    await page.goto('/');
    await page.getByLabel('Search navigation data').fill('KSBA');
    await page.locator('.search-results button').filter({ hasText: 'KSBA' }).click();
    await page.getByRole('tab', { name: 'Plates', exact: true }).click();
    const opener = page.getByRole('button', { name: supplement ? /Chart Supplement/ : /TEST APPROACH/ });
    await opener.click();
    const meter = page.getByRole('progressbar', {
      name: supplement ? 'Downloading Chart Supplement…' : 'Downloading regional plates…',
    });
    await expect(meter).toHaveAttribute('aria-valuenow', '50');
    await expect(page.getByRole('status').filter({ hasText: 'The first download may take a moment.' })).toContainText(
      `Once saved, other ${supplement ? 'airport entries' : 'plates'} in this regional book open much faster.`);
    await expect(page.locator('.procedure-download-amount')).toContainText('0.1 MB of 0.3 MB');
    await expect(page.locator('.procedure-page-stage canvas')).toBeHidden();
    await page.screenshot({ path: testInfo.outputPath('download-halfway.png') });
    if (!supplement) {
      await page.setViewportSize({ width: 375, height: 800 });
      await expectHalfwayLayout(meter);
      await page.setViewportSize({ width: 820, height: 1180 });
      await expectHalfwayLayout(meter);
      await page.getByRole('button', { name: 'Enter full screen' }).click();
      await page.setViewportSize({ width: 1180, height: 820 });
      await expectHalfwayLayout(meter);
      await page.getByRole('button', { name: 'Exit full screen' }).click();
      await page.setViewportSize({ width: 852, height: 393 });
      await expect(meter).toBeInViewport();
      await expect(page.locator('.procedure-download-amount')).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath('download-landscape.png') });
      await page.setViewportSize({ width: 393, height: 852 });
    }
    await page.getByRole('button', { name: 'Close plate', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show KSBA details', exact: true }).click();
    await opener.click();
    await expect(meter).toHaveAttribute('aria-valuenow', '50');
    await page.evaluate(() => (window as StreamingWindow).plateDownloadFixture.advance());
    await expect(meter).toHaveAttribute('aria-valuenow', '75');
    await page.evaluate(() => (window as StreamingWindow).plateDownloadFixture.finish());
    await expect(page.locator('.procedure-page-stage')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.procedure-page-stage canvas')).toBeVisible();
    await expect(page.locator('.procedure-cache-state')).toHaveText('Available offline');
    await expect(meter).toHaveCount(0);
    await page.getByRole('button', { name: 'Close plate', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Reopening the saved book must not start another download.
    await page.getByRole('button', { name: 'Show KSBA details', exact: true }).click();
    await opener.click();
    await expect(page.locator('.procedure-page-stage')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.procedure-page-stage canvas')).toBeVisible();
    await expect(page.getByRole('progressbar')).toHaveCount(0);
    expect(await page.evaluate(() => (window as StreamingWindow).plateDownloadFixture.requests)).toBe(1);
    // Both catalogs name book.pdf, but their relative URLs identify separate books.
    await page.getByRole('button', { name: 'Close plate', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show KSBA details', exact: true }).click();
    await page.getByRole('button', { name: supplement ? /TEST APPROACH/ : /Chart Supplement/ }).click();
    await expect(page.getByRole('progressbar', {
      name: supplement ? 'Downloading regional plates…' : 'Downloading Chart Supplement…',
    })).toHaveAttribute('aria-valuenow', '50');
    expect(await page.evaluate(() => (window as StreamingWindow).plateDownloadFixture.requests)).toBe(2);
    await page.evaluate(() => (window as StreamingWindow).plateDownloadFixture.finish());
    await expect(page.locator('.procedure-page-stage')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.procedure-page-stage canvas')).toBeVisible();
    await expect(page.locator('.procedure-cache-state')).toHaveText('Available offline');
  });
}
