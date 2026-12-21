import { test, expect, type Page } from './route-test';
import type {} from '../browser/profile-probe';
import type { TfrNotice, TfrSnapshot } from '@zlayer/contracts';

function feature(name: string, kind: string, floor: number, ceiling: number, objectId: number) {
  return { id: `${kind === 'MOA' ? 'Special_Use_Airspace' : 'Class_Airspace'}:${name}`, name,
    kind: kind === 'MOA' ? 'SUA' : kind, type: kind === 'MOA' ? 'MOA' : `Class ${kind}`, sector: '', remarks: '', exclusion: false,
    floor: { reference: floor ? 'MSL' : 'AGL', value: floor, label: floor ? `${floor.toLocaleString('en-US')} ft MSL` : 'SFC' },
    ceiling: { reference: 'MSL', value: ceiling, label: `${ceiling.toLocaleString('en-US')} ft MSL` },
    schedule: kind === 'MOA' ? 'INTERMITTENT BY NOTAM' : '', attributes: { OBJECTID: objectId }, bounds: [-122.4, 37.3, -121.9, 37.7],
    rings: [[[-122.4, 37.3], [-121.9, 37.3], [-121.9, 37.7], [-122.4, 37.7], [-122.4, 37.3]]] };
}
async function source(page: Page) {
  const set = async (data: Record<string, unknown>) => { await page.request.post('/__test/airspace', { data }); };
  await set({ reset: true, volumes: {
    Class_Airspace: [feature('TEST B', 'B', 1500, 4500, 1), feature('TEST C', 'C', 2500, 5000, 2), feature('TEST D', 'D', 0, 2500, 3)],
    Special_Use_Airspace: [feature('TEST MOA', 'MOA', 3000, 10000, 4)],
  } });
  return { set, queries: async (): Promise<number> => (await (await page.request.get('/__test/airspace')).json()).queries };
}
test.afterEach(async ({ request }) => { await request.post('/__test/airspace', { data: { reset: true } }); });
async function open(page: Page, withWinds = false, withTfrs = false) {
  await page.addInitScript(withWinds => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
    entries: [{ id: 'departure', text: 'KSFO' }, { id: 'arrival', text: 'KSJC' }],
    ...(withWinds ? { profile: { cruiseAltitudeFt: 6500, crossings: [], legs: [], aircraft: { id: 'test', name: 'Test aircraft',
      cruiseTasKt: 120, climb: { cruise: { iasKt: 80, rateFpm: 600 } }, descent: { iasKt: 100, rateFpm: 500 } } } } : {}),
  })), withWinds);
  await page.goto(`/test/browser/routes.html?profile&profile-probe${withWinds ? '&wind-probe' : ''}${withTfrs ? '&tfrs' : ''}`);
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.locator('.route-navlog-reveal')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
}

test('surface Class D has one continuous outline across changing terrain samples', async ({ page }, info) => {
  const state = await source(page);
  await state.set({ volumes: { Class_Airspace: [feature('TEST D', 'D', 0, 2500, 3)], Special_Use_Airspace: [] } });
  await open(page);
  await page.evaluate(() => {
    window.profileProbe.elevations = Array.from({ length: 24 }, (_, i) => 100 + i % 3 * 100);
    window.profileProbe.source('varying-ground');
  });
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  await expect(page.locator('.profile-terrain:has(title)')).toHaveCount(24);
  const shape = page.locator('.profile-airspace-d path');
  await expect(shape).toBeVisible();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const interior = await shape.evaluate(element => {
      const path = element as SVGPathElement, box = path.getBBox();
      return Array.from({ length: 23 }, (_, i) => {
        const point = new DOMPoint(box.x + box.width * (i + 1) / 24, box.y + box.height * .3);
        return { filled: path.isPointInFill(point), stroked: path.isPointInStroke(point) };
      });
    });
    expect(interior).toEqual(Array.from({ length: 23 }, () => ({ filled: true, stroked: false })));
    await expect(page.locator('.profile-airspace-d text')).toHaveText('D');
    await page.locator('.route-profile-chart').screenshot({ path: info.outputPath(`class-d-${width}.png`) });
  }
  const area = page.getByRole('button', { name: /^TEST D/ });
  await area.focus(); await area.press('Enter');
  const details = page.getByRole('region', { name: 'Selected airspace' });
  await expect(details).toContainText('SFC – 2,500 ft MSL');
  await expect(details).toContainText('Surface/AGL uses sampled centerline terrain');
  expect(await details.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath('class-d-details.png') });
});

