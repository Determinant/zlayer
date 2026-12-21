import { test, expect, type Page } from './route-test';
import type {} from '../browser/wind-probe';
import { gridFixture } from '../fixtures/awc-grids';
import { WEATHER_NOW } from '../fixtures/awc-advisories';

async function seed(page: Page, cruiseAltitudeFt = 11500, middle = '370000N1210000W') {
  await page.addInitScript(({ cruiseAltitudeFt, middle }) => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
    entries: [{ id: 'a', text: '370000N1220000W' }, { id: 'b', text: middle }, { id: 'c', text: '370000N1200000W' }],
    profile: { cruiseAltitudeFt, crossings: [], legs: [], aircraft: { id: 'test', name: 'Wind test', cruiseTasKt: 120, cruiseFuelGph: 8,
      climb: { cruise: { iasKt: 80, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } },
  })), { cruiseAltitudeFt, middle });
}

async function showNavLog(page: Page) {
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
}

async function showDepartureClimb(page: Page) {
  await page.getByRole('button', { name: 'Edit altitude at 370000N1220000W', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '370000N1220000W altitude', exact: true });
  await dialog.getByLabel('Crossing maximum ft MSL').fill('0');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  return { totals, climb: page.locator('.profile-flight').first() };
}

const windCalls = (page: Page) => page.evaluate(() => window.windProbe.calls.length);
const finishRefresh = (page: Page) => page.evaluate(() => {
  window.windProbe.deferred = false;
  window.windProbe.calls.at(-1)!.resolve();
});

async function open(page: Page, { unloaded = false, panel = false } = {}) {
  await seed(page);
  await page.goto(`/test/browser/routes.html?profile&profile-probe&wind-probe${unloaded ? '&wind-unloaded' : ''}${panel ? '&profile-panel' : ''}`);
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', unloaded ? 'No wind data · still-air estimate' : 'Forecast winds');
  await showNavLog(page);
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
}

test('cruise targets show time-weighted wind coverage and flag only differing estimates', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.windProbe.hasCoverage = p => p.altitudeFt === 11500 || p.altitudeFt === 9500 && p.coordinate[0] < -121;
  });
  const compare = page.locator('.profile-compare');
  await compare.locator('summary').click();
  const row = (ft: string) => compare.locator('.profile-estimate').filter({ hasText: `${ft} ft` });
  await expect(row('11,500')).toContainText('100% wind coverage');
  await expect(row('9,500')).toContainText('46% wind coverage');
  await expect(row('13,500')).toContainText('0% wind coverage');
  await expect(compare.getByText(/Wind coverage differs/)).toHaveCount(2);
  await expect(row('11,500')).not.toContainText('Wind coverage differs');
  await expect(compare.getByRole('button', { name: /^Use / })).toHaveCount(2);
  await page.evaluate(() => { window.windProbe.hasCoverage = () => true; window.windProbe.update(); });
  await expect(compare.locator('.profile-estimate').filter({ hasText: '100% wind coverage' })).toHaveCount(3);
  await expect(compare.getByText(/Wind coverage differs/)).toHaveCount(0);
});

test('late comparisons share Now, refresh together and stop comparing after a failed refresh', async ({ page }) => {
  const start = Date.UTC(2026, 8, 21, 12, 0, 15);
  await page.clock.setFixedTime(start);
  await open(page);
  await page.evaluate(() => { window.windProbe.calls.length = 0; window.windProbe.time(null); });
  await expect.poll(() => windCalls(page)).toBeGreaterThan(0);
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await page.clock.setFixedTime(start + 240_000);
  const compare = page.locator('.profile-compare');
  await compare.locator('summary').click();
  const times = async () => {
    await expect(compare.locator('.profile-estimate').filter({ hasText: 'Forecast winds' })).toHaveCount(3);
    return page.evaluate(() => [9500, 11500, 13500].map(ft =>
      window.windProbe.calls.find(call => call.points[0]?.altitudeFt === ft)?.points[0]?.time));
  };
  const first = await times();
  expect(first[0]).toBeDefined();
  expect(first).toEqual(Array(3).fill(first[0]));
  await page.evaluate(() => { window.windProbe.calls.length = 0; });
  await page.getByRole('button', { name: /^Estimated departure time UTC/ }).click();
  await page.getByRole('button', { name: 'Set departure to Now' }).click();
  await expect.poll(() => windCalls(page)).toBeGreaterThan(0);
  expect(await times()).toEqual(Array(3).fill(first[0]! + 240_000));
  await page.evaluate(() => { window.windProbe.calls.length = 0; window.windProbe.deferred = true; window.windProbe.update(); });
  await expect.poll(() => windCalls(page)).toBe(1);
  await page.evaluate(() => window.windProbe.calls[0]!.reject('failed'));
  await expect(compare).toContainText('Comparison unavailable');
  await expect(compare.getByRole('button')).toHaveCount(0);
  await expect(totals).toHaveAttribute('title', /refresh failed/);
});

