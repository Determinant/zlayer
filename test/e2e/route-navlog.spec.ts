import { expect, test, type Page } from './route-test';
import { center, longRoute } from './route-editor-helpers';

async function showNavLog(page: Page) {
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.getByRole('region', { name: 'NavLog', exact: true })).toBeVisible();
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
}

test('route chips and NavLog retain distinct, matching waypoint type colors', async ({ page }, info) => {
  const entities = [
    ['KSFO', 'airports'], ['SUNOL', 'fixes'], ['OSI', 'navaids'], ['REIGA', 'ndb'], ['VPWAM', 'vfr-waypoints'],
  ] as const;
  await page.addInitScript(entities => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
    entries: [...entities.map(([text], index) => ({ id: `color-${index}`, text })), { id: 'invalid', text: 'UNKNOWN' }],
  })), entities);
  await page.goto('/test/browser/routes.html?entities');
  await showNavLog(page);
  const colors: string[] = [];
  for (const [ident, type] of entities) {
    const chip = page.locator('.route-token').filter({ hasText: new RegExp(`^${ident}$`) });
    const waypoint = page.getByRole('rowheader', { name: ident, exact: true }).locator('strong');
    await expect(chip).toHaveClass(new RegExp(`\\bis-${type}\\b`));
    const color = await chip.evaluate(element => getComputedStyle(element).color);
    await expect(waypoint).toHaveCSS('color', color);
    colors.push(color);
  }
  expect(new Set(colors).size).toBe(entities.length);
  await expect(page.locator('.route-token.is-unresolved')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.route-token.is-unresolved')).toHaveCSS('color', 'rgb(255, 178, 184)');
  await page.screenshot({ path: info.outputPath('route-entity-colors.png') });
});

test('NavLog follows edits and gaps, stays open on map interaction, and retains its tab when stowed', async ({ page }, info) => {
  await page.goto('/test/browser/routes.html?map');
  const bar = page.locator('.route-bar'), before = (await bar.boundingBox())!;
  const tab = page.getByRole('button', { name: 'Show NavLog', exact: true });
  await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.route-navlog tbody')).toHaveCount(0);
  await tab.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('NavLog rows', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(tab).toBeFocused();
  await showNavLog(page);
  const panel = page.getByRole('region', { name: 'NavLog', exact: true });
  await expect(panel.getByRole('cell', { name: 'Unmeasured segment', exact: true })).toBeVisible();
  await expect(panel.getByRole('columnheader', { name: 'Known (Time/NM/G)', exact: true })).toBeVisible();
  await page.locator('.map-canvas').click({ position: { x: 850, y: 500 } });
  await expect(panel).toBeVisible();
  const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
  await input.fill('KNUQ');
  await input.press('Enter');
  await expect(panel.getByRole('rowheader', { name: 'KNUQ', exact: true })).toBeVisible();
  await expect(panel.locator('.route-navlog-row')).toHaveCount(3);
  const bezel = page.getByRole('button', { name: 'Hide NavLog', exact: true });
  await bezel.click();
  await expect(panel).toBeHidden();
  await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Route actions', exact: true })).toBeFocused();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  expect((await bar.boundingBox())!.height).toBe(before.height);
  const hiddenRows = await page.locator('.route-navlog tbody').textContent();
  await input.fill('KSJC'); await input.press('Enter');
  expect(await page.locator('.route-navlog tbody').textContent(),
    'closed rows stay frozen through route edits').toBe(hiddenRows);
  await showNavLog(page);
  await expect(panel.locator('.route-navlog-row')).toHaveCount(4);
  await expect(page.getByLabel('NavLog rows', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Route actions', exact: true })).toBeFocused();
  await showNavLog(page);
  await page.screenshot({ path: info.outputPath('navlog-desktop.png') });
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Hide NavLog', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(tab).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Route actions', exact: true })).toBeFocused();
});

