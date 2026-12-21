import { test, expect, type Page } from './route-test';
import type {} from '../browser/profile-probe';
import type { Map as MapLibreMap } from 'maplibre-gl';

test('Profile opens with dashed targets before aircraft setup and remembers collapse', async ({ page }) => {
  await open(page, 'profile&profile-probe');
  const profile = page.locator('details.profile-disclosure');
  const toggle = profile.locator(':scope > summary');
  await expect(toggle).toHaveText('Profile');
  await expect(profile).toHaveJSProperty('open', true);
  const chart = page.locator('.route-profile-chart');
  await expect(chart).toBeVisible();
  await expect(chart.locator('.profile-target')).toHaveCSS('stroke-dasharray', /[1-9]/);
  await expect(page.locator('.profile-flight')).toHaveCount(0);
  await toggle.press('Enter');
  await expect(chart).toHaveCount(0);
  await page.reload();
  await show(page);
  await expect(profile).toHaveJSProperty('open', false);
  await expect(chart).toHaveCount(0);
  expect(await page.evaluate(() => window.profileProbe.calls.length)).toBe(0);
  await expect(page.getByLabel('Default cruise altitude ft MSL')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Estimated departure time UTC/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aircraft Performance' })).toBeVisible();
  await toggle.press('Space');
  await expect(chart).toBeVisible();
});

test('completed terrain is reused while partial, failed and obsolete requests recover correctly', async ({ page }) => {
  await open(page, 'profile&profile-probe');
  const expand = () => page.locator('.profile-disclosure:not([open]) > summary').click();
  const collapse = () => page.locator('.profile-disclosure[open] > summary').click();
  const calls = () => page.evaluate(() => window.profileProbe.calls.length);
  const ready = () => expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  const frames = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await ready(); expect(await calls()).toBe(1);
  await collapse(); await expand(); await ready(); await frames(); expect(await calls()).toBe(1);
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  await show(page); await ready(); await frames(); expect(await calls()).toBe(1);
  await page.getByLabel('Default cruise altitude ft MSL').fill('11500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('zlayer-offline-inventory')); });
  await frames(); expect(await calls()).toBe(1);

  await page.evaluate(() => { window.profileProbe.mode = 'partial'; window.profileProbe.source('partial'); });
  await expect(page.getByRole('button', { name: 'Retry terrain' })).toBeVisible();
  await page.evaluate(() => { window.profileProbe.mode = 'complete'; });
  await collapse(); await expand(); await ready(); expect(await calls()).toBe(3);
  for (const recovery of ['online', 'zlayer-offline-inventory', 'manual']) {
    await page.evaluate(source => { window.profileProbe.mode = 'error'; window.profileProbe.source(source); }, recovery);
    await expect(page.getByRole('button', { name: 'Retry terrain' })).toBeVisible();
    await page.evaluate(() => { window.profileProbe.mode = 'complete'; });
    if (recovery === 'manual') await page.getByRole('button', { name: 'Retry terrain' }).click();
    else await page.evaluate(event => window.dispatchEvent(new Event(event)), recovery);
    await ready();
  }
  expect(await calls()).toBe(9);
  await page.evaluate(() => window.profileConnections.terrain.deactivate());
  await expect(page.getByText('Terrain unavailable', { exact: true })).toBeVisible();
  await page.evaluate(() => window.profileConnections.terrain.activate());
  await ready(); expect(await calls()).toBe(10);

  await page.evaluate(() => { window.profileProbe.mode = 'deferred'; window.profileProbe.source('delayed'); });
  await expect.poll(calls).toBe(11);
  await page.getByRole('slider', { name: 'Terrain corridor nautical miles each side' }).fill('2');
  await expect.poll(calls).toBe(12);
  expect(await page.evaluate(() => window.profileProbe.calls[10]!.signal.aborted)).toBe(true);
  await page.evaluate(() => window.profileProbe.calls[10]!.resolve());
  await frames(); await expect(page.getByText('Loading terrain…', { exact: true })).toBeVisible();
  await page.evaluate(() => window.profileProbe.calls[11]!.resolve());
  await ready();
});

test('Terrain Route Clearance shares NavLog cruise altitude through the plugin bridge', async ({ page }) => {
  await open(page, 'profile&profile-probe&profile-panel');
  const cruise = page.getByLabel('Default cruise altitude ft MSL');
  const edit = async (input: ReturnType<Page['getByLabel']>, value: string) => { await input.fill(value); await input.press('Enter'); };
  await edit(cruise, '11500');
  await page.getByRole('tab', { name: 'Clearance', exact: true }).click();
  const terrainAltitude = page.getByRole('spinbutton', { name: 'Cruise altitude', exact: true });
  await expect(terrainAltitude).toHaveValue('11500');
  await edit(terrainAltitude, '12500'); await expect(cruise).toHaveValue('12500');
  await edit(cruise, '12345.5'); await expect(terrainAltitude).toHaveValue('12345.5');
  await terrainAltitude.focus(); await terrainAltitude.press('Enter'); await expect(cruise).toHaveValue('12345.5');
  await edit(terrainAltitude, '-100'); await expect(cruise).toHaveValue('-100');
  await edit(terrainAltitude, '25000'); await expect(cruise).toHaveValue('18000');
  await page.getByRole('button', { name: 'Viewport', exact: true }).click();
  const standalone = page.getByRole('spinbutton', { name: 'Selected altitude', exact: true });
  await edit(standalone, '22000'); await expect(cruise).toHaveValue('18000');
  await edit(cruise, '11500'); await expect(standalone).toHaveValue('22000');
  await page.getByRole('button', { name: 'Route', exact: true }).click();
  await expect(terrainAltitude).toHaveValue('11500');
  await page.getByRole('tab', { name: 'Elevation', exact: true }).click();
  await edit(cruise, '9500');
  await page.getByRole('tab', { name: 'Clearance', exact: true }).click();
  await expect(terrainAltitude).toHaveValue('9500');
  await page.evaluate(() => window.profileConnections.routes.deactivate());
  await expect(standalone).toBeVisible();
  await edit(standalone, '7000'); await expect(cruise).toHaveValue('9500');
  await page.evaluate(() => window.profileConnections.routes.activate());
  await expect(terrainAltitude).toHaveValue('9500');
  await page.reload(); await show(page);
  await expect(cruise).toHaveValue('9500');
  await page.getByRole('tab', { name: 'Clearance', exact: true }).click();
  await expect(terrainAltitude).toHaveValue('9500');
});

test('Routes publishes its solved profile while NavLog and the graph are closed', async ({ page }) => {
  await open(page);
  await page.locator('.profile-disclosure[open] > summary').click();
  const paths = () => page.evaluate(() => window.profileConnections.flight()?.legs.map(leg => leg.path));
  expect((await paths())!.every(path => !path.length), 'missing aircraft does not publish invented cruise coverage').toBe(true);
  await aircraft(page);
  await crossing(page, 'KSFO', '0'); await crossing(page, 'KSJC', '0');
  const solved = (await paths())!;
  expect(solved[0]![0]!.altitudeFt).toBe(0); expect(solved.at(-1)!.at(-1)!.altitudeFt).toBe(0);
  expect(Math.max(...solved.flat().map(p => p.altitudeFt))).toBeGreaterThan(1000);
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  expect(await paths()).toEqual(solved);
  await show(page); await crossing(page, 'KSJC', '2000');
  expect((await paths())!.at(-1)!.at(-1)!.altitudeFt).toBe(2000);
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  expect((await paths())!.at(-1)!.at(-1)!.altitudeFt).toBe(2000);
});

test('a permissive departure ceiling keeps the field start and the entire published path', async ({ page }) => {
  await open(page, 'profile&profile-arrival');
  await aircraft(page);
  await crossing(page, 'KSJC', '60');
  const path = () => page.evaluate(() => window.profileConnections.flight()?.legs[0]?.path);
  const before = await path();
  expect(before?.[0]?.altitudeFt).toBe(13);
  const departure = page.getByRole('button', { name: 'Edit altitude at KSFO', exact: true });
  await departure.click();
  const dialog = page.getByRole('dialog', { name: 'KSFO altitude', exact: true });
  await dialog.getByLabel('Crossing maximum ft MSL').fill('8500');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(departure).toHaveAttribute('title', /Required ≤8,500 ft · Planned 13 ft/);
  expect(await path()).toEqual(before);
  await crossing(page, 'KSJC', '18000');
  await expect(departure).toHaveText('≤8,500');
  await expect(departure).toHaveAttribute('title', /Required ≤8,500 ft · Crossing unresolved/);
  await departure.click();
  await expect(dialog).toContainText('Planned crossing unavailable');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(/Reachable [\d,]+ ft · [\d,]+ ft short/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.profile-reachable')).toHaveCount(1);
  await expect(page.locator('.profile-flight')).toHaveCount(0);
});

test('terrain recovery retains the plotted envelope and scale while coalescing repair notifications', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('zlayer-plugin:routes:profile-open', JSON.stringify({ version: 1, value: false })));
  await open(page, 'profile&profile-probe');
  await aircraft(page);
  await crossing(page, 'KSFO', '0');
  await crossing(page, 'KSJC', '0');
  await page.evaluate(() => { window.profileProbe.mode = 'partial'; window.profileProbe.elevations = [12000]; });
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(page.getByRole('group', { name: 'Terrain status' })).toContainText('Terrain coverage incomplete');
  const climb = page.locator('.profile-flight').first(), before = (await climb.getAttribute('d'))!;
  const terrain = await page.locator('.profile-terrain').first().getAttribute('y');
  await page.evaluate(() => { window.profileProbe.mode = 'error'; });
  await page.getByRole('button', { name: 'Retry terrain' }).click();
  await expect(page.getByRole('group', { name: 'Terrain status' })).toContainText('Terrain refresh failed');
  await expect(climb).toHaveAttribute('d', before);
  await page.evaluate(() => { window.profileProbe.mode = 'deferred'; });
  await page.getByRole('button', { name: 'Retry terrain' }).click();
  await expect.poll(() => page.evaluate(() => window.profileProbe.calls.length)).toBe(3);
  await expect(climb).toHaveAttribute('d', before);
  await expect(page.locator('.profile-terrain').first()).toHaveAttribute('y', terrain!);
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.dispatchEvent(new Event('zlayer-offline-inventory')));
  expect(await page.evaluate(() => window.profileProbe.calls.length)).toBe(3);
  expect(await page.evaluate(() => window.profileProbe.calls.at(-1)!.signal.aborted)).toBe(false);
  await page.evaluate(() => window.profileProbe.calls.at(-1)!.resolve());
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  await expect(climb).toHaveAttribute('d', before);
  expect(await page.evaluate(() => window.profileProbe.calls.length)).toBe(3);
});