test('class precedence controls shading and selection while SUA overlaps remain; navigation reuses source geometry', async ({ page }, info) => {
  const state = await source(page); await open(page);
  await expect(page.locator('.profile-airspace')).toHaveCount(4);
  const b = page.getByRole('button', { name: /^TEST B/ });
  await b.focus(); await b.press('Enter');
  await expect(page.getByRole('region', { name: 'Selected airspace' })).toContainText('1,500 ft MSL – 4,500 ft MSL');
  await page.getByRole('button', { name: 'Close airspace details' }).click();
  const graph = page.locator('.route-profile-chart > svg');
  const box = await graph.boundingBox(); if (!box) throw new Error('No profile');
  // Published B, C and SUA overlap at 3,500 ft; only B and independent SUA remain.
  const filled = await graph.evaluate(element => {
    const svg = element as SVGSVGElement, px = svg.viewBox.baseVal.width / 2, py = 72;
    return [...element.querySelectorAll<SVGPathElement>('.profile-airspace path')].filter(path =>
      path.isPointInFill(new DOMPoint(px, py))).map(path => path.parentElement!.getAttribute('aria-label'));
  });
  expect(filled).toHaveLength(2); expect(filled.some(label => label?.startsWith('TEST B'))).toBe(true);
  expect(filled.some(label => label?.startsWith('TEST MOA'))).toBe(true);
  await graph.click({ position: { x: box.width / 2, y: box.width / (await graph.evaluate(e => (e as SVGSVGElement).viewBox.baseVal.width)) * 72 } });
  const details = page.getByRole('region', { name: 'Selected airspace' });
  await expect(details).toContainText('TEST B'); await expect(details).toContainText('TEST MOA');
  await expect(details).not.toContainText('TEST C');
  await page.getByRole('button', { name: 'Close airspace details' }).click();
  await page.getByRole('button', { name: 'Zoom profile in' }).click();
  const start = await page.locator('.route-profile-chart').getAttribute('data-start-nm');
  await graph.scrollIntoViewIfNeeded();
  const dragBox = await graph.boundingBox(); if (!dragBox) throw new Error('No profile');
  await page.mouse.move(dragBox.x + dragBox.width * .6, dragBox.y + 60); await page.mouse.down();
  await page.mouse.move(dragBox.x + dragBox.width * .4, dragBox.y + 60, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('.route-profile-chart')).not.toHaveAttribute('data-start-nm', start!);
  await expect(details).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit entire route profile' }).click();
  await page.getByRole('button', { name: 'Edit KSJC altitude', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'KSJC altitude' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500'); await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await page.getByRole('slider', { name: 'Terrain corridor nautical miles each side' }).fill('2');
  await page.locator('.profile-disclosure[open] > summary').click();
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(page.locator('.profile-airspace')).toHaveCount(4); expect(await state.queries()).toBe(3);
  await page.screenshot({ path: info.outputPath('airspace-profile.png') });
  await page.getByLabel('Airspace B/C/D + SUA').uncheck(); await expect(page.locator('.profile-airspace')).toHaveCount(0);
  await page.getByLabel('Airspace B/C/D + SUA').check(); await expect(page.locator('.profile-airspace')).toHaveCount(4);
  expect(await state.queries()).toBe(3);
});

test('a higher class cuts a hole without subdivision walls when lower bands split and rejoin', async ({ page }) => {
  const state = await source(page), b = feature('INNER B', 'B', 2000, 4000, 1);
  b.bounds = [-122.24, 37.3, -122.10, 37.7];
  b.rings = [[[-122.24, 37.3], [-122.10, 37.3], [-122.10, 37.7], [-122.24, 37.7], [-122.24, 37.3]]];
  await state.set({ volumes: { Class_Airspace: [b, feature('OUTER C', 'C', 1000, 6000, 2)] } });
  await open(page);
  await page.getByLabel('Default cruise altitude ft MSL').fill('6500');
  await page.getByLabel('Default cruise altitude ft MSL').press('Enter');
  await expect(page.locator('.profile-airspace-b path')).toBeVisible();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const result = await page.locator('.profile-airspaces').evaluate(element => {
      const b = element.querySelector<SVGPathElement>('.profile-airspace-b path')!;
      const c = element.querySelector<SVGPathElement>('.profile-airspace-c path')!;
      const box = b.getBBox(), outer = c.getBBox();
      const at = (x: number, y: number) => ({ fill: c.isPointInFill(new DOMPoint(x, y)), stroke: c.isPointInStroke(new DOMPoint(x, y)) });
      return { hole: at(box.x + box.width / 2, box.y + box.height / 2),
        above: at(box.x + box.width / 2, (outer.y + box.y) / 2),
        below: at(box.x + box.width / 2, (box.y + box.height + outer.y + outer.height) / 2),
        seams: [box.x, box.x + box.width].map(x => at(x, (outer.y + box.y) / 2)) };
    });
    expect(result.hole.fill).toBe(false);
    expect(result.above.fill).toBe(true); expect(result.below.fill).toBe(true);
    expect(result.seams).toEqual([{ fill: true, stroke: false }, { fill: true, stroke: false }]);
  }
});

test('airspace worker failure recovers and a new worker reuses verified files when the feed is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.Worker, workers: Worker[] = [];
    Object.assign(window, { airspaceWorkers: workers });
    window.Worker = class extends Original {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        if (String(args[0]).includes('airspace.worker')) workers.push(this);
      }
    };
  });
  const state = await source(page); await state.set({ hold: true });
  await open(page);
  await expect.poll(state.queries).toBe(1);
  await page.evaluate(() => {
    const workers = (window as typeof window & { airspaceWorkers: Worker[] }).airspaceWorkers;
    workers.at(-1)!.dispatchEvent(new Event('error'));
  });
  await expect(page.getByRole('button', { name: 'Retry airspace' })).toBeVisible();
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  await state.set({ hold: false }); await page.getByRole('button', { name: 'Retry airspace' }).click();
  await expect(page.locator('.profile-airspace')).toHaveCount(4);
  expect(await page.evaluate(() => (window as typeof window & { airspaceWorkers: Worker[] }).airspaceWorkers.length)).toBe(2);
  const previous = await state.queries(); await state.set({ failure: true });
  await page.reload();
  await page.getByRole('button', { name: 'Route actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
  await expect(page.locator('.profile-airspace')).toHaveCount(4);
  expect(await state.queries(), 'only the manifest is retried; saved geometry works across worker/page restarts').toBe(previous + 1);
});

