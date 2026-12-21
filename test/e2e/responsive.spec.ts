import { test, expect, type Locator, type Page } from '@playwright/test';

test.use({ hasTouch: true });
test.beforeEach(async ({ request }) => { await request.post('/__test/reset'); });

async function openAirport(page: Page) {
  await page.getByLabel('Search navigation data').fill('KSBA');
  await page.locator('.search-results button').filter({ hasText: 'KSBA' }).click();
  await expect(page.locator('.feature-card')).toBeVisible();
}

async function compactIcon(control: Locator) {
  await expect(control).toHaveCSS('width', '32px');
  await expect(control).toHaveCSS('height', '32px');
}

async function touchTarget(control: Locator) {
  const box = (await control.boundingBox())!;
  // Translated panels can report 43.9999847 for a 44px control. Allow only
  // floating-point error, well below a CSS layout subpixel.
  expect(box.width).toBeGreaterThanOrEqual(44 - 0.001);
  expect(box.height).toBeGreaterThanOrEqual(44 - 0.001);
}

for (const hasTouch of [false, true]) test.describe(hasTouch ? 'touch' : 'mouse', () => {
  test.use({ hasTouch, viewport: hasTouch ? { width: 320, height: 568 } : { width: 1280, height: 900 } });

  test('Settings uses regular controls and AWC and NavLog share compact controls', async ({ page }) => {
    const style = (control: Locator) => control.evaluate(element => {
      const { height, fontSize, fontWeight, lineHeight, padding } = getComputedStyle(element);
      return { height, fontSize, fontWeight, lineHeight, padding };
    });
    const regular = { height: '44px', fontSize: '15px', fontWeight: '400', lineHeight: '21px', padding: '8px 12px' };
    const compact = { height: '32px', fontSize: '12px', fontWeight: '400', lineHeight: '18px', padding: '5px 8px' };
    const field = { ...compact, padding: '3px 6px', fontSize: hasTouch ? '16px' : '14px', lineHeight: hasTouch ? '24px' : '21px' };

    await page.goto('/');
    await page.getByLabel('Settings and offline downloads').click();
    expect(await style(page.getByRole('button', { name: 'About ZLayer' }))).toEqual(regular);
    expect(await style(page.getByRole('tab', { name: 'General' })))
      .toEqual({ ...regular, fontSize: '14px', fontWeight: '700', lineHeight: '19.6px' });
    // Browsers can report "normal" for the line height of a native select.
    expect(await style(page.getByRole('combobox', { name: 'FAA data cycle' })))
      .toMatchObject({ height: '44px', fontSize: '16px', fontWeight: '400', padding: '9px 10px' });
    expect(await style(page.locator('.reset-settings summary')))
      .toEqual({ ...regular, fontSize: '16px', fontWeight: '700', lineHeight: '22.4px', padding: '6px 0px' });
    await page.getByRole('tab', { name: 'Plugins' }).click();
    const plugin = page.locator('.plugin-list').getByRole('switch').first();
    expect(await style(plugin)).toEqual({ ...regular, padding: '8px 4px' });
    await expect(plugin.locator('.switch')).toHaveCSS('width', '44px');
    await expect(plugin.locator('.switch')).toHaveCSS('height', '26px');
    await page.getByLabel('Close settings').click();

    await page.getByRole('button', { name: 'Show NavLog' }).click();
    const departure = page.getByRole('button', { name: /^Estimated departure time UTC/ });
    expect(await style(departure)).toEqual(compact);
    expect(await style(page.getByRole('spinbutton', { name: 'Default cruise altitude ft MSL' }))).toEqual(field);
    await page.getByRole('button', { name: 'Hide NavLog' }).click();

    await page.getByRole('button', { name: 'Show AWC Weather toolbox' }).click();
    const weather = page.getByRole('switch', { name: 'Show AWC weather', exact: true });
    expect(await style(weather)).toEqual({ ...compact, padding: '4px' });
    await expect(weather.locator('.switch')).toHaveCSS('width', '27px');
    await expect(weather.locator('.switch')).toHaveCSS('height', '16px');
    await weather.click();
    expect(await style(page.getByRole('button', { name: 'Now', exact: true }))).toEqual(compact);
    const summary = page.locator('.awc-source-status > summary');
    await expect(summary).toHaveCSS('min-height', '32px');
    expect(await style(summary)).toMatchObject({ padding: '4px 0px', fontSize: '12px', fontWeight: '400', lineHeight: '18px' });
    const winds = page.getByRole('tab', { name: 'Winds' });
    expect(await style(winds)).toEqual({ ...compact, fontWeight: '700', padding: '5px 4px' });
    await winds.click();
    expect(await style(page.getByRole('combobox', { name: 'Forecast downloads' })))
      .toMatchObject({ height: '32px', fontSize: field.fontSize, fontWeight: '400', padding: '3px 6px' });
    expect(await style(page.getByRole('switch', { name: 'Show winds', exact: true }))).toEqual(compact);
  });
});