for (const width of [320, 1280]) test(`selected approach keeps the profile continuous with one estimated hold at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(() => {
    if (localStorage.getItem('zlayer-plugin:routes:draft')) return;
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: [{ id: 'from', text: '370000N1220000W' }, { id: 'airport', text: 'KSFO', approach: {
        kind: 'approach', source: 'cifp', airportId: 'KSFO', procedureId: 'KSFO:I28R', name: 'ILS OR LOC RWY 28R', cycle: '2609',
        entry: { routeId: 'KSFO:I28R', transitionId: 'vectors', name: 'VTF', effectiveDate: '2026-09-03' },
      } }, { id: 'to', text: '380000N1220000W' }],
      profile: { cruiseAltitudeFt: 2500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Profile test aircraft',
        cruiseTasKt: 120, climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    }));
  });
  await open(page, 'profile&long-constraints');
  await expect(page.getByText(/Procedure VNAV is not modeled/)).toBeVisible();
  await crossing(page, 'RW28R', '13');
  await expect(page.locator('.profile-flight')).toHaveCount(5);
  await expect(page.locator('.profile-flight[stroke-dasharray]')).toHaveCount(2);
  await expect(page.locator('.profile-caption')).toContainText('holds: 1 circuit');
  await expect(page.locator('.profile-axis').last()).toContainText('≈');
  await expect(page.locator('.profile-terrain').first()).toBeVisible();
  await expect(page.locator('.profile-issues')).toHaveCount(0);
  const labels = await page.locator('.profile-fix-label').evaluateAll(nodes => nodes.map(node => {
    const box = node.getBoundingClientRect(); return { left: box.left, right: box.right };
  }));
  expect(labels.length).toBeGreaterThan(1);
  for (let i = 1; i < labels.length; i++) expect(labels[i]!.left).toBeGreaterThanOrEqual(labels[i - 1]!.right);
  expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([32, 32, 32, 32, 32]);
  expect(await page.locator('.route-navlog-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  const constraint = page.locator('.navlog-procedure-constraint').filter({ hasText: 'RNP 1 /' });
  await expect(constraint).toHaveAttribute('title', '≥ 13,000 ft · RNP 1 / ≥ 13,000 ft · ≤ 230 kt');
  const constraintBounds = await constraint.evaluate(element => ({
    right: element.getBoundingClientRect().right, cellRight: element.closest('th')!.getBoundingClientRect().right,
    clipped: element.scrollWidth > element.clientWidth,
  }));
  expect(constraintBounds.clipped).toBe(true);
  expect(constraintBounds.right).toBeLessThanOrEqual(constraintBounds.cellRight);
  if (width === 1280) {
    const heading = page.getByRole('columnheader', { name: 'Known (Time/NM/G)', exact: true });
    expect(await heading.evaluate(element => {
      const range = document.createRange(); range.selectNodeContents(element);
      const text = range.getBoundingClientRect(), cell = element.getBoundingClientRect();
      return text.left >= cell.left && text.right <= cell.right;
    })).toBe(true);
  }
  await constraint.scrollIntoViewIfNeeded();
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('approach-profile.png') });
  await page.reload();
  await show(page);
  await expect(page.locator('.profile-flight')).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'Edit altitude at RW28R', exact: true })).toHaveText('13');
  await page.evaluate(() => {
    const key = 'zlayer-plugin:routes:draft', draft = JSON.parse(localStorage.getItem(key)!);
    draft.entries.pop();
    localStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload(); await show(page);
  await expect(page.getByRole('button', { name: 'Edit altitude at VIKYU', exact: true })).toHaveCount(1);
  await expect(page.locator('.profile-caption')).not.toContainText('holds: 1 circuit');
  await expect(page.locator('.profile-flight')).toHaveCount(2);
  await expect(page.locator('.route-navlog-notes')).toContainText('profile end at RW28R');
});

async function open(page: Page, query = 'profile') {
  await page.addInitScript(() => {
    if (!localStorage.getItem('zlayer-plugin:routes:draft')) localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({
      version: 2, entries: [{ id: 'departure', text: 'KSFO' }, { id: 'arrival', text: 'KSJC' }],
    }));
  });
  await page.goto(`/test/browser/routes.html?${query}`);
  await show(page);
}
async function show(page: Page) {
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
}
async function crossing(page: Page, ident: string, altitude: string) {
  await page.getByRole('button', { name: `Edit altitude at ${ident}`, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `${ident} altitude`, exact: true });
  await dialog.getByLabel('Crossing minimum ft MSL').fill(altitude);
  await expect(dialog.getByLabel('Crossing maximum ft MSL')).toHaveValue(altitude);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(dialog).toBeHidden();
}
async function aircraft(page: Page) {
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Aircraft Performance', exact: true });
  await dialog.getByLabel('Profile Name', { exact: true }).fill('Profile test aircraft');
  await dialog.getByLabel('Cruise climb speed KIAS', { exact: true }).fill('80');
  await dialog.getByLabel('Cruise climb rate ft/min', { exact: true }).fill('600');
  await dialog.getByLabel('Descent speed KIAS', { exact: true }).fill('100');
  await dialog.getByLabel('Descent rate ft/min', { exact: true }).fill('500');
  await dialog.getByLabel('Cruise speed KTAS', { exact: true }).fill('120');
  await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function openArrival(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem('zlayer-plugin:routes:draft')) return;
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: ['350000N1223000W', '360000N1223000W', '370000N1223000W', '374300N1223000W', 'KSFO'].map((text, i) => ({ id: `point-${i}`, text })),
      profile: { cruiseAltitudeFt: 11500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
        climb: { cruise: { iasKt: 80, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    }));
  });
  await open(page, 'profile&profile-arrival');
  await page.getByRole('button', { name: 'Edit altitude at 350000N1223000W', exact: true }).click();
  await page.getByLabel('Crossing maximum ft MSL').fill('0');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
}

test('crossing windows and cross-fix timing survive reload and reset independently', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openArrival(page);
  const cruise = page.getByLabel('Default cruise altitude ft MSL');
  await cruise.fill('19000');
  await cruise.press('Enter');
  await expect(page.getByText(/Still using 11,500 ft/)).toBeVisible();
  await cruise.fill('11500');
  await cruise.press('Enter');
  await expect(page.getByText(/Still using/)).toHaveCount(0);
  const edit = (ident: string) => page.getByRole('button', { name: `Edit altitude at ${ident}`, exact: true });
  const selected = edit('374300N1223000W');
  await selected.click();
  const dialog = page.getByRole('dialog');
  const min = dialog.getByLabel('Crossing minimum ft MSL');
  const max = dialog.getByLabel('Crossing maximum ft MSL');
  await min.fill('5000');
  await expect(max).toHaveValue('5000');
  await max.fill('4000');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(max).toBeFocused();
  await max.fill('6000');
  await expect(dialog).toContainText('Cross between 5,000 and 6,000 ft');
  await expect(dialog.getByRole('group', { name: 'Altitude change timing' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(selected).toHaveText('6,0005,000–6,000');
  await page.reload(); await show(page);
  await expect(selected).toHaveText('6,0005,000–6,000');
  await crossing(page, '360000N1223000W', '7500');
  await selected.click();
  await max.fill('5000');
  const start = dialog.getByRole('button', { name: 'Start at 360000N1223000W' });
  await expect(dialog.getByRole('button', { name: 'Finish at 374300N1223000W' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog).toContainText('Climb · 370000N1223000W → 374300N1223000W');
  await expect(dialog).toContainText('Maintain 5,000 ft after crossing');
  await expect(dialog.getByRole('button', { name: 'Apply', exact: true })).toBeInViewport();
  expect(await dialog.locator('.profile-timing button').evaluateAll(buttons =>
    buttons.every(b => b.scrollWidth <= b.clientWidth + 1 && b.scrollHeight <= b.clientHeight + 1))).toBe(true);
  await dialog.screenshot({ path: info.outputPath('timing-compact.png') });
  await start.click();
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(edit('370000N1223000W')).toHaveText('5,000');
  await page.reload(); await show(page); await selected.click();
  await expect(start).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(edit('370000N1223000W')).toHaveText('7,500');
  await expect(selected).not.toHaveAttribute('title', /Required/);
});

test('an exact level keeps a solid achievable descent and reports arrival above field elevation', async ({ page }, info) => {
  await openArrival(page);
  await page.locator('.profile-disclosure[open] > summary').click();
  const edit = page.getByRole('button', { name: 'Edit altitude at 374300N1223000W', exact: true });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: '374300N1223000W altitude', exact: true });
  await dialog.getByLabel('Crossing minimum ft MSL').fill('11500');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(edit).toHaveText('11,500');
  await expect(page.getByRole('button', { name: 'Edit altitude at 360000N1223000W', exact: true })).toHaveText('11,500');
  await expect(page.getByRole('button', { name: 'Edit altitude at 370000N1223000W', exact: true })).toHaveText('11,500');
  await expect(page.locator('.profile-issues')).toContainText('above field elevation · selected descent 500 ft/min');
  await expect(page.getByLabel('Route totals')).toContainText('Overhead');
  await expect(page.locator('.profile-disclosure:not([open]) > summary')).toBeVisible();
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(page.locator('.profile-flight')).toHaveCount(4);
  await expect(page.locator('.profile-flight[stroke-dasharray]')).toHaveCount(0);
  await expect(page.locator('.profile-transition text')).toHaveText(['TOC', 'TOD']);
  const lastRow = page.locator('.route-navlog-row').last();
  await expect(lastRow.locator('.navlog-time')).toHaveText([/^\d+:\d{2}$/, /^\d+:\d{2}$/]);
  await expect(lastRow.locator('.navlog-gallons')).toHaveText([/^\d+\.\d$/, /^\d+\.\d$/]);
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('arrival-and-consumption.png') });
  await page.reload(); await show(page);
  await expect(edit).toHaveText('11,500');
  await edit.click();
  await expect(dialog.getByLabel('Crossing minimum ft MSL')).toHaveValue('11500');
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.locator('.profile-flight')).toHaveCount(4);
  await expect(page.locator('.profile-issues')).toHaveCount(0);
  await expect(page.getByLabel('Route totals')).not.toContainText('Overhead');
  await edit.click();
  await dialog.getByLabel('Crossing minimum ft MSL').fill('11500');
  await dialog.getByLabel('Crossing maximum ft MSL').fill('');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(edit).toHaveText('≥11,500');
  await expect(page.locator('.profile-flight')).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Edit altitude at 360000N1223000W', exact: true })).toHaveText('11,500');
});

test('Leg and Total keep time, NM and gallons on one line in compact rows and update after fuel edits', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => {
    if (localStorage.getItem('zlayer-plugin:routes:draft')) return;
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: ['000000N0000000E', '000000N0010000E', '000000N0020000E'].map((text, i) => ({ id: `point-${i}`, text })),
      profile: { cruiseAltitudeFt: 5500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120, cruiseFuelGph: 8,
        climb: { cruise: { iasKt: 80, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    }));
  });
  await open(page);
  const rows = page.locator('.route-navlog-row'), last = rows.last();
  await expect(page.getByRole('table', { name: 'Route navigation log' }).getByRole('columnheader')).toHaveCount(6);
  await expect(last.locator('.navlog-time')).toHaveText(['0:30', '1:00']);
  await expect(last.locator('.navlog-nm')).toHaveText(['60.0', '120.1']);
  await expect(last.locator('.navlog-gallons')).toHaveText(['4.0', '8.0']);
  expect(await rows.evaluateAll(elements => elements.map(el => el.getBoundingClientRect().height))).toEqual([32, 32, 32]);
  expect(await last.locator('.navlog-metric-values').evaluateAll(elements => elements.every(el =>
    new Set([...el.children].map(child => child.getBoundingClientRect().top)).size === 1))).toBe(true);
  const centers = await rows.evaluateAll(rows => rows.map(row => [...row.querySelectorAll('.navlog-metric-values > span')].map(element => {
    const range = document.createRange(); range.selectNodeContents(element);
    const text = range.getBoundingClientRect(), slot = element.getBoundingClientRect();
    return { text: text.left + text.width / 2, slot: slot.left + slot.width / 2 };
  })));
  expect(centers).toHaveLength(3);
  for (const row of centers) {
    expect(row).toHaveLength(10);
    for (const [index, center] of row.entries()) {
      expect(Math.abs(center.text - center.slot)).toBeLessThan(.5);
      expect(Math.abs(center.slot - centers[0]![index]!.slot)).toBeLessThan(.5);
    }
  }
  const scroll = page.getByLabel('NavLog rows', { exact: true });
  expect(await scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
  await last.scrollIntoViewIfNeeded();
  const toolbarX = (await page.locator('.profile-toolbar').boundingBox())!.x;
  await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect((await page.locator('.profile-toolbar').boundingBox())!.x).toBeCloseTo(toolbarX, 0);
  await expect(last.locator('.navlog-metric-values').last()).toBeInViewport();
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('navlog-time-nm-gal-phone.png') });
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Aircraft Performance', exact: true });
  await dialog.getByLabel('Cruise fuel flow GPH', { exact: true }).fill('10');
  await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
  await expect(last.locator('.navlog-gallons')).toHaveText(['5.0', '10.0']);
  await page.reload(); await show(page);
  await expect(last.locator('.navlog-time')).toHaveText(['0:30', '1:00']);
  await expect(last.locator('.navlog-gallons')).toHaveText(['5.0', '10.0']);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('navlog-time-nm-gal-desktop.png') });
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  await dialog.getByLabel('Cruise fuel flow GPH', { exact: true }).fill('');
  await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
  await expect(last.locator('.navlog-gallons')).toHaveText(['—', '—']);
  await expect(last.locator('.navlog-time')).toHaveText(['0:30', '1:00']);
});

test('aircraft speeds default per phase, update NavLog and retain units in presets and custom climbs', async ({ page }, info) => {
  await page.addInitScript(() => {
    if (localStorage.getItem('zlayer-plugin:routes:draft')) return;
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: ['000000N0000000E', '000000N0010000E'].map((text, i) => ({ id: `point-${i}`, text })),
      profile: { cruiseAltitudeFt: 10000, crossings: [], legs: [] } }));
  });
  await open(page);
  await aircraft(page);
  const time = page.locator('.route-navlog-row').last().locator('.navlog-time').first();
  await expect(time).toHaveText('0:30');
  const settings = page.getByRole('button', { name: 'Aircraft Performance', exact: true });
  const dialog = page.getByRole('dialog');
  const unit = (phase: string) => dialog.getByLabel(`${phase} speed unit`, { exact: true });
  await settings.click();
  await expect(unit('Cruise')).toHaveValue('KTAS');
  for (const phase of ['Cruise climb', 'Descent', 'Vy', 'Vx']) await expect(unit(phase)).toHaveValue('KIAS');
  await unit('Cruise').selectOption('KIAS');
  await expect(dialog.getByLabel('Cruise speed KIAS')).toHaveValue('120');
  await unit('Cruise climb').selectOption('KTAS');
  await unit('Vy').selectOption('KTAS');
  await dialog.getByLabel('Vy speed KTAS').fill('75');
  await dialog.getByLabel('Vy rate ft/min').fill('700');
  await dialog.screenshot({ path: info.outputPath('aircraft-speed-units.png') });
  await dialog.getByRole('button', { name: 'Save & use' }).click();
  await expect(time).toHaveText('0:26');
  await page.reload(); await show(page);
  await expect(time).toHaveText('0:26');
  await settings.click();
  await expect(unit('Cruise')).toHaveValue('KIAS');
  await expect(unit('Descent')).toHaveValue('KIAS');
  await dialog.getByRole('button', { name: 'Duplicate' }).click();
  await expect(unit('Vy')).toHaveValue('KTAS');
  await dialog.getByRole('button', { name: 'New', exact: true }).click();
  await expect(unit('Cruise')).toHaveValue('KTAS');
  await expect(unit('Cruise climb')).toHaveValue('KIAS');
  await dialog.getByLabel('Saved aircraft').selectOption({ label: 'Profile test aircraft' });
  await expect(unit('Cruise climb')).toHaveValue('KTAS');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  const edit = page.getByRole('button', { name: 'Edit altitude at 000000N0010000E', exact: true });
  await edit.click();
  await expect(dialog.getByText('80 KTAS · 600 ft/min')).toBeVisible();
  const mode = dialog.getByLabel('Incoming leg climb performance');
  await mode.selectOption('vy');
  await expect(dialog.getByText('75 KTAS · 700 ft/min')).toBeVisible();
  await mode.selectOption('custom');
  await expect(unit('Leg climb')).toHaveValue('KTAS');
  await unit('Leg climb').selectOption('KIAS');
  await expect(dialog.getByLabel('Leg climb speed KIAS')).toHaveValue('75');
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await page.reload(); await show(page);
  await edit.click();
  await expect(mode).toHaveValue('custom');
  await expect(unit('Leg climb')).toHaveValue('KIAS');
});

test('aircraft fuel defaults and optional phase overrides survive save and reload', async ({ page }) => {
  await open(page);
  await aircraft(page);
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Aircraft Performance', exact: true });
  const fuel = (phase: string) => dialog.getByLabel(`${phase} fuel flow GPH`, { exact: true });
  await expect(dialog.locator('.aircraft-performance-row').first()).toContainText('Cruise speed');
  await expect(fuel('Cruise')).toHaveValue('');
  await expect(fuel('Cruise climb')).toHaveValue('');
  const stored = await page.evaluate(() => localStorage.getItem('zlayer-plugin:routes:aircraft'));
  for (const phase of ['Cruise', 'Cruise climb']) {
    await fuel(phase).fill('100000.01');
    await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
    await expect(dialog).toBeVisible();
    expect(await fuel(phase).evaluate(input => (input as HTMLInputElement).validity.rangeOverflow)).toBe(true);
    await fuel(phase).fill('100000');
    expect(await fuel(phase).evaluate(input => (input as HTMLInputElement).checkValidity())).toBe(true);
    await fuel(phase).fill('');
  }
  expect(await page.evaluate(() => localStorage.getItem('zlayer-plugin:routes:aircraft'))).toBe(stored);
  await fuel('Cruise').fill('9.5');
  await expect(fuel('Cruise climb')).toHaveAttribute('placeholder', '9.5');
  await fuel('Cruise climb').fill('12.2');
  await fuel('Descent').fill('0');
  await dialog.getByLabel('Vy speed KIAS', { exact: true }).fill('70');
  await dialog.getByLabel('Vy rate ft/min', { exact: true }).fill('700');
  await fuel('Vy').fill('14.4');
  await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload(); await show(page);
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  await expect(fuel('Cruise')).toHaveValue('9.5');
  await expect(fuel('Cruise climb')).toHaveValue('12.2');
  await expect(fuel('Descent')).toHaveValue('0');
  await expect(fuel('Vy')).toHaveValue('14.4');
  await expect(fuel('Vx')).toHaveValue('');
  await fuel('Cruise').fill('10.5');
  await expect(fuel('Vx')).toHaveAttribute('placeholder', '10.5');
  await expect(fuel('Cruise climb')).toHaveValue('12.2');
  await fuel('Cruise climb').fill('');
  await dialog.getByRole('button', { name: 'Save & use', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.reload(); await show(page);
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  await expect(fuel('Cruise climb')).toHaveValue('');
  await expect(fuel('Cruise climb')).toHaveAttribute('placeholder', '10.5');
  await expect(fuel('Descent')).toHaveValue('0');
});

test('shared focus removes pointer rings and retains keyboard cues on the profile and sliders', async ({ page }, info) => {
  await open(page);
  const svg = page.locator('.route-profile-chart > svg');
  const slider = page.getByRole('slider', { name: 'Profile horizontal zoom' });
  await slider.fill('20');
  const box = (await svg.boundingBox())!, x = box.x + box.width * .6, y = box.y + 55;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x - 30, y, { steps: 4 }); await page.mouse.up();
  await expect(svg).toBeFocused();
  await expect(svg).toHaveCSS('outline-style', 'none');
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('profile-pointer-focus.png') });
  await page.keyboard.press('Home');
  await expect(svg).toHaveCSS('outline-style', 'solid');
  await expect(svg).toHaveCSS('outline-width', '2px');
  await expect(slider).toHaveAttribute('aria-valuetext', '1.0 times zoom');
  await slider.click();
  await expect(slider).toBeFocused();
  await expect(slider).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  await expect(slider).toBeFocused();
  await expect(slider).toHaveCSS('outline-style', 'solid');
  await expect(slider).toHaveCSS('outline-width', '2px');
});

async function openExplorableProfile(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: ['370000N1220000W', 'UNKNOWN', '380000N1220000W', '390000N1220000W'].map((text, i) => ({ id: `point-${i}`, text })),
      profile: { cruiseAltitudeFt: 5500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120,
        climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    }));
  });
  await open(page);
  await expect(page.locator('.profile-terrain-line.inner50')).toHaveAttribute('d', /^M.+/);
}
async function profileWindow(page: Page) {
  return page.locator('.route-profile-chart').evaluate(element => ({
    start: Number((element as HTMLElement).dataset.startNm), end: Number((element as HTMLElement).dataset.endNm),
  }));
}
async function inspectProfile(page: Page, touch = false, fraction = .5) {
  const svg = page.locator('.route-profile-chart > svg');
  const box = (await svg.boundingBox())!;
  const position = { x: 44 + (box.width - 54) * fraction, y: 60 };
  if (touch) await svg.tap({ position });
  else await page.mouse.move(box.x + position.x, box.y + position.y);
  const marker = page.locator('.profile-clearance');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAccessibleName(/Terrain clearance at/);
  const window = await profileWindow(page), distance = Number(await marker.getAttribute('data-distance-nm'));
  expect(distance).toBeGreaterThanOrEqual(window.start);
  expect(distance).toBeCloseTo(window.start + fraction * (window.end - window.start), 3);
  return distance;
}

for (const touch of [false, true]) test(`profile ${touch ? 'tap' : 'hover'} links clearance to the map and clears obsolete inspection`, async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 900 }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
      entries: [{ id: 'a', text: '372400N1221800W' }, { id: 'b', text: '374800N1221800W' }],
      profile: { cruiseAltitudeFt: 5500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test', cruiseTasKt: 120,
        climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } } },
    })));
    await open(page, 'profile&profile-probe&map');
    await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
    const chartMarker = page.locator('.profile-clearance'), mapMarker = page.getByRole('img', { name: 'Inspected route position', exact: true });
    await expect(chartMarker).toHaveCount(0); await expect(mapMarker).toHaveCount(0);
    const camera = () => page.evaluate(() => {
      const map = (window as unknown as { approachMapAudit: MapLibreMap }).approachMapAudit;
      return { center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing() };
    });
    const originalCamera = await camera();
    const markerPosition = () => page.evaluate(() => {
      const map = (window as unknown as { approachMapAudit: MapLibreMap }).approachMapAudit;
      const marker = document.querySelector('.route-profile-marker')!.getBoundingClientRect(), box = map.getContainer().getBoundingClientRect();
      const point: [number, number] = [marker.x + marker.width / 2 - box.x, marker.y + marker.height / 2 - box.y];
      return { latitude: map.unproject(point).lat, onRoute: map.queryRenderedFeatures(point, { layers: ['route-line'] }).length > 0 };
    });
    for (const fraction of [.75, .25]) {
      await inspectProfile(page, touch, fraction);
      await expect(mapMarker).toBeVisible();
      await expect(chartMarker.locator('.profile-clearance-value')).toHaveText('5400 / 5400 / 5400 ft');
      await expect.poll(async () => (await markerPosition()).onRoute).toBe(true);
      expect((await markerPosition()).latitude).toBeCloseTo(37.4 + .4 * fraction, 2);
    }
    expect(await camera()).toEqual(originalCamera);
    expect(await page.evaluate(() => window.profileProbe.calls.length)).toBe(1);
    await page.screenshot({ path: info.outputPath('profile-map-inspection.png') });
    if (!touch) {
      await page.mouse.move(1, 1);
      await expect(chartMarker).toHaveCount(0); await expect(mapMarker).toHaveCount(0);
    }
    const svg = page.locator('.route-profile-chart > svg');
    if (touch) {
      await svg.dispatchEvent('pointerleave', { pointerType: 'mouse' });
      await expect(chartMarker).toBeVisible(); await expect(mapMarker).toBeVisible();
    }
    await svg.focus(); await page.keyboard.press('Enter');
    await expect(mapMarker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(mapMarker).toHaveCount(0);
    await expect(page.locator('.route-navlog')).toHaveClass(/is-open/);
    await inspectProfile(page, touch);
    await page.locator('.profile-disclosure[open] > summary').click();
    await expect(mapMarker).toHaveCount(0);
    await page.locator('.profile-disclosure:not([open]) > summary').click();
    await expect(chartMarker).toHaveCount(0);
    await inspectProfile(page, touch);
    await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
    await expect(mapMarker).toHaveCount(0);
    await show(page); await expect(chartMarker).toHaveCount(0);
    await inspectProfile(page, touch);
    await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).fill('375000N1221800W');
    await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).press('Enter');
    await expect(chartMarker).toHaveCount(0); await expect(mapMarker).toHaveCount(0);
  } finally { await context.close(); }
});

test('profile estimates gaps, shows nested terrain, and supports wheel, drag and keyboard navigation', async ({ page }, info) => {
  await openExplorableProfile(page);
  await expect(page.locator('.profile-flight')).toHaveCount(2);
  await expect(page.locator('.profile-flight[stroke-dasharray]')).toHaveCount(1);
  await expect(page.locator('.profile-terrain-line.inner25').first()).toHaveAttribute('d', /^M.+/);
  const marker = page.locator('.profile-clearance');
  await expect(marker).toHaveCount(0);
  const initialDistance = await inspectProfile(page);
  await expect(marker).toHaveAccessibleName(/Terrain clearance at.*100%:.*50%:.*25%:/);
  await expect(marker.locator('.profile-clearance-value')).toHaveText(/^≈?−?\d+ \/ −?\d+ \/ −?\d+ ft$/);
  const initialClearance = Number(await marker.getAttribute('data-clearance-ft'));
  await expect(marker.locator('.profile-clearance-bar')).toHaveAttribute('d', /^M.+V.+/);
  const original = await profileWindow(page), svg = page.locator('.route-profile-chart > svg');
  const draft = await page.evaluate(() => localStorage.getItem('zlayer-plugin:routes:draft'));
  const box = (await svg.boundingBox())!, center = box.x + box.width * .55, y = box.y + 55;
  await page.mouse.move(center, y);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await profileWindow(page)).end - (await profileWindow(page)).start).toBeLessThan(original.end * .7);
  const zoomed = await profileWindow(page);
  expect(await inspectProfile(page)).not.toBe(initialDistance);
  await page.mouse.down(); await page.mouse.move(center - 70, y, { steps: 6 }); await page.mouse.up();
  await expect.poll(async () => (await profileWindow(page)).start).toBeGreaterThan(zoomed.start);
  await inspectProfile(page);
  expect(await page.evaluate(() => localStorage.getItem('zlayer-plugin:routes:draft'))).toBe(draft);
  await svg.focus(); await page.keyboard.press('Home');
  await expect(page.getByRole('slider', { name: 'Profile horizontal zoom' })).toHaveAttribute('aria-valuetext', '1.0 times zoom');
  await page.keyboard.press('+');
  await expect(page.getByRole('slider', { name: 'Profile horizontal zoom' })).toHaveAttribute('aria-valuetext', '2.0 times zoom');
  const beforeKey = await profileWindow(page);
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await profileWindow(page)).start).toBeGreaterThan(beforeKey.start);
  await inspectProfile(page);
  const beforeAltitude = await profileWindow(page);
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  expect(await profileWindow(page)).toEqual(beforeAltitude);
  await page.getByRole('slider', { name: 'Profile horizontal zoom' }).fill('100');
  await expect(page.getByRole('button', { name: 'Zoom profile in', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Fit entire route profile', exact: true }).click();
  expect(await profileWindow(page)).toEqual(original);
  await inspectProfile(page);
  await expect(marker).toBeVisible();
  expect(Number(await marker.getAttribute('data-clearance-ft'))).toBeCloseTo(initialClearance + 1000, 5);
  await page.getByLabel('Default cruise altitude ft MSL').fill('1000');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await inspectProfile(page);
  await expect(marker).toHaveClass('profile-clearance is-conflict');
  await expect(marker.locator('.profile-clearance-value')).toHaveText(/^≈?−\d+ \/ −?\d+ \/ −?\d+ ft$/);
  await page.locator('.route-profile-chart').screenshot({ path: info.outputPath('negative-terrain-clearance.png') });
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await inspectProfile(page);
  await expect(marker).toHaveClass('profile-clearance');
  await page.getByRole('button', { name: 'Zoom profile in', exact: true }).click();
  await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).fill('400000N1220000W');
  await page.getByRole('textbox', { name: 'Add route waypoint', exact: true }).press('Enter');
  await expect(page.getByRole('slider', { name: 'Profile horizontal zoom' })).toHaveAttribute('aria-valuetext', '1.0 times zoom');
  await expect(page.locator('.profile-terrain-line.inner50')).toHaveAttribute('d', /^M.+/);
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('terrain-bands-and-zoom.png') });
});

for (const zoomed of [false, true]) test(`one finger scrolls NavLog over the ${zoomed ? 'zoomed' : 'full'} profile without panning or selecting`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await openExplorableProfile(page);
    if (zoomed) await page.getByRole('button', { name: 'Zoom profile in', exact: true }).tap();
    const svg = page.locator('.route-profile-chart > svg'), rows = page.getByLabel('NavLog rows', { exact: true });
    await svg.scrollIntoViewIfNeeded();
    const box = (await svg.boundingBox())!, x = box.x + box.width / 2, y = box.y + 80;
    const range = await profileWindow(page), top = () => rows.evaluate(el => el.scrollTop);
    const before = await top(), cdp = await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    // At full extent swipe straight up. When zoomed, include some sideways drift.
    for (const dy of [3, 12, 30, 60, 90]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: zoomed ? x + dy / 4 : x, y: y - dy }] });
    }
    await expect.poll(top).toBeGreaterThan(before + 40);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    await expect.poll(top).toBeLessThan(before + 20);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await profileWindow(page)).toEqual(range);
    await expect(page.locator('.profile-clearance')).toHaveCount(0);
  } finally { await context.close(); }
});

test('profile pinch zoom and touch pan stay inside the graph and preserve compact controls', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await openExplorableProfile(page);
    const svg = page.locator('.route-profile-chart > svg');
    await svg.scrollIntoViewIfNeeded();
    const box = (await svg.boundingBox())!, x = box.x + box.width * .55, y = box.y + 60;
    const original = await profileWindow(page), cdp = await context.newCDPSession(page);
    const rows = page.getByLabel('NavLog rows', { exact: true }), top = await rows.evaluate(el => el.scrollTop);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 25, y, id: 1 }, { x: x + 25, y, id: 2 }] });
    for (const delta of [10, 20, 30]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [
        { x: x - 25 - delta, y: y - delta, id: 1 }, { x: x + 25 + delta, y: y - delta, id: 2 },
      ] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await profileWindow(page)).end - (await profileWindow(page)).start).toBeLessThan(original.end * .7);
    const pinched = await profileWindow(page);
    expect(await rows.evaluate(el => el.scrollTop)).toBe(top);
    await inspectProfile(page, true);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 3 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 35, y, id: 3 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect.poll(async () => (await profileWindow(page)).start).toBeGreaterThan(pinched.start);
    await inspectProfile(page, true);
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
    const controls = page.locator('.profile-view-controls');
    const sizes = await controls.getByRole('button').evaluateAll(buttons => buttons.map(button => {
      const { height, width } = button.getBoundingClientRect();
      return { height, width };
    }));
    expect(sizes).toHaveLength(3);
    expect(sizes.every(({ height, width }) => height === 32 && width >= 44)).toBe(true);
    expect(await controls.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.locator('.route-navlog-panel').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('profile-touch-zoom.png') });
    await page.getByRole('button', { name: 'Fit entire route profile', exact: true }).tap();
    expect(await profileWindow(page)).toEqual(original);
    const marker = page.locator('.profile-clearance');
    await expect(marker).toHaveCount(0);
    await inspectProfile(page, true);
    await expect(marker).toBeVisible();
    const label = (await marker.locator('.profile-clearance-value').boundingBox())!;
    const chart = (await svg.boundingBox())!;
    expect(label.height).toBeLessThanOrEqual(22);
    expect(label.x).toBeGreaterThanOrEqual(chart.x);
    expect(label.x + label.width).toBeLessThanOrEqual(chart.x + chart.width);
    expect(label.y + label.height).toBeLessThanOrEqual(chart.y + chart.height);
    await page.locator('.route-profile-chart').screenshot({ path: info.outputPath('terrain-clearance-phone.png') });
  } finally { await context.close(); }
});

test('altitude cells retain compact rows and edit an explicit fix and incoming leg', async ({ page }, info) => {
  await open(page);
  await page.locator('.profile-disclosure[open] > summary').click();
  const heights = await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
  expect(heights).toEqual([32, 32]);
  await crossing(page, 'KSFO', '0');
  await crossing(page, 'KSJC', '60');
  await expect(page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true })).toHaveText('60');
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'KSJC altitude', exact: true });
  await expect(dialog).toContainText('Climb · KSFO → KSJC');
  await expect(dialog.getByLabel('Crossing minimum ft MSL')).toHaveValue('60');
  await expect(dialog.getByLabel('Crossing maximum ft MSL')).toHaveValue('60');
  await expect(dialog.getByRole('group', { name: 'Altitude change timing' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'NavLog', exact: true })).toBeVisible();
  await aircraft(page);
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  await expect(dialog.getByText('80 KIAS · 600 ft/min', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('option', { name: 'Cruise', exact: true })).toHaveCount(1);
  await expect(dialog.getByRole('option', { name: 'Cruise climb', exact: true })).toHaveCount(0);
  await dialog.getByLabel('Incoming leg climb performance').selectOption('custom');
  await dialog.getByLabel('Leg climb speed KIAS').fill('85');
  await dialog.getByLabel('Leg climb rate ft/min').fill('800');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(page.getByRole('combobox', { name: 'Default climb mode', exact: true })).toHaveCount(0);
  await expect(page.locator('.profile-flight')).toHaveCount(1);
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Terrain corridor nautical miles each side' })).toHaveAttribute('aria-valuetext', '4 nautical miles each side');
  await expect(page.locator('.profile-clearance')).toHaveCount(0);
  await inspectProfile(page);
  await expect(page.getByRole('button', { name: 'Edit altitude at KSFO', exact: true })).toHaveText('0');
  await expect(page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true })).toHaveText('60·');
  await page.screenshot({ path: info.outputPath('navlog-profile-desktop.png') });
  await page.evaluate(() => {
    const key = 'zlayer-plugin:routes:draft', draft = JSON.parse(localStorage.getItem(key)!);
    draft.profile.legs.find((leg: { climb?: { mode: string } }) => leg.climb?.mode === 'custom').climb.performance.fuelGph = 12.7;
    localStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload(); await show(page);
  await expect(page.getByRole('button', { name: 'Aircraft Performance', exact: true })).toContainText('Profile test aircraft');
  await expect(page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true })).toHaveText('60·');
  expect(await page.locator('.route-navlog-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height))).toEqual(heights);
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  await expect(dialog.getByLabel('Incoming leg climb performance')).toHaveValue('custom');
  await expect(dialog.getByLabel('Leg climb rate ft/min')).toHaveValue('800');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('zlayer-plugin:routes:draft')!)
    .profile.legs.find((leg: { climb?: { mode: string } }) => leg.climb?.mode === 'custom').climb.performance.fuelGph)).toBe(12.7);
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  await dialog.getByLabel('Incoming leg climb performance').selectOption('default');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.evaluate(() => {
    const key = 'zlayer-plugin:routes:draft', draft = JSON.parse(localStorage.getItem(key)!);
    const [from, to] = draft.profile.crossings;
    draft.profile.legs = [{ from: from.point, to: to.point, climb: { mode: 'cruise' } }];
    localStorage.setItem(key, JSON.stringify(draft));
  });
  await page.reload(); await show(page);
  await page.getByRole('button', { name: 'Edit altitude at KSJC', exact: true }).click();
  await expect(dialog.getByLabel('Incoming leg climb performance')).toHaveValue('default');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('zlayer-plugin:routes:draft')!).profile.legs)).toEqual([]);
  await page.getByRole('button', { name: 'Aircraft Performance', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Aircraft Performance', exact: true }).getByLabel('Cruise climb rate ft/min')).toHaveValue('600');
});