test('failed airspace recovers on retry; hiding cancels pending results and compact touch details fit', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    const state = await source(page); await state.set({ failure: true });
    await open(page);
    await expect(page.getByRole('button', { name: 'Retry airspace' })).toBeVisible();
    await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
    await state.set({ failure: false });
    await page.getByRole('button', { name: 'Retry airspace' }).tap();
    await expect(page.locator('.profile-airspace')).toHaveCount(4);
    const graph = page.locator('.route-profile-chart > svg');
    const size = await graph.evaluate(e => ({ width: e.getBoundingClientRect().width,
      scale: e.getBoundingClientRect().width / (e as SVGSVGElement).viewBox.baseVal.width }));
    // Tap the visible part at 6,000 ft; the MOA's true ceiling extends above the plot.
    await graph.tap({ position: { x: size.width / 2, y: 34 * size.scale } });
    const details = page.getByRole('region', { name: 'Selected airspace' });
    await expect(details).toContainText('INTERMITTENT BY NOTAM');
    expect(await details.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('airspace-phone.png') });
    await page.getByLabel('Airspace B/C/D + SUA').uncheck();
    await page.reload();
    await page.getByRole('button', { name: 'Route actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
    await expect(page.getByLabel('Airspace B/C/D + SUA')).not.toBeChecked();
    await state.set({ hold: true });
    const previous = await state.queries();
    await page.getByLabel('Airspace B/C/D + SUA').check();
    await expect.poll(state.queries).toBe(previous + 1);
    await page.getByLabel('Airspace B/C/D + SUA').uncheck(); await state.set({ hold: false });
    await expect(page.locator('.profile-airspace')).toHaveCount(0);
    await page.getByLabel('Airspace B/C/D + SUA').check();
    await expect(page.locator('.profile-airspace')).toHaveCount(4);
  } finally { await context.close(); }
});