test('a different preview run requires a shared retry and closing cancels both pending previews', async ({ page }) => {
  await open(page);
  const compare = page.locator('.profile-compare'), toggle = compare.locator('summary');
  await page.evaluate(() => { window.windProbe.runTime += 3600_000; });
  await toggle.click();
  await expect(compare.getByText(/Different forecast/)).toHaveCount(2);
  await expect(compare.getByRole('button', { name: /^Use / })).toHaveCount(0);
  await compare.getByRole('button', { name: 'Retry wind comparison at 9,500 ft' }).click();
  await expect(compare.getByRole('button', { name: /^Use / })).toHaveCount(2);
  expect(await page.evaluate(() => window.windProbe.retries)).toBe(1);
  await toggle.click();
  await expect(compare.locator('.profile-estimate')).toHaveCount(0);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.calls.length = 0; });
  await toggle.click();
  await expect.poll(() => windCalls(page)).toBe(2);
  await toggle.click();
  await expect.poll(() => page.evaluate(() => window.windProbe.calls.every(call => call.signal.aborted))).toBe(true);
});

test('cruise comparisons request wind only on demand and preserve manual crossing limits', async ({ page }, testInfo) => {
  await open(page);
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  await page.getByLabel('Crossing maximum ft MSL').fill('10500');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
  await page.locator('.profile-disclosure[open] > summary').click();
  const before = await windCalls(page);
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  const compare = page.locator('.profile-compare');
  await expect(compare).toBeVisible();
  expect(await windCalls(page)).toBe(before);
  await compare.locator('summary').click();
  await expect(compare.locator('.profile-estimate').filter({ hasText: 'Forecast winds' })).toHaveCount(3);
  expect(await windCalls(page)).toBeGreaterThan(before);
  const estimate = compare.locator('.profile-estimate').first();
  await expect(estimate.locator('strong')).toHaveCSS('font-size', '12px');
  await expect(estimate.locator('div').first()).toHaveCSS('font-size', '12px');
  await expect(estimate).toHaveCSS('line-height', '18px');
  await expect(estimate.locator('.ui-meta').first()).toHaveCSS('font-size', '11px');
  await page.setViewportSize({ width: 320, height: 568 });
  await compare.locator('summary').evaluate(summary => summary.scrollIntoView({ block: 'start' }));
  expect(await compare.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('cruise-targets-320.png') });
  const field = page.getByLabel('Default cruise altitude ft MSL');
  await expect(field).toHaveValue('11500');
  await compare.getByRole('button', { name: 'Use 9,500 ft cruise target' }).click();
  await expect(field).toHaveValue('9500');
  await page.getByRole('button', { name: 'Edit altitude at 370000N1210000W', exact: true }).click();
  await expect(page.getByLabel('Crossing maximum ft MSL')).toHaveValue('10500');
});