async function inside(control: Locator, bounds: { left: number; top: number; right: number; bottom: number }) {
  await expect.poll(async () => {
    const box = await control.boundingBox();
    return !!box && box.width > 0 && box.height > 0 && box.x >= bounds.left - 1 && box.y >= bounds.top - 1 &&
      box.x + box.width <= bounds.right + 1 && box.y + box.height <= bounds.bottom + 1;
  }).toBe(true);
}

for (const [width, height] of [
  [320, 568], [568, 320], // Smallest portrait and short landscape.
  [370, 400], [371, 400], // Narrow route labels.
  [600, 399], [600, 400], [601, 399], // Phone width and stacked-editor height.
  [640, 700], [641, 700], // Detail-panel placement.
  [880, 700], [881, 700], [1440, 900], // Compact shell and wide desktop.
] as const) {
  test(`search, cards and layer controls remain usable at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const input = page.getByLabel('Search navigation data');
    await expect(input).toBeVisible();
    // Reserve actual text space, after input padding, for an airport or fix.
    expect(await input.evaluate(element => {
      const css = getComputedStyle(element);
      return element.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    })).toBeGreaterThanOrEqual(140);
    const settings = page.getByLabel('Settings and offline downloads');
    await touchTarget(settings);
    const searchBox = (await input.boundingBox())!;
    const settingsBox = (await settings.boundingBox())!;
    expect(settingsBox.y).toBe(searchBox.y);
    expect(settingsBox.x).toBeGreaterThanOrEqual(searchBox.x + searchBox.width);
    await expect(page.getByRole('button', { name: 'About ZLayer', exact: true })).toBeHidden();
    await expect(page.getByRole('combobox', { name: 'FAA data cycle', exact: true })).toBeHidden();
    await settings.click();
    const cycle = page.getByRole('combobox', { name: 'FAA data cycle', exact: true });
    await expect(cycle.locator('option:checked')).toHaveText('Default · Latest');
    await cycle.scrollIntoViewIfNeeded();
    await touchTarget(cycle);
    await inside(cycle, { left: 0, top: 0, right: width, bottom: height });
    await expect(page.getByRole('button', { name: 'About ZLayer', exact: true })).toBeVisible();
    await page.getByLabel('Close settings').click();
    await expect(page.locator('.maplibregl-ctrl-zoom-in')).toBeVisible();
    const attribution = page.locator('.maplibregl-ctrl-attrib-inner');
    const attributionToggle = page.getByLabel('Toggle attribution');
    await expect(attribution).toBeHidden();
    await touchTarget(attributionToggle);
    await attributionToggle.click();
    await expect(attribution).toBeVisible();
    await expect(attribution).toContainText('FAA aeronautical data');
    await attributionToggle.press('Enter');
    await expect(attribution).toBeHidden();
    await touchTarget(page.locator('.maplibregl-ctrl-zoom-in'));
    await page.locator('.maplibregl-ctrl-zoom-in').click({ trial: true });
    await openAirport(page);
    await touchTarget(page.getByLabel('Add KSBA to end of route'));
    await compactIcon(page.getByLabel('Close detail'));
    const body = page.locator('.feature-card-content');
    expect((await body.boundingBox())!.height).toBeGreaterThanOrEqual(60);
    await page.getByRole('tab', { name: 'Plates', exact: true }).click();
    const plate = page.getByRole('button', { name: /TEST APPROACH/ });
    await plate.scrollIntoViewIfNeeded();
    const area = (await body.boundingBox())!;
    await inside(plate, { left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height });
    await page.getByLabel('Close detail').click();
    await page.getByRole('button', { name: 'Open map layers', exact: true }).click();
    await page.locator('.layer-popover').evaluate(element =>
      Promise.all(element.getAnimations().map(animation => animation.finished)));
    const layers = page.locator('.layer-popover-content');
    expect((await layers.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const initialArea = (await layers.boundingBox())!;
    await inside(layers.locator('.segmented-list button').first(), { left: initialArea.x, top: initialArea.y,
      right: initialArea.x + initialArea.width, bottom: initialArea.y + initialArea.height });
    const lastLayer = layers.getByRole('switch').last();
    await lastLayer.scrollIntoViewIfNeeded();
    const layerArea = (await layers.boundingBox())!;
    await inside(lastLayer, { left: layerArea.x, top: layerArea.y,
      right: layerArea.x + layerArea.width, bottom: layerArea.y + layerArea.height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('recommendations and settings respect safe areas in portrait and landscape', async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await page.setViewportSize({ width: 393, height: 852 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).fill('KSBA KSMO');
  await page.getByRole('button', { name: 'Advise', exact: true }).click();
  await inside(page.locator('.route-recommendations'), { left: 0, top: 59, right: 393, bottom: 818 });
  await compactIcon(page.getByLabel('Close recommendations'));
  const use = page.getByRole('button', { name: /^Use / }).first();
  await expect(use).toBeVisible();
  await expect(use).toHaveCSS('height', '32px');
  expect((await use.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await use.scrollIntoViewIfNeeded();
  await inside(use, { left: 0, top: 59, right: 393, bottom: 818 });
  await page.getByLabel('Close recommendations').click();
  await page.setViewportSize({ width: 568, height: 320 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 21, left: 44, right: 44 } });
  await page.getByRole('button', { name: 'Settings and offline downloads', exact: true }).click();
  await inside(page.locator('.settings-dialog'), { left: 44, top: 0, right: 524, bottom: 299 });
  await touchTarget(page.getByRole('button', { name: 'Close settings', exact: true }));
  await page.getByRole('button', { name: 'About ZLayer', exact: true }).click();
  await inside(page.getByRole('dialog', { name: 'About ZLayer' }), { left: 44, top: 0, right: 524, bottom: 299 });
  await expect(page.getByLabel('Close about dialog')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'About ZLayer' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'About ZLayer', exact: true })).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 744, height: 1133 });
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
  await page.getByRole('tab', { name: 'Offline', exact: true }).click();
  expect(await page.locator('.region-filters input').evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
  await session.detach();
});

test('visual viewport resizing keeps search and settings above the keyboard without chasing pinch zoom', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  // Desktop emulation has no OS keyboard. Change only the visual viewport, leaving
  // layout dimensions and media queries untouched, as mobile keyboards can do.
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), {
      width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1,
    });
    Object.defineProperty(window, 'visualViewport', { value: viewport });
  });
  await page.goto('/');
  await page.getByLabel('Search navigation data').fill('KS');
  await expect(page.locator('.search-results button').first()).toBeVisible();
  await page.evaluate(() => {
    Object.assign(visualViewport!, { height: 180, offsetTop: 30 });
    visualViewport!.dispatchEvent(new Event('resize'));
    visualViewport!.dispatchEvent(new Event('scroll'));
  });
  await inside(page.locator('.search-results'), { left: 0, top: 30, right: 393, bottom: 210 });
  const last = page.locator('.search-results button').last();
  await last.scrollIntoViewIfNeeded();
  await inside(last, { left: 0, top: 30, right: 393, bottom: 210 });
  await page.getByLabel('Clear search').click();
  await page.getByRole('button', { name: 'Settings and offline downloads', exact: true }).click();
  await inside(page.locator('.settings-dialog'), { left: 0, top: 30, right: 393, bottom: 210 });
  await page.getByLabel('Close settings').click();
  await page.evaluate(() => {
    Object.assign(visualViewport!, { height: innerHeight, offsetTop: 0 });
    visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await page.locator('.app-shell').boundingBox())!.height).toBe(852);
  await page.evaluate(() => {
    Object.assign(visualViewport!, { height: 426, width: 196.5, scale: 2, offsetTop: 50, offsetLeft: 20 });
    visualViewport!.dispatchEvent(new Event('resize'));
    visualViewport!.dispatchEvent(new Event('scroll'));
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.locator('.app-shell').boundingBox()).toEqual({ x: 0, y: 0, width: 393, height: 852 });
});