for (const layout of [
  { name: 'desktop', width: 1280, height: 900, theme: 'dark' },
  { name: 'phone', width: 320, height: 740, theme: 'light' },
]) test(`airspace loading, failure details, retry and empty-source metadata remain accessible on ${layout.name}`, async ({ page }, info) => {
  await page.setViewportSize({ width: layout.width, height: layout.height });
  const state = await source(page);
  await state.set({ hold: true, volumes: { Class_Airspace: [], Special_Use_Airspace: [] } });
  await open(page, true);
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, layout.theme);
  const status = page.getByRole('group', { name: 'Airspace status', exact: true });
  await expect(status.getByRole('status')).toHaveText('Loading airspace…');
  await status.scrollIntoViewIfNeeded();
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`${layout.name}-loading.png`) });
  await state.set({ failure: true, hold: false });
  await expect(status.getByRole('status')).toHaveText('Airspace unavailable');
  const failure = status.locator('summary');
  await failure.focus(); await failure.press('Enter');
  await expect(status.locator('details')).toHaveAttribute('open', '');
  await expect(status.locator('details p')).not.toBeEmpty();
  expect(await status.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`${layout.name}-failure.png`) });
  await state.set({ failure: false }); await status.getByRole('button', { name: 'Retry airspace' }).click();
  await expect(status).toContainText('No B/C/D or SUA along this route');
  await expect(page.locator('.profile-airspace')).toHaveCount(0);
  const sourceDetails = page.locator('.route-navlog-notes .profile-airspace-source');
  const summary = sourceDetails.locator('summary');
  await expect(summary).toHaveText('Airspace source & limits');
  await expect(page.locator('.navlog-profile .profile-airspace-source')).toHaveCount(0);
  await expect(page.locator('.route-navlog-notes > details > summary')).toHaveText(['Airspace source & limits', 'Wind source & timing']);
  await summary.focus(); await summary.press('Enter');
  await expect(sourceDetails).toHaveAttribute('open', '');
  await expect(sourceDetails).toContainText('FAA checked'); await expect(sourceDetails).toContainText('B/C/D updated');
  await expect(sourceDetails).toContainText('SUA updated'); await expect(sourceDetails).toContainText('00:00Z');
  expect(await sourceDetails.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await summary.scrollIntoViewIfNeeded();
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`${layout.name}-source.png`) });
  await summary.press('Enter');
  await page.locator('.navlog-wind-details summary').scrollIntoViewIfNeeded();
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`${layout.name}-source-footer.png`) });
  const queries = await state.queries();
  await page.locator('.profile-disclosure[open] > summary').click();
  await expect(sourceDetails).toHaveCount(0);
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(sourceDetails).toBeVisible();
  expect(await state.queries()).toBe(queries);
  await page.getByLabel('Airspace B/C/D + SUA').uncheck(); await expect(status).toHaveCount(0);
  await expect(sourceDetails).toHaveCount(0);
});