test.describe('ETD editing', () => {
  test.use({ timezoneId: 'America/Los_Angeles', hasTouch: true });

  function departureControls(page: Page) {
    const dialog = page.getByRole('dialog', { name: 'Departure', exact: true });
    return {
      etd: page.getByRole('button', { name: /^Estimated departure time UTC/ }),
      dialog,
      local: dialog.getByRole('button', { name: 'Local', exact: true }),
      utc: dialog.getByRole('button', { name: 'UTC', exact: true }),
      preview: dialog.locator('output'),
      date: dialog.getByLabel('Date', { exact: true }),
      time: dialog.getByLabel('Time', { exact: true }),
      apply: dialog.getByRole('button', { name: 'Apply' }),
      now: dialog.getByRole('button', { name: 'Set departure to Now' }),
    };
  }

  test('NavLog ETD keeps arbitrary UTC minutes, interpolates winds and shares the Weather timeline', async ({ page, request }) => {
    await request.post('/__test/reset');
    await request.post('/__test/awc-grids', { data: { products: [gridFixture('clouds'), gridFixture('winds')] } });
    await seed(page, 6500); await page.clock.install({ time: WEATHER_NOW });
    await page.goto('/');
    await expect(page.locator('.app-shell')).toHaveAttribute('aria-busy', 'false');
    await page.getByRole('button', { name: 'Show AWC Weather toolbox', exact: true }).click();
    await page.getByRole('switch', { name: 'Show AWC weather', exact: true }).click();
    await page.getByRole('tab', { name: 'Cloud', exact: true }).click();
    await page.getByRole('combobox', { name: 'Forecast overlay', exact: true }).selectOption('cloudCover');
    await expect(page.locator('.awc-grid-status')).toContainText('Valid ');
    await showNavLog(page);
    const { etd, dialog, time, now, apply } = departureControls(page);
    const timeline = page.getByRole('slider', { name: 'Weather forecast time' });
    await expect(etd).toHaveText('2026-09-22 21:00');
    await expect(page.getByRole('button', { name: 'Set departure to Now' })).toHaveCount(0);
    await expect(page.getByText('UTC · Synced with Weather', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    const speeds = await page.locator('.navlog-speed-cell').allTextContents();
    await etd.click();
    await expect(now).toHaveAttribute('aria-pressed', 'true');
    await expect(time).toHaveValue('14:00');
    await time.fill('14:37'); await apply.click();
    await expect(etd).toHaveText('2026-09-22 21:37');
    await expect(timeline).toHaveAttribute('aria-valuetext', 'Sep 22 · 21:37Z');
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    await expect(page.locator('.route-navlog-heading [role="status"]')).toHaveAttribute('title', /Departure 2026-09-22 21:37Z/);
    expect(await page.locator('.navlog-speed-cell').allTextContents()).not.toEqual(speeds);
    await page.locator('.awc-time-controls').getByRole('button', { name: 'Now', exact: true }).click();
    await expect(etd).toHaveText('2026-09-22 21:00');
    await page.getByRole('button', { name: 'Next weather time', exact: true }).click();
    await expect(etd).toHaveText('2026-09-22 22:00');
    await page.clock.fastForward(65 * 60_000);
    await expect(timeline).toHaveAttribute('aria-valuetext', 'Sep 22 · 22:00Z');
    await expect(etd).toHaveText('2026-09-22 22:05');
    await expect(page.getByText('UTC · Weather history · ETD Now', { exact: true })).toBeVisible();
    await etd.click(); await now.click();
    await expect(dialog).toHaveCount(0);
    await expect(timeline).toHaveAttribute('aria-valuetext', /Now · Sep 22 · 22:05Z/);
    await expect(page.getByText('UTC · Synced with Weather', { exact: true })).toBeVisible();
  });

  test('ETD toggles between device time and UTC across midnight without committing edits', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.clock.install({ time: Date.UTC(2026, 8, 21, 12, 2, 13) });
    await open(page);
    const { etd, dialog, date, time, apply, local, utc, preview } = departureControls(page);
    const calls = await windCalls(page);
    await etd.tap();
    await expect(local).toHaveAttribute('aria-pressed', 'true');
    await expect(date).toHaveValue('2026-09-21');
    await expect(time).toHaveValue('05:00');
    await time.fill('05:01');
    await apply.tap();
    await expect(dialog.getByRole('alert')).toContainText('ETD cannot be in the past');
    await time.fill('17:17');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(preview).toHaveText('Sep 21 · 17:17 PDT (Sep 22 · 00:17Z)');
    await expect(apply).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath('etd-picker-320.png') });
    await utc.tap();
    await expect(utc).toHaveAttribute('aria-pressed', 'true');
    await expect(date).toHaveValue('2026-09-22');
    await expect(time).toHaveValue('00:17');
    await expect(preview).toHaveText('Sep 22 · 00:17Z / Sep 21 · 17:17 PDT');
    await page.screenshot({ path: testInfo.outputPath('etd-utc-320.png') });
    await local.tap();
    await expect(date).toHaveValue('2026-09-21');
    await expect(time).toHaveValue('17:17');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(etd).toBeFocused();
    await expect(etd).toHaveText('2026-09-21 12:00');
    expect(await windCalls(page)).toBe(calls);
    await etd.press('Enter');
    await utc.tap();
    await date.fill('2026-09-22');
    await time.fill('00:17');
    await page.evaluate(() => window.windProbe.republish());
    await apply.tap();
    await expect(etd).toHaveText('2026-09-22 00:17');
    await expect.poll(() => windCalls(page)).toBeGreaterThan(calls);
    await etd.tap();
    await expect(local).toHaveAttribute('aria-pressed', 'true');
    await expect(date).toHaveValue('2026-09-21');
    await expect(time).toHaveValue('17:17');
    await time.fill('13:15');
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await expect(etd).toHaveText('2026-09-22 00:17');
    await etd.tap();
    await page.evaluate(() => window.windProbe.connection.deactivate());
    await expect(dialog).toHaveCount(0);
    await expect(etd).toBeDisabled();
  });

  test('ETD rejects a skipped local hour and preserves both occurrences of a repeated hour', async ({ page }) => {
    await page.clock.install({ time: Date.UTC(2026, 8, 21, 12) });
    await open(page);
    const { etd, dialog, date, time, apply, local, utc, preview } = departureControls(page);
    const calls = await windCalls(page);
    await etd.click();
    await date.fill('2027-03-14'); await time.fill('02:30'); await apply.click();
    await expect(dialog.getByRole('alert')).toContainText('This local time does not exist');
    expect(await windCalls(page)).toBe(calls);
    await date.fill('2026-11-01'); await time.fill('01:30');
    await expect(preview).toContainText('01:30 PDT (08:30Z)');
    await utc.click();
    await expect(time).toHaveValue('08:30');
    await time.fill('09:30'); await local.click();
    await expect(time).toHaveValue('01:30');
    await expect(preview).toContainText('01:30 PST (09:30Z)');
    await time.fill('01:35'); await apply.click();
    await expect(etd).toHaveText('2026-11-01 09:35');
    await etd.click();
    await expect(preview).toContainText('01:35 PST (09:35Z)');
    await utc.click();
    await expect(time).toHaveValue('09:35');
  });

  test.describe('device east of UTC', () => {
    test.use({ timezoneId: 'Asia/Kathmandu' });
    test('ETD uses the correct calendar day and fractional offset for each clock', async ({ page }) => {
      await page.clock.install({ time: Date.UTC(2026, 8, 21, 20) });
      await open(page);
      await page.evaluate(() => window.windProbe.time(null));
      const { etd, date, time, apply, local, utc } = departureControls(page);
      await expect(etd).toHaveText('2026-09-21 20:00');
      await etd.click();
      await expect(date).toHaveAttribute('min', '2026-09-22');
      await expect(date).toHaveValue('2026-09-22');
      await expect(time).toHaveValue('01:45');
      await time.fill('02:11'); await utc.click();
      await expect(date).toHaveAttribute('min', '2026-09-21');
      await expect(date).toHaveValue('2026-09-21');
      await expect(time).toHaveValue('20:26');
      await local.click(); await apply.click();
      await expect(etd).toHaveText('2026-09-21 20:26');
    });
  });

  test('ETD controls align with Cruise and stay usable on compact screens', async ({ page }, testInfo) => {
    const time = Date.UTC(2026, 8, 21, 12);
    await page.clock.install({ time }); await open(page);
    const { etd, dialog, time: pickerTime, apply, now } = departureControls(page);
    // Edit once on the narrowest phone. Check the same value across the
    // short landscape, 600px layout boundary and both profile toolbar layouts.
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(etd).toBeEnabled();
    await expect(page.locator('.profile-departure button')).toHaveCount(1);
    await expect(page.locator('.profile-departure input')).toHaveCount(0);
    await expect(etd).toHaveAttribute('aria-haspopup', 'dialog');
    await etd.tap(); await pickerTime.fill('06:17'); await apply.tap();
    for (const [width, height] of [[320, 568], [393, 852], [600, 700], [601, 700],
      [640, 700], [744, 1133], [832, 906], [1440, 900], [568, 320]] as const) {
      await page.setViewportSize({ width, height });
      await expect(etd).toHaveText('2026-09-21 13:17');
      await expect(etd).toBeInViewport({ ratio: 1 });
      await expect(etd).toHaveCSS('height', '32px');
      await expect(etd).toHaveCSS('font-size', '12px');
      expect(await page.locator('.profile-toolbar').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const bounds = (await etd.boundingBox())!;
      const cruise = (await page.getByLabel('Default cruise altitude ft MSL').boundingBox())!;
      const aircraft = (await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).boundingBox())!;
      const summary = page.locator('.profile-disclosure > summary');
      await expect(summary).toHaveCSS('height', '32px');
      await expect(summary).toHaveCSS('font-size', '12px');
      const disclosure = (await summary.boundingBox())!;
      const profile = (await page.locator('.navlog-profile').boundingBox())!;
      const toolbar = (await page.locator('.profile-toolbar').boundingBox())!;
      expect(disclosure.x).toBeCloseTo(profile.x + 12, 0);
      expect(disclosure.width).toBeCloseTo(profile.width - 24, 0);
      expect(disclosure.y).toBeCloseTo(toolbar.y + toolbar.height, 0);
      if (profile.width <= 720) expect(aircraft.width).toBe(32);
      const note = (await page.locator('.profile-departure small').boundingBox())!;
      expect(note.height).toBeLessThanOrEqual(17);
      expect(aircraft.y).toBeCloseTo(cruise.y, 0);
      expect(aircraft.x).toBeGreaterThanOrEqual(bounds.x + bounds.width + 8);
      expect(bounds.x).toBeGreaterThanOrEqual(cruise.x + cruise.width + 8);
      expect(bounds.y).toBeCloseTo(cruise.y, 0); expect(bounds.height).toBeCloseTo(cruise.height, 0);
      expect(await etd.evaluate(element => {
        const style = getComputedStyle(element), context = document.createElement('canvas').getContext('2d')!;
        context.font = style.font;
        return context.measureText(element.textContent!).width + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) <= element.clientWidth;
      })).toBe(true);
      if ([320, 393, 568, 601, 744, 1440].includes(width)) await page.screenshot({ path: testInfo.outputPath(`navlog-etd-${width}.png`) });
    }
    const row = page.locator('.route-navlog-row').first();
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await etd.click(); await expect(now).toBeInViewport({ ratio: 1 });
    await now.click(); await expect(etd).toHaveText('2026-09-21 12:00');
    // The live visual viewport can shrink without changing layout media queries.
    await page.setViewportSize({ width: 393, height: 852 });
    await page.evaluate(() => document.documentElement.style.setProperty('--viewport-height', '450px'));
    const panel = (await page.locator('.route-navlog-panel').boundingBox())!;
    expect(panel.height).toBeGreaterThanOrEqual(220); expect(panel.y + panel.height).toBeLessThanOrEqual(450);
    await expect(etd).toBeInViewport();
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await page.evaluate(() => document.documentElement.style.removeProperty('--viewport-height'));
    await page.evaluate(time => window.windProbe.time(time + 3600000), time);
    await expect(etd).toHaveText('2026-09-21 13:00');
    await page.evaluate(() => window.windProbe.connection.deactivate());
    await expect(etd).toBeDisabled(); await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Enable AWC Weather', { exact: true })).toBeVisible();
    await page.evaluate(() => window.windProbe.connection.activate());
    await expect(etd).toBeEnabled(); await expect(etd).toHaveText('2026-09-21 13:00');
    await page.setViewportSize({ width: 320, height: 568 });
    await etd.tap(); await pickerTime.fill(''); await apply.tap();
    await expect(dialog.getByRole('alert')).toHaveText('Choose a valid date and time.');
    await expect(dialog.getByRole('alert')).toBeInViewport();
    await expect(now).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath('navlog-etd-error-320.png') });
  });

  test('ETD preserves drafts across refreshes and Now immediately restores the live clock', async ({ page }) => {
    await page.clock.install({ time: Date.UTC(2026, 8, 21, 12, 2, 13) }); await open(page);
    const { etd, dialog, date, time, apply, now } = departureControls(page);
    const calls = await windCalls(page);
    await etd.click();
    await date.fill('2026-09-22'); await time.fill('03:19');
    await page.evaluate(() => window.windProbe.republish());
    await expect(date).toHaveValue('2026-09-22'); await expect(time).toHaveValue('03:19');
    expect(await windCalls(page)).toBe(calls);
    await apply.click();
    await expect(etd).toHaveText('2026-09-22 10:19');
    await expect.poll(() => windCalls(page)).toBeGreaterThan(calls);
    expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(Date.UTC(2026, 8, 22, 10, 19));
    await etd.click();
    await expect(now).toHaveAttribute('aria-pressed', 'false');
    await time.fill('');
    await now.tap();
    await expect(dialog).toHaveCount(0);
    await expect(etd).toHaveText('2026-09-21 12:02');
    await page.clock.fastForward(73_000);
    await expect(etd).toHaveText('2026-09-21 12:03');
    const editedAt = await page.evaluate(() => Date.now());
    const cruise = page.getByLabel('Default cruise altitude ft MSL');
    await cruise.fill('12000'); await cruise.press('Enter');
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(editedAt);
    await page.clock.fastForward(5000);
    await etd.click();
    await expect(now).toHaveAttribute('aria-pressed', 'true');
    const clickedAt = await page.evaluate(() => Date.now());
    await now.click();
    await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.points[0]!.time)).toBeGreaterThanOrEqual(clickedAt);
  });
});