test('NavLog fits narrow and short viewports, keeps sticky headings, and leaves phone warnings readable', async ({ page }, info) => {
  await longRoute(page);
  await showNavLog(page);
  const scroll = page.getByLabel('NavLog rows', { exact: true });
  for (const size of [{ width: 1280, height: 900 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(size);
    await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(scroll).toHaveCSS('scrollbar-width', 'thin');
    await expect(scroll).toHaveCSS('scrollbar-color', 'rgba(119, 151, 172, 0.4) rgba(0, 0, 0, 0)');
    const bounds = await page.locator('.route-navlog').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(size.width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(size.height);
    const geometry = await scroll.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth,
      top: element.getBoundingClientRect().top, heading: element.querySelector('thead th')!.getBoundingClientRect().top }));
    if (size.width === 1280) expect(geometry.scroll).toBe(geometry.client);
    else {
      expect(geometry.scroll).toBeGreaterThan(geometry.client);
      await scroll.evaluate(element => { element.scrollLeft = element.scrollWidth; });
      await expect(page.getByRole('columnheader', { name: 'Total (Time/NM/G)', exact: true })).toBeInViewport();
    }
    expect(Math.abs(geometry.heading - geometry.top)).toBeLessThan(1);
    await page.screenshot({ path: info.outputPath(`navlog-${size.width}x${size.height}.png`) });
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
  await input.fill('UNKNOWN'); await input.press('Enter');
  await page.locator('.route-summary summary').click();
  const warning = page.locator('.route-issues li').first();
  await expect(warning).toContainText('UNKNOWN');
  await expect(warning).toBeInViewport({ ratio: 1 });
  expect(await warning.evaluate(element => {
    const box = element.getBoundingClientRect();
    return [box.left + 1, (box.left + box.right) / 2, box.right - 1].every(x =>
      [box.top + 1, (box.top + box.bottom) / 2, box.bottom - 1].every(y =>
        element.contains(document.elementFromPoint(x, y))));
  }), 'the warning remains above NavLog at its edges and center').toBe(true);
  await warning.click();
  await expect(page.getByRole('region', { name: 'NavLog', exact: true })).toBeVisible();
  await page.locator('.route-summary summary').click();
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Show NavLog', exact: true })).toBeInViewport({ ratio: 1 });
});

test('dragging the open NavLog bezel resizes without toggling or shrinking below the default', async ({ page }) => {
  await longRoute(page);
  await showNavLog(page);
  const panel = page.getByRole('region', { name: 'NavLog', exact: true });
  const bezel = page.getByRole('button', { name: 'Hide NavLog', exact: true });
  const drag = async (delta: number) => {
    const { x, y } = await center(bezel);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + delta, { steps: 5 });
    await page.mouse.up();
    await expect(bezel).toBeInViewport({ ratio: 1 });
  };
  await expect(panel).toHaveCSS('height', '350px');
  await drag(120);
  await expect(panel).toHaveCSS('height', '470px');
  await bezel.click();
  await expect(panel).toBeHidden();
  await showNavLog(page);
  await expect(panel).toHaveCSS('height', '470px');
  await drag(-180);
  await expect(panel).toHaveCSS('height', '350px');
  await bezel.press('ArrowDown');
  await expect(panel).toHaveCSS('height', '382px');
  await bezel.press('Home');
  await expect(panel).toHaveCSS('height', '350px');
  await drag(410);
  const bounds = (await panel.boundingBox())!;
  expect(Math.abs(page.viewportSize()!.height - bounds.y - bounds.height - 52)).toBeLessThanOrEqual(1);
});

test('empty routes remain useful and reduced motion still opens and closes cleanly', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/test/browser/routes.html');
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Clear Route', exact: true }).click();
  await showNavLog(page);
  await expect(page.getByText('Add waypoints to build a NavLog.')).toBeVisible();
  const panel = page.getByRole('region', { name: 'NavLog', exact: true });
  const emptyHeight = (await panel.boundingBox())!.height;
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).press('ArrowDown');
  expect((await panel.boundingBox())!.height).toBe(emptyHeight);
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transition-duration', '1e-05s');
  const input = page.getByRole('textbox', { name: 'Add route waypoint', exact: true });
  await input.fill('KSFO KSJC');
  await input.press('Enter');
  await expect(page.getByRole('region', { name: 'NavLog', exact: true }).getByRole('rowheader')).toHaveCount(2);
  await expect(page.locator('.navlog-course-cell').filter({ hasText: /^\d{3}°M \/ \d{3}°T$/ })).toHaveCount(1);
  await expect(page.locator('.navlog-course-cell').last()).toHaveAttribute('title', /^True course \d{3}°T/);
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Route navigation log' })).toBeHidden();
});

test.describe('touch NavLog', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('the drawer follows a touch drag, fits short landscape and restores its height on return', async ({ page }) => {
    await longRoute(page);
    await showNavLog(page);
    const panel = page.getByRole('region', { name: 'NavLog', exact: true });
    const bezel = page.getByRole('button', { name: 'Hide NavLog', exact: true });
    const { x, y } = await center(bezel);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 100 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(panel).toHaveCSS('height', '450px');
    await page.setViewportSize({ width: 568, height: 320 });
    await expect(bezel).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(panel).toHaveCSS('height', '450px');
    await bezel.tap();
    await expect(panel).toBeHidden();
  });

  test('the bezel stays reachable with a full touch target', async ({ page }, info) => {
    await longRoute(page);
    const panel = page.getByRole('region', { name: 'NavLog', exact: true });
    const tab = page.getByRole('button', { name: 'Show NavLog', exact: true });
    for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
      await page.setViewportSize(size);
      await expect(panel).toBeHidden();
      await expect(tab).toBeInViewport({ ratio: 1 });
      await expect(tab).toHaveCSS('width', '64px');
      await expect(tab).toHaveCSS('height', '44px');
      await expect(tab).toHaveAttribute('aria-expanded', 'false');
      await expect.poll(() => tab.evaluate(element => Math.abs(element.getBoundingClientRect().top
        - element.closest('.route-navlog')!.getBoundingClientRect().top))).toBeLessThan(1);
      await page.screenshot({ path: info.outputPath(`navlog-stowed-touch-${size.width}.png`) });
      await tab.tap();
      await expect(panel).toBeVisible();
      const bezel = page.getByRole('button', { name: 'Hide NavLog', exact: true });
      await expect(bezel).toHaveCSS('height', '44px');
      await expect(bezel).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
      await bezel.tap();
      await expect(panel).toBeHidden();
      await expect(tab).toBeFocused();
      await tab.tap();
      await expect(panel).toBeVisible();
      await bezel.tap();
    }
  });
});