test('inverted AGL limits warn without hiding valid airspace', async ({ page }) => {
  const state = await source(page);
  const inverted = { ...feature('INVERTED', 'B', 0, 0, 1),
    floor: { reference: 'AGL', value: 2000, label: '2,000 ft AGL' },
    ceiling: { reference: 'AGL', value: 500, label: '500 ft AGL' } };
  await state.set({ volumes: { Class_Airspace: [inverted, feature('VALID', 'C', 1000, 4000, 2)] } });
  await open(page);
  await expect(page.getByText('Sampled terrain maxima', { exact: true })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Airspace coverage' })).toContainText('inconsistent');
  await expect(page.locator('.profile-airspace-b')).toHaveCount(0);
  await expect(page.locator('.profile-airspace-c path')).toBeVisible();
});

test('unavailable bounds and long selected-airspace details fit narrow and enlarged layouts in both themes', async ({ browser }, info) => {
  const context = await browser.newContext({ deviceScaleFactor: 2 }), page = await context.newPage();
  try {
    const state = await source(page), unknown = { ...feature('UNKNOWN B LIMIT', 'B', 1500, 4500, 5), floor: null };
    const moa = { ...feature('LONG PUBLISHED SPECIAL USE AIRSPACE NAME — NORTHERN TRAINING SECTOR', 'MOA', 3000, 18000, 6),
      sector: 'NORTHWEST EXTENSION', floor: { reference: 'FL', value: 30, label: 'FL030' }, ceiling: { reference: 'FL', value: 180, label: 'FL180' },
      remarks: 'Published source remarks and contact information remain readable: https://example.test/airspace/long-published-sector-reference-without-breaks' };
    await state.set({ volumes: { Class_Airspace: [unknown], Special_Use_Airspace: [moa] } });
    await open(page);
    const warning = page.getByRole('status', { name: 'Airspace coverage' });
    await expect(warning).toContainText('1 airspace area cannot be fully drawn');
    const details = page.getByRole('region', { name: 'Selected airspace' });
    for (const [width, height, theme] of [[1280, 900, 'dark'], [320, 740, 'light'], [640, 450, 'dark']] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      if (width === 640) await page.addStyleTag({ content: ':is(.profile-airspace-details, .profile-airspace-status, .profile-airspace-warning), :is(.profile-airspace-details, .profile-airspace-status, .profile-airspace-warning) * { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } .profile-airspace-details p { margin-bottom: 2em !important; }' });
      await warning.scrollIntoViewIfNeeded();
      await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`bounds-${width}.png`) });
      const area = page.getByRole('button', { name: /^LONG PUBLISHED SPECIAL USE/ });
      await area.focus(); await area.press('Enter');
      await expect(details).toContainText('FL030 – FL180');
      await expect(details).toContainText('Flight levels plotted at nominal feet');
      await expect(details).toContainText('INTERMITTENT BY NOTAM');
      expect(await details.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
      await details.getByRole('heading', { name: 'Selected airspace' }).scrollIntoViewIfNeeded();
      await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`details-${width}.png`) });
      await details.getByRole('button', { name: 'Close airspace details' }).click();
      await expect(details).toHaveCount(0);
    }
  } finally { await context.close(); }
});