test('wind bridge updates headings, GS and shared totals; unload and stale responses are safe', async ({ page }) => {
  await open(page);
  const totals = page.getByLabel('Route totals'), heading = page.getByRole('columnheader', { name: 'MH/TC', exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'GS/Wind', exact: true })).toBeVisible();
  const navigation = page.locator('.navlog-course-cell').last();
  const initialHeading = await navigation.locator('span').first().innerText();
  const course = await navigation.locator('span').last().innerText();
  await expect(page.locator('.navlog-speed-cell .navlog-wind').first()).toBeVisible();
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Tailwind: 20 kt/);
  await expect(page.locator('.navlog-wind').first()).toHaveClass(/is-tailwind/);
  await expect(page.locator('.navlog-wind-arrow').first()).toBeVisible();
  const tailColor = await page.locator('.navlog-wind').first().evaluate(element => getComputedStyle(element).color);
  const initial = await totals.innerText();
  await expect(page.locator('.route-navlog-heading')).not.toContainText('fixes');
  const last = page.locator('.route-navlog-row').last();
  const minutes = await last.locator('.navlog-time').last().innerText();
  const fuel = await last.locator('.navlog-gallons').last().innerText();
  await expect(totals).toContainText(minutes); await expect(totals).toContainText(fuel);
  const requested = await page.evaluate(() => window.windProbe.calls.at(-1)!.points.map(p => p.time));
  expect(requested.at(-1)! - requested[0]!).toBeGreaterThan(35 * 60_000);
  await page.evaluate(() => { window.windProbe.wind = { eastKt: -20, northKt: -10 }; window.windProbe.update(); });
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Headwind: 20 kt/);
  await expect(page.locator('.navlog-wind').first()).toHaveClass(/is-headwind/);
  expect(await page.locator('.navlog-wind').first().evaluate(element => getComputedStyle(element).color)).not.toBe(tailColor);
  expect(await totals.innerText()).not.toBe(initial);
  await expect(navigation.locator('span').last()).toHaveText(course);
  await expect(navigation.locator('span').first()).not.toHaveText(initialHeading);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  await expect.poll(() => page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
  const pending = await page.evaluate(() => window.windProbe.calls.length - 1);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.wind = null; window.windProbe.time(Date.UTC(2026, 8, 22)); });
  await expect(totals).toHaveAttribute('title', 'Still air · outside wind coverage');
  await page.evaluate(index => window.windProbe.calls[index]!.resolve(), pending);
  expect(await page.evaluate(index => window.windProbe.calls[index]!.signal.aborted, pending)).toBe(true);
  await expect(totals).toHaveAttribute('title', 'Still air · outside wind coverage');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('returning to a previous departure cannot resurrect a superseded flight', async ({ page }) => {
  await open(page);
  const totals = page.getByLabel('Route totals');
  const before = await totals.innerText();
  const initial = Date.UTC(2026, 8, 21, 12);
  await page.evaluate(t => { window.windProbe.deferred = true; window.windProbe.time(t + 3_600_000); }, initial);
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  const call = await page.evaluate(() => window.windProbe.calls.length - 1);
  await page.evaluate(t => window.windProbe.time(t), initial);
  await expect.poll(() => page.evaluate(i => window.windProbe.calls[i]!.signal.aborted, call)).toBe(true);
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await expect(totals).not.toHaveText(before, { useInnerText: true });
  await page.evaluate(i => { window.windProbe.calls[i]!.resolve(); window.windProbe.calls.at(-1)!.reject('Offline'); }, call);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('zero-distance visits do not turn full forecast coverage into partial coverage', async ({ page }) => {
  await seed(page, 11500, '370000N1220000W');
  await page.goto('/test/browser/routes.html?profile&profile-probe&wind-probe');
  await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
});

test('unchanged wind context publications leave the settled flight and profile stable', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const calls = await windCalls(page);
  await page.getByRole('spinbutton', { name: 'Default cruise altitude ft MSL' }).focus();
  const totals = await page.getByLabel('Route totals').innerText();
  for (let second = 0; second < 10; second++) {
    await page.evaluate(() => window.windProbe.republish());
    await page.clock.runFor(1000);
    await expect(page.getByLabel('Route totals')).toHaveAttribute('title', 'Forecast winds');
    await expect(page.getByLabel('Route totals')).toHaveText(totals, { useInnerText: true });
    expect(await windCalls(page)).toBe(calls);
  }
  await expect(page.locator('.profile-caption')).toContainText('ISA performance estimate');
});

test('unchanged altitude controls and background wind refresh preserve the first climb', async ({ page }) => {
  await page.clock.install();
  await open(page, { panel: true });
  await page.evaluate(() => window.windProbe.time(null));
  const { totals, climb } = await showDepartureClimb(page);
  const zoom = page.getByRole('slider', { name: 'Profile horizontal zoom' });
  await zoom.fill('20');
  await page.clock.runFor(100);
  const initial = (await climb.getAttribute('d'))!;
  const initialTotals = await totals.innerText();
  const metadata = page.locator('.route-navlog-heading [role="status"]');
  await page.getByRole('tab', { name: 'Clearance', exact: true }).click();
  const calls = await page.evaluate(() => { window.windProbe.deferred = true; return window.windProbe.calls.length; });
  for (const input of [page.getByLabel('Default cruise altitude ft MSL'), page.getByRole('spinbutton', { name: 'Cruise altitude', exact: true })]) {
    await input.focus(); await input.press('Enter');
    await page.clock.runFor(100);
    expect(await windCalls(page)).toBe(calls);
    await expect(totals).toHaveAttribute('title', 'Forecast winds');
    await expect(climb).toHaveAttribute('d', initial);
  }
  for (const trigger of ['revision', 'clock']) {
    const calls = await windCalls(page), provenance = (await metadata.getAttribute('title'))!;
    await page.evaluate(() => { window.windProbe.deferred = true; });
    if (trigger === 'revision') await page.evaluate(() => window.windProbe.update());
    else await page.clock.fastForward(300_001);
    await expect.poll(() => windCalls(page)).toBeGreaterThan(calls);
    await expect(climb).toHaveAttribute('d', initial);
    await expect(totals).toHaveText(initialTotals, { useInnerText: true });
    await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
    expect((await metadata.getAttribute('title'))!.replace(' · refreshing winds', '')).toBe(provenance);
    await finishRefresh(page);
    await expect(totals).toHaveAttribute('title', 'Forecast winds');
    await expect(climb).toHaveAttribute('d', initial);
    if (trigger === 'clock') await expect(metadata).not.toHaveAttribute('title', provenance);
  }
  // A changed forecast replaces the whole solution once, after all iterations.
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.wind = { eastKt: -20, northKt: 10 }; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await expect(climb).toHaveAttribute('d', initial);
  await finishRefresh(page);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).not.toHaveAttribute('d', initial);
  await expect(zoom).toHaveAttribute('aria-valuetext', '2.0 times zoom');
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.time(Date.UTC(2026, 8, 22)); });
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await finishRefresh(page);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  // Foreground edits and provider revocation must never keep an obsolete path.
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
});

test('the full app keeps a settled wind solution stable between five-minute refreshes', async ({ page, request }) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await seed(page, 6500);
  await page.clock.install({ time: WEATHER_NOW });
  const downloads: string[] = [];
  page.on('request', request => { if (/\/api\/weather\/grids\//.test(request.url())) downloads.push(request.url()); });
  await page.goto('/');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds', { timeout: 30_000 });
  await showNavLog(page);
  // Observe even transient Loading-winds publications, not only the final DOM.
  const changes = page.evaluate(() => new Promise<string[]>(resolve => {
    const target = document.querySelector('[aria-label="Route totals"]')!;
    const values: string[] = [];
    const observer = new MutationObserver(records => { for (const record of records) values.push(record.oldValue ?? ''); });
    observer.observe(target, { attributes: true, attributeFilter: ['title'], attributeOldValue: true });
    setTimeout(() => { observer.disconnect(); resolve(values); }, 30_000);
  }));
  const initial = await totals.innerText(), acquired = downloads.length;
  await page.clock.runFor(30_100);
  expect(await changes).toEqual([]);
  await expect(totals).toHaveText(initial, { useInnerText: true });
  expect(downloads.length).toBe(acquired);
  expect(downloads.filter(url => url.endsWith('/winds.json'))).toHaveLength(1);
  await page.clock.fastForward(300_001);
  await expect.poll(() => downloads.filter(url => url.endsWith('/winds.json')).length).toBe(2);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await page.clock.runFor(10_000);
  expect(downloads.filter(url => url.endsWith('/winds.json'))).toHaveLength(2);
});

test('unchanged route resolution preserves the completed climb and row performance without another wind calculation', async ({ page }) => {
  await open(page);
  const { totals, climb } = await showDepartureClimb(page);
  const before = (await climb.getAttribute('d'))!;
  const rows = await page.locator('.route-navlog-row').allTextContents();
  const calls = await page.evaluate(() => { window.windProbe.deferred = true; return window.windProbe.calls.length; });
  await page.evaluate(() => window.dispatchEvent(new Event('route-fixture-refresh')));
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).toHaveAttribute('d', before);
  expect(await page.locator('.route-navlog-row').allTextContents()).toEqual(rows);
  expect(await windCalls(page)).toBe(calls);
});

test('wind status includes estimated routing while its distance and time remain unmeasured', async ({ page }) => {
  await seed(page, 11500, 'UNKNOWN');
  await page.goto('/test/browser/routes.html?profile&profile-probe&wind-probe');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds · known legs only');
  await expect(totals).toContainText('0.0 NM*');
  await expect(totals).toContainText('— h:mm');
  await page.evaluate(() => { window.windProbe.wind = { eastKt: 0, northKt: 150 }; window.windProbe.update(); });
  await expect(totals).toHaveAttribute('title', 'Wind exceeds aircraft capability · affected times unavailable · known legs only');
  await expect(totals).toContainText('— h:mm');
});

test('a failed background wind refresh retains the climb and provenance until a successful replacement', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => window.windProbe.time(null));
  const { totals, climb } = await showDepartureClimb(page);
  const before = (await climb.getAttribute('d'))!;
  const total = await totals.innerText();
  const metadata = page.locator('.route-navlog-heading [role="status"]');
  const provenance = (await metadata.getAttribute('title'))!.split(' · Departure ')[1]!;
  await page.evaluate(() => { window.windProbe.deferred = true; });
  await page.clock.fastForward(300_001);
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await page.evaluate(() => window.windProbe.calls.at(-1)!.reject('Forecast offline'));
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toBeVisible();
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  await expect(climb).toHaveAttribute('d', before);
  await expect(totals).toHaveText(total, { useInnerText: true });
  expect((await metadata.getAttribute('title'))!.split(' · Departure ')[1]).toBe(provenance);
  await page.evaluate(() => { window.windProbe.wind = { eastKt: -20, northKt: 10 }; });
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  await expect(climb).toHaveAttribute('d', before);
  await finishRefresh(page);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(climb).not.toHaveAttribute('d', before);
  expect((await metadata.getAttribute('title'))!.split(' · Departure ')[1]).not.toBe(provenance);
  // A real altitude edit must invalidate the retained solution, including when
  // its replacement fails. Only unchanged flight inputs permit retention.
  await page.evaluate(() => { window.windProbe.deferred = true; });
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  await page.evaluate(() => window.windProbe.calls.at(-1)!.reject('Forecast offline'));
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
});