for (const width of [320, 1280]) test(`TFR profile shares the NOTAM source, timing and optional lifecycle at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 });
  const now = Date.now();
  await page.clock.install({ time: now });
  const geometry: NonNullable<TfrNotice['areas'][number]['geometry']> = { type: 'Polygon', coordinates: [
    [[-122.4, 37.3], [-121.9, 37.3], [-121.9, 37.7], [-122.4, 37.7], [-122.4, 37.3]],
  ] };
  const notice: TfrNotice = { id: '6/1234', title: 'Profile test restriction', type: 'SECURITY', facility: 'ZOA', state: 'CA',
    modifiedAt: now, detailCheckedAt: now, startsAt: now - 1000, endsAt: now + 180_000, text: 'Original FAA test NOTAM',
    areas: [
      { id: 'active', name: 'Active area', lower: 'SFC', upper: '4500 ft MSL', geometry, windows: [{ startsAt: now - 1000, endsAt: now + 180_000 }] },
      { id: 'next', name: 'Upcoming area', lower: '1000 ft AGL', upper: '5000 ft MSL', geometry, windows: [{ startsAt: now + 60_000, endsAt: now + 180_000 }] },
      { id: 'unknown', name: 'Unknown schedule', lower: 'SFC', upper: '5000 ft MSL', geometry, windows: null },
      { id: 'altitude', name: 'Unknown altitude', lower: 'SFC', upper: 'Check altitude', geometry, windows: null },
      { id: 'boundary', name: 'Missing boundary', lower: 'SFC', upper: '5000 ft MSL', geometry: null, windows: null },
    ] };
  const textArea = { ...notice.areas[0]!, geometry: null, textGeometry: geometry, name: 'Text boundary' };
  const snapshot: TfrSnapshot = { schemaVersion: 1, source: 'FAA-TFR', checkedAt: now, notices: [notice,
    { ...notice, id: '6/1235', noGraphic: true, areas: [textArea] },
    { ...notice, id: '6/1236', noGraphic: true, areas: [{ ...notice.areas[0]!, geometry: null }] },
  ] };
  let reads = 0;
  await page.route('**/api/notams/tfrs', route => { reads++; return route.fulfill({ json: snapshot }); });
  await page.addInitScript(() => {
    const Original = Worker;
    Object.assign(window, { profileWorkerCount: 0 });
    window.Worker = class extends Original {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        if (String(args[0]).includes('airspace.worker')) (window as typeof window & { profileWorkerCount: number }).profileWorkerCount++;
      }
    };
  });
  const sourceState = await source(page); await sourceState.set({ failure: true });
  await open(page, false, true);
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, width === 320 ? 'light' : 'dark');
  const shapes = page.locator('.profile-airspace-tfr');
  await expect(shapes).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Retry airspace', exact: true })).toBeVisible();
  await sourceState.set({ failure: false });
  await page.getByRole('button', { name: 'Retry airspace', exact: true }).click();
  await expect(page.locator('.profile-airspace-b')).toHaveCount(1);
  await expect(page.getByRole('status', { name: 'Airspace coverage' })).toContainText('1 airspace area');
  await expect(page.getByRole('group', { name: 'TFR status', exact: true })).toContainText('1 national TFR notice needs source review');
  await expect(page.getByRole('group', { name: 'TFR status', exact: true })).toContainText('1 unmapped nationwide');
  const upcoming = page.getByRole('button', { name: /TFR 6\/1234.*Upcoming area/ });
  const colors = await page.evaluate(() => {
    const element = document.createElement('span'); document.body.append(element);
    const result = ['danger', 'caution'].map(role => { element.style.color = `var(--text-tag-${role})`; return getComputedStyle(element).color; });
    element.remove(); return result;
  });
  await expect(upcoming).toHaveCSS('color', colors[1]!);
  await expect(page.getByRole('button', { name: /TFR 6\/1234.*Unknown schedule/ })).toHaveCSS('color', colors[0]!);
  const labels = await page.locator('.profile-airspace text').evaluateAll(elements => elements.map(element => {
    const { left, right, top, bottom } = element.getBoundingClientRect(); return { left, right, top, bottom };
  }));
  for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) {
    expect(a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top, 'airspace labels must not overlap').toBe(false);
  }
  await page.locator('.route-profile-chart > svg').screenshot({ path: info.outputPath(`tfr-graph-${width}.png`) });
  await page.getByRole('button', { name: /TFR 6\/1235.*Text boundary/ }).press('Enter');
  await expect(page.getByRole('region', { name: 'Selected airspace' })).toContainText('Boundary and altitude from NOTAM text');
  await upcoming.focus(); await upcoming.press('Enter');
  const details = page.getByRole('region', { name: 'Selected airspace' });
  await expect(details).toContainText('1000 ft AGL – 5000 ft MSL');
  await expect(details).toContainText('Upcoming');
  await expect(details.getByRole('link', { name: 'FAA notice', exact: true })).toHaveAttribute('href', /detail_6_1234$/);
  await details.locator('summary').click(); await expect(details).toContainText('Original FAA test NOTAM');
  expect(await details.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.locator('.route-navlog-panel').screenshot({ path: info.outputPath(`tfr-profile-${width}.png`) });
  const workerCount = () => page.evaluate(() => (window as typeof window & { profileWorkerCount: number }).profileWorkerCount);
  const prepared = await workerCount(); expect(reads).toBe(1);
  await page.clock.fastForward(65_000);
  await expect(upcoming).toHaveCSS('color', colors[0]!);
  await expect(details).toContainText('Active');
  expect(await workerCount()).toBe(prepared); expect(reads).toBe(1);
  await page.locator('.profile-disclosure[open] > summary').click();
  await page.locator('.profile-disclosure:not([open]) > summary').click();
  await expect(shapes).toHaveCount(4); expect(await workerCount()).toBe(prepared);
  await page.evaluate(() => window.profileConnections.notams!.deactivate());
  await expect(shapes).toHaveCount(0); await expect(page.locator('.profile-airspace-b')).toHaveCount(1);
  await expect(page.getByRole('group', { name: 'TFR status', exact: true })).toContainText('Enable NOTAMs');
  await page.evaluate(() => window.profileConnections.notams!.activate());
  await expect(shapes).toHaveCount(4);
  await page.clock.fastForward(180_000);
  await expect(shapes).toHaveCount(0); await expect(page.locator('.profile-airspace-b')).toHaveCount(1);
});