test('Retry winds bypasses a failed catalog backoff in the full app', async ({ page, request }) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await seed(page, 6500);
  await page.clock.install({ time: WEATHER_NOW });
  let failing = true, checks = 0;
  await page.route('**/api/weather/grids/winds.json', route => {
    checks++;
    return failing ? route.fulfill({ status: 503, body: 'Unavailable' }) : route.continue();
  });
  await page.goto('/');
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(checks).toBe(1);
  await showNavLog(page);
  failing = false;
  // No clock advance: the shared thirty-second backoff is still active.
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  expect(checks).toBe(2);
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toHaveCount(0);
});

test('AWC is optional: unloaded routes make no wind queries and revocation cancels active demand', async ({ page }) => {
  await open(page, { unloaded: true });
  const totals = page.getByLabel('Route totals');
  await expect(page.locator('.route-navlog-heading')).toContainText('No wind data');
  expect(await windCalls(page)).toBe(0);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  await expect.poll(() => windCalls(page)).toBe(1);
  await page.evaluate(() => window.windProbe.connection.deactivate());
  await expect(totals).toHaveAttribute('title', 'No wind data · still-air estimate');
  expect(await page.evaluate(() => window.windProbe.calls[0]!.signal.aborted)).toBe(true);
  await page.evaluate(() => { window.windProbe.calls[0]!.resolve(); window.windProbe.update(); });
  await expect(page.locator('.navlog-wind')).toHaveCount(0);
  expect(await windCalls(page)).toBe(1);
  await page.evaluate(() => { window.windProbe.deferred = false; window.windProbe.connection.activate(); });
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  await expect(page.locator('.navlog-wind').first()).toHaveAttribute('aria-label', /Tailwind: 20 kt/);
});

test('a hung wind query times out, ignores late completion and recovers through Retry winds', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.update(); });
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  const count = await windCalls(page);
  await page.evaluate(() => window.windProbe.republish());
  await page.clock.runFor(100);
  expect(await windCalls(page)).toBe(count);
  expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
  await page.clock.fastForward(180_001);
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  expect(await page.evaluate(count => window.windProbe.calls[count - 1]!.signal.aborted, count)).toBe(true);
  await page.evaluate(() => { window.windProbe.calls.at(-1)!.resolve(); window.windProbe.deferred = false; });
  await expect(totals).toHaveAttribute('title', 'Forecast winds · refresh failed');
  await page.clock.fastForward(600_001);
  await expect(totals).toHaveAttribute('title', 'Forecast winds · outdated forecast · refresh failed');
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  expect(await page.evaluate(() => window.windProbe.retries)).toBe(1);
  await expect(page.getByRole('button', { name: 'Retry winds', exact: true })).toHaveCount(0);
});

test('forecast updates cannot extend the deadline for initial wind loading', async ({ page }) => {
  await page.clock.install();
  await open(page, { unloaded: true });
  await page.evaluate(() => { window.windProbe.deferred = true; window.windProbe.connection.activate(); });
  const totals = page.getByLabel('Route totals');
  await expect(totals).toHaveAttribute('title', 'Loading winds · still-air estimate');
  for (let i = 0; i < 2; i++) {
    await page.clock.fastForward(60_000);
    await page.evaluate(() => window.windProbe.update());
    await page.clock.runFor(1);
    expect(await windCalls(page)).toBe(1);
    expect(await page.evaluate(() => window.windProbe.calls[0]!.signal.aborted)).toBe(false);
  }
  await page.clock.fastForward(60_001);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(await page.evaluate(() => window.windProbe.calls.every(call => call.signal.aborted))).toBe(true);
  await page.evaluate(() => { window.windProbe.calls.forEach(call => call.resolve()); window.windProbe.update(); });
  await page.clock.runFor(1);
  await expect(totals).toHaveAttribute('title', 'Winds unavailable · still-air estimate');
  expect(await windCalls(page)).toBe(1);
  await page.evaluate(() => { window.windProbe.deferred = false; });
  await page.getByRole('button', { name: 'Retry winds', exact: true }).click();
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
});

test('background updates let a healthy calculation finish and coalesce to one latest refresh', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const totals = page.getByLabel('Route totals'), initial = await totals.innerText();
  const count = await page.evaluate(() => {
    const count = window.windProbe.calls.length;
    window.windProbe.deferred = true; window.windProbe.update(); return count;
  });
  await expect.poll(() => windCalls(page)).toBe(count + 1);
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.windProbe.update());
    await page.clock.runFor(100);
    expect(await windCalls(page)).toBe(count + 1);
    expect(await page.evaluate(() => window.windProbe.calls.at(-1)!.signal.aborted)).toBe(false);
    await expect(totals).toHaveText(initial, { useInnerText: true });
    await expect(totals).toHaveAttribute('title', 'Forecast winds · refreshing winds');
  }
  await finishRefresh(page);
  await expect(totals).toHaveAttribute('title', 'Forecast winds');
  // Two iterations per solution: the active one and exactly one queued refresh.
  expect(await windCalls(page)).toBe(count + 4);
  expect(await page.evaluate(index => window.windProbe.calls[index]!.signal.aborted, count)).toBe(false);
  await page.clock.runFor(1000);
  expect(await windCalls(page)).toBe(count + 4);
});

test('one route summary remains visible after Fit on a phone and rows stay compact', async ({ browser }, info) => {
  const context = await browser.newContext({ baseURL: String(info.project.use.baseURL), hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await open(page);
  const totals = page.getByLabel('Route totals'), fit = page.getByRole('button', { name: 'Fit route on map', exact: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(totals).toBeVisible();
    const box = (await totals.boundingBox())!, fitBox = (await fit.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(fitBox.x + fitBox.width);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(Math.abs(box.y + box.height / 2 - fitBox.y - fitBox.height / 2)).toBeLessThan(1);
    expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([32, 32, 32]);
    expect(await page.locator('.route-navlog-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`wind-navlog-phone-${width}.png`) });
  }
  await context.close();
});
