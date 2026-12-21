import { expect, test, type Page, type Locator } from './route-test';
import type { RulerLayer } from '../../src/layers/ruler/layer';
import { entryIds } from './route-editor-helpers';
import { openPluginSettings } from './settings';
import { gridFixture } from '../fixtures/awc-grids';
import { WEATHER_NOW } from '../fixtures/awc-advisories';

declare global { interface Window { rulerAudit: { layer: RulerLayer } } }
test.use({ hasTouch: true });

const toggle = (page: Page) => page.getByRole('button', { name: 'Measure distance and bearing', exact: true });
const grip = (page: Page, endpoint: 'start' | 'end') => page.getByRole('button', { name: `Move ${endpoint} point ${endpoint === 'start' ? 'A' : 'B'}` });
const snapshot = (page: Page) => page.evaluate(() => window.rulerAudit.layer.getSnapshot());
const center = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
async function fixture(page: Page) {
  await page.goto('/test/browser/route-map.html?ruler');
  await page.waitForFunction(() => window.routeMapAudit?.map.getLayer('ruler-line'));
  await toggle(page).click();
}
async function mouseDrag(page: Page, locator: Locator, dx: number, dy: number, release = true) {
  const point = await center(locator);
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + dx, point.y + dy, { steps: 5 });
  if (release) await page.mouse.up();
}

test('workspace layout changes reposition an obscured grip without changing endpoints or resizing the map', async ({ page }) => {
  await page.goto('/'); await expect(toggle(page)).toBeEnabled(); await toggle(page).tap();
  const map = (await page.getByLabel('Aviation chart map').boundingBox())!;
  await page.touchscreen.tap(map.x + map.width * .5, map.y + map.height * .55);
  const before = await center(grip(page, 'end'));
  const anchors = await page.locator('.ruler-crosshair').evaluateAll(nodes => nodes.map(node => node.getAttribute('transform')));
  await page.evaluate(({ x, y }) => {
    const stage = document.querySelector('.map-stage')!, rect = stage.getBoundingClientRect();
    const cover = document.createElement('div'); cover.id = 'ruler-layout-cover'; cover.dataset.mapOccupied = '';
    Object.assign(cover.style, { position: 'absolute', pointerEvents: 'none', width: '60px', height: '60px',
      left: `${x - rect.left - 30}px`, top: `${y - rect.top - 30}px` });
    stage.append(cover);
  }, before);
  await expect.poll(async () => {
    const next = await center(grip(page, 'end')); return Math.hypot(next.x - before.x, next.y - before.y);
  }).toBeGreaterThan(40);
  expect(await page.locator('.ruler-crosshair').evaluateAll(nodes => nodes.map(node => node.getAttribute('transform')))).toEqual(anchors);
  expect(await page.getByLabel('Aviation chart map').boundingBox()).toEqual(map);
  await page.locator('#ruler-layout-cover').evaluate(node => node.remove());
  await expect.poll(() => center(grip(page, 'end'))).toEqual(before);
});

test('mouse uses two clicks, grips preserve offsets, and measurement owns route gestures', async ({ page }) => {
  await fixture(page);
  // Start exactly on a route waypoint, where ordinary input would edit/select the route.
  const start = await page.evaluate(() => {
    const point = window.routeMapAudit.map.project([-120, 35]);
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(start.x, start.y);
  await expect(grip(page, 'start')).toBeVisible();
  await expect(grip(page, 'end')).toBeHidden();
  await expect(page.locator('.ruler-prompt')).toHaveText('Choose end point B');
  await page.mouse.click(start.x + 200, start.y - 100);
  await expect(page.locator('.ruler-bearing')).toHaveText(/\d{3}°M/);
  await expect(page.locator('.ruler-true-bearing')).toHaveText(/\d{3}°T/);
  const before = await snapshot(page);
  const mapBefore = await page.evaluate(() => window.routeMapAudit.map.getCenter().toArray());
  const positionsBefore = await page.evaluate(() => {
    const s = window.rulerAudit.layer.getSnapshot();
    const point = window.routeMapAudit.map.project(s.end!);
    return [point.x, point.y];
  });
  const knob = await center(grip(page, 'end'));
  expect(Math.hypot(knob.x - positionsBefore[0]!, knob.y - positionsBefore[1]!)).toBeGreaterThan(40);
  await mouseDrag(page, grip(page, 'end'), 80, 50, false);
  const during = await snapshot(page);
  expect(during.start).toEqual(before.start);
  expect(during.end).not.toEqual(before.end);
  const end = await page.evaluate(() => {
    const point = window.routeMapAudit.map.project(window.rulerAudit.layer.getSnapshot().end!);
    return [point.x, point.y];
  });
  expect(end[0]! - positionsBefore[0]!).toBeCloseTo(80, 0);
  expect(end[1]! - positionsBefore[1]!).toBeCloseTo(50, 0);
  const movingKnob = await center(grip(page, 'end'));
  expect(movingKnob.x - end[0]!).toBeCloseTo(knob.x - positionsBefore[0]!, 0);
  expect(movingKnob.y - end[1]!).toBeCloseTo(knob.y - positionsBefore[1]!, 0);
  await page.mouse.up();
  expect(await page.evaluate(() => window.routeMapAudit.map.getCenter().toArray())).toEqual(mapBefore);
  const committed = await snapshot(page);
  await page.mouse.click(900, 700);
  expect(await snapshot(page)).toEqual(committed);
  await expect(page.getByLabel('Edits')).toHaveText('0');
  await expect(page.getByLabel('Selection')).toHaveText('None');
  await page.getByRole('button', { name: 'Close ruler', exact: true }).click();
  await expect(grip(page, 'end')).toBeHidden();
  await page.mouse.click(start.x, start.y);
  await expect(page.getByLabel('Selection')).toContainText('KSBA');
  await expect(page.getByRole('alert')).toBeEmpty();
});

test('touch creates B above A, then either grip can move without moving the map', async ({ page }, info) => {
  await page.setViewportSize({ width: 744, height: 1133 });
  await fixture(page);
  await page.touchscreen.tap(340, 550);
  const initial = await snapshot(page);
  expect(initial.touch).toBe(true);
  expect(initial.provisional).toBe(true);
  await expect(page.locator('.ruler-prompt')).toHaveText('Drag B to measure');
  const projected = await page.evaluate(() => {
    const s = window.rulerAudit.layer.getSnapshot(), map = window.routeMapAudit.map;
    const a = map.project(s.start!), b = map.project(s.end!);
    return { a: [a.x, a.y], b: [b.x, b.y], camera: map.getCenter().toArray() };
  });
  expect(projected.b[0]).toBeCloseTo(projected.a[0]!, 0);
  expect(projected.b[1]).toBeCloseTo(projected.a[1]! - 120, 0);
  const session = await page.context().newCDPSession(page);
  for (const endpoint of ['end', 'start'] as const) {
    const point = await center(grip(page, endpoint));
    const box = (await grip(page, endpoint).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(48);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 100, y: point.y + 60 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await session.detach();
  const final = await snapshot(page);
  expect(final.provisional).toBe(false);
  expect(final.start).not.toEqual(initial.start);
  expect(final.end).not.toEqual(initial.end);
  expect(await page.evaluate(() => window.routeMapAudit.map.getCenter().toArray())).toEqual(projected.camera);
  await expect(page.locator('.ruler-bearing')).toHaveText(/\d{3}°M/);
  await page.screenshot({ path: info.outputPath('ruler-touch-portrait.png') });
  await page.setViewportSize({ width: 1133, height: 744 });
  expect(await snapshot(page)).toEqual(final);
  await expect(grip(page, 'start')).toBeVisible();
  await expect(grip(page, 'end')).toBeVisible();
  await page.screenshot({ path: info.outputPath('ruler-touch-landscape.png') });
});

test('pan and pinch never place points and keep existing endpoints anchored', async ({ page }) => {
  await fixture(page);
  const session = await page.context().newCDPSession(page);
  const pinch = async () => {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 350, y: 600, id: 1 }, { x: 500, y: 600, id: 2 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 280, y: 600, id: 1 }, { x: 570, y: 600, id: 2 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(() => !window.routeMapAudit.map.isMoving());
  };
  const zoom = await page.evaluate(() => window.routeMapAudit.map.getZoom());
  await pinch();
  expect((await snapshot(page)).start).toBeNull();
  expect(await page.evaluate(() => window.routeMapAudit.map.getZoom())).toBeGreaterThan(zoom);
  await page.mouse.move(400, 700); await page.mouse.down();
  await page.mouse.move(480, 710, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => !window.routeMapAudit.map.isMoving());
  expect((await snapshot(page)).start).toBeNull();
  await page.touchscreen.tap(600, 430);
  const fixed = await snapshot(page);
  await pinch();
  expect(await snapshot(page)).toEqual(fixed);
  await session.detach();
});

for (const reason of ['Escape', 'blur', 'outside', 'second finger'] as const) {
  test(`${reason} cancels a grip drag without committing its preview`, async ({ page }) => {
    await fixture(page);
    await page.touchscreen.tap(500, 450);
    const before = await snapshot(page);
    await mouseDrag(page, grip(page, 'end'), 80, 40, false);
    expect((await snapshot(page)).end).not.toEqual(before.end);
    if (reason === 'Escape') await page.keyboard.press('Escape');
    if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    if (reason === 'outside') await page.mouse.move(-20, 400);
    if (reason === 'second finger') {
      const session = await page.context().newCDPSession(page);
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 650 }] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await session.detach();
    }
    await page.mouse.up();
    expect(await snapshot(page)).toEqual(before);
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.routeMapAudit.map.dragPan.isEnabled() && window.routeMapAudit.map.touchZoomRotate.isEnabled())).toBe(true);
  });
}

for (const interruption of ['touch cancel', 'second finger'] as const) {
  test(`${interruption} rolls back a real touch drag and leaves the next grip usable`, async ({ page }) => {
    await fixture(page);
    await page.touchscreen.tap(500, 450);
    const before = await snapshot(page), point = await center(grip(page, 'end'));
    const session = await page.context().newCDPSession(page);
    const moved = { x: point.x + 70, y: point.y + 40, id: 1 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [moved] });
    expect((await snapshot(page)).end).not.toEqual(before.end);
    if (interruption === 'touch cancel') {
      await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    } else {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [moved, { x: 200, y: 650, id: 2 }] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    expect(await snapshot(page)).toEqual(before);
    const next = await center(grip(page, 'end'));
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...next, id: 1 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: next.x + 30, y: next.y + 20, id: 1 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect((await snapshot(page)).end).not.toEqual(before.end);
    expect((await snapshot(page)).provisional).toBe(false);
    await session.detach();
  });
}

test('reverse, keyboard adjustment, restart and Escape have explicit effects', async ({ page }) => {
  await fixture(page);
  await page.mouse.click(400, 450); await page.mouse.click(700, 400);
  const before = await snapshot(page);
  await page.getByRole('button', { name: 'Reverse ruler direction' }).click();
  const reversed = await snapshot(page);
  expect(reversed.start).toEqual(before.end);
  expect(reversed.end).toEqual(before.start);
  await grip(page, 'start').focus(); await page.keyboard.press('ArrowRight');
  expect((await snapshot(page)).start).not.toEqual(reversed.start);
  await page.getByRole('button', { name: 'New measurement' }).click();
  expect((await snapshot(page)).start).toBeNull();
  await expect(page.locator('.ruler-prompt')).toHaveText('Choose start point A');
  await page.keyboard.press('Escape');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle(page)).toBeFocused();
  expect(await page.evaluate(() => window.routeMapAudit.map.doubleClickZoom.isEnabled())).toBe(true);
});

test('missing magnetic data keeps true bearing available and leaves magnetic bearing empty', async ({ page }) => {
  await page.route('**/nav/magnetic-model.json*', route => route.abort());
  await fixture(page);
  await page.mouse.click(400, 450); await page.mouse.click(700, 400);
  await expect(page.locator('.ruler-bearing')).toHaveText('—');
  await expect(page.locator('.ruler-true-bearing')).toHaveText(/\d{3}°T/);
  await expect(page.locator('.ruler-reference')).toHaveText('Magnetic bearing unavailable');
});

const cruiser = { id: 'ruler', name: 'Cruiser', cruiseTasKt: 120,
  climb: { cruise: { iasKt: 90, rateFpm: 500 } }, descent: { iasKt: 100, rateFpm: 500 } };

test('the ruler uses NavLog settings without waypoints and survives Weather and Routes reloads', async ({ page, request }, info) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await page.clock.setFixedTime(WEATHER_NOW);
  await page.addInitScript(aircraft => {
    localStorage.setItem('zlayers-map-view-v1', JSON.stringify({ version: 1, center: [-122, 37], zoom: 9 }));
    localStorage.setItem('zlayer-plugin:routes:aircraft', JSON.stringify({ version: 1, aircraft: [aircraft] }));
  }, { ...cruiser, cruiseFuelGph: 8 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(toggle(page)).toBeEnabled();
  await toggle(page).click();
  await page.mouse.click(415, 460); await page.mouse.click(865, 460);
  const card = page.getByRole('region', { name: 'Ruler measurement' });
  const estimate = card.getByRole('group', { name: 'Cruise estimate' }), values = estimate.locator('dd');
  const wind = card.getByRole('switch', { name: 'Winds' });
  await expect(card).toContainText('Set aircraft in NavLog');
  await expect(estimate).toHaveCount(0);
  await expect(page.locator('.ruler-true-bearing')).toHaveText('090°T');
  await expect(card.locator('.ruler-bearing')).toHaveText(/\d{3}°M/);
  const original = await card.locator('.ruler-values').innerText();
  await page.getByRole('button', { name: 'Show NavLog', exact: true }).click();
  await page.getByRole('button', { name: 'Aircraft Performance' }).click();
  await page.getByLabel('Saved aircraft').selectOption({ label: cruiser.name });
  await page.getByRole('button', { name: 'Save & use' }).click();
  await expect(estimate).toContainText('Cruise 5,500 ft');
  await expect(wind).toBeChecked();
  await expect(card.locator('.ruler-bearings')).toContainText('BRG');
  await expect(values).toHaveText([/\d{3}°M/, '145 kt', '0:12', '1.6']);
  await expect(estimate.locator('dt')).toHaveText(['HDG', 'GS', 'ETE', 'Fuel US gal']);
  expect(await values.first().innerText()).not.toBe(await card.locator('.ruler-bearing').innerText());
  expect(await card.locator('.ruler-values').innerText()).toBe(original);
  const cruise = page.getByLabel('Default cruise altitude ft MSL');
  await cruise.fill('11500'); await cruise.press('Enter');
  await expect(estimate).toContainText('Still air · No coverage');
  await expect(values).toHaveText(['—', '120 kt', '0:15', '2.0']);
  const setUnit = async (unit: 'KIAS' | 'KTAS') => {
    await page.getByRole('button', { name: 'Aircraft Performance' }).click();
    await page.getByLabel('Cruise speed unit', { exact: true }).selectOption(unit);
    await page.getByRole('button', { name: 'Save & use' }).click();
  };
  await setUnit('KIAS');
  await expect(values).toHaveText(['—', '143 kt', '0:12', '1.7']);
  await expect(estimate).toHaveAttribute('title', /120 KIAS .*143\.0 KTAS/);
  await setUnit('KTAS');
  await cruise.fill('6500'); await cruise.press('Enter');
  const setDeparture = async (time: string) => {
    await page.getByRole('button', { name: /^Estimated departure time UTC/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Departure', exact: true });
    await dialog.getByRole('button', { name: 'UTC', exact: true }).click();
    await dialog.getByLabel('Date', { exact: true }).fill('2026-09-22');
    await dialog.getByLabel('Time', { exact: true }).fill(time);
    await dialog.getByRole('button', { name: 'Apply' }).click();
  };
  // For 29.6 NM at 120 KTAS the midpoint is 7.4 minutes after ETD.
  await setDeparture('23:52');
  await expect(values.nth(1)).toHaveText('160 kt');
  await expect(estimate).toHaveAttribute('title', /Midpoint .*23:59Z/);
  await setDeparture('23:55');
  await expect(estimate).toContainText('Still air · No coverage');
  await expect(values).toHaveText(['—', '120 kt', '0:15', '2.0']);
  await setDeparture('22:00');
  await expect(values.nth(1)).toHaveText('150 kt');
  await page.getByRole('button', { name: 'Hide NavLog', exact: true }).click();
  await card.getByRole('button', { name: 'Reverse ruler direction' }).click();
  await expect(values).toHaveText([/\d{3}°M/, '89 kt', '0:20', '2.7']);
  const reversed = await card.locator('.ruler-values').innerText();
  const changePlugin = async (id: string, enabled: boolean) => {
    await openPluginSettings(page);
    await page.locator(`.plugin-row[data-plugin="${id}"]`).getByRole('switch', { checked: !enabled }).click();
    await page.getByLabel('Close settings').click();
    await expect(card.locator('.ruler-values')).toHaveText(reversed, { useInnerText: true });
  };
  await changePlugin('weather-awc', false);
  await expect(wind).toHaveCount(0);
  await expect(values).toHaveText(['—', '120 kt', '0:15', '2.0']);
  await changePlugin('routes', false);
  await expect(estimate).toHaveCount(0);
  await expect(card).not.toContainText('NavLog');
  await changePlugin('weather-awc', true);
  await expect(estimate).toHaveCount(0);
  await changePlugin('routes', true);
  await expect(estimate).toContainText('Cruise 6,500 ft');
  await expect(values.nth(1)).toHaveText('89 kt');
  const adjusted = await values.allTextContents();
  for (const size of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await page.setViewportSize(size);
    await expect(card.getByRole('button', { name: 'Close ruler' })).toBeInViewport({ ratio: 1 });
    expect(await card.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
    await page.screenshot({ path: info.outputPath(`ruler-cruise-${size.width}.png`), animations: 'disabled' });
    await wind.tap();
    await expect(wind).not.toBeChecked();
    await expect(estimate).toContainText('Still air');
    await expect(estimate.locator('dt').nth(1)).toHaveText('GS');
    await expect(values).toHaveText(['—', '120 kt', '0:15', '2.0']);
    await expect(card.locator('.ruler-values')).toHaveText(reversed, { useInnerText: true });
    await page.screenshot({ path: info.outputPath(`ruler-still-${size.width}.png`), animations: 'disabled' });
    await wind.press('Space');
    await expect(wind).toBeChecked();
    await expect(values).toHaveText(adjusted);
  }
  await card.getByRole('button', { name: 'New measurement' }).click();
  await expect(estimate).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a delayed or failed wind refresh cannot replace a blocked ruler track with still-air numbers', async ({ page, request }) => {
  await request.post('/__test/reset');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')] } });
  await page.clock.install({ time: WEATHER_NOW });
  await page.addInitScript(aircraft => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({
    version: 2, entries: [], profile: { cruiseAltitudeFt: 6500, crossings: [], legs: [], aircraft },
  })), { ...cruiser, cruiseTasKt: 20 });
  await page.goto('/');
  await toggle(page).click();
  await page.mouse.click(750, 460); await page.mouse.click(400, 460);
  const estimate = page.getByRole('group', { name: 'Cruise estimate' });
  await expect(estimate).toContainText('Wind prevents holding track');
  await expect(estimate).not.toContainText('Outdated forecast');
  const provenance = await estimate.getAttribute('title');
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds', 2)] } });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const frame = '**/runs/winds-synthetic-2/f1-850.zwg.gz';
  await page.route(frame, async route => { await held; await route.fulfill({ status: 503 }); });
  try {
    const pending = page.waitForRequest(frame);
    await page.clock.fastForward(600_001);
    await pending;
    await expect(estimate).toContainText('Wind prevents holding track');
    await expect(estimate).toContainText('Outdated forecast');
    await expect(estimate).toContainText('Refreshing');
    await expect(estimate).toHaveAttribute('title', provenance!);
  } finally { release(); }
  await expect(estimate).toContainText('Refresh failed');
  await expect(estimate).toContainText('Outdated forecast');
  await expect(estimate).toContainText('Wind prevents holding track');
  await expect(estimate.locator('dd')).toHaveCount(0);
  await expect(estimate).toHaveAttribute('title', provenance!);
  await page.unroute(frame);
  await page.clock.fastForward(300_001);
  await expect(estimate).not.toHaveAttribute('title', provenance!);
  await expect(estimate).toContainText('Wind prevents holding track');
  await expect(estimate).not.toContainText('Refresh failed');
  await expect(estimate).not.toContainText('Outdated forecast');
});

test('turning wind off or restarting cancels pending ruler samples, and only opting back in resumes them', async ({ page, context, request }) => {
  await request.post('/__test/reset');
  const held = 'runs/winds-synthetic-1/f2-850.zwg.gz';
  await request.post('/__test/awc-grids', { data: { products: [gridFixture('winds')], holdFrame: held } });
  await page.clock.install({ time: WEATHER_NOW + 2 * 3600_000 });
  await context.route('**/nav/magnetic-model.json*', route => route.abort());
  await page.addInitScript(aircraft => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({
    version: 2, entries: [], profile: { cruiseAltitudeFt: 4500, crossings: [], legs: [], aircraft },
  })), cruiser);
  const estimate = page.getByRole('group', { name: 'Cruise estimate' });
  const wind = estimate.getByRole('switch', { name: 'Winds' });
  let samples = 0;
  page.on('request', req => { if (req.url().endsWith(held)) samples++; });
  try {
    await page.goto('/');
    await toggle(page).click();
    const pending = page.waitForRequest(req => req.url().endsWith(held));
    await page.mouse.click(400, 460); await page.mouse.click(750, 460);
    const sample = await pending;
    await expect(estimate).toContainText('Still air · Loading');
    const cancelled = page.waitForEvent('requestfailed', req => req === sample);
    await wind.click();
    await cancelled;
    await expect(estimate).not.toContainText('Loading');
    await page.getByRole('button', { name: 'New measurement' }).click();
    await page.mouse.click(400, 460); await page.mouse.click(750, 460);
    await expect(wind).not.toBeChecked();
    await page.getByRole('button', { name: 'Close ruler' }).click();
    await toggle(page).click();
    await page.mouse.click(400, 460); await page.mouse.click(750, 460);
    await expect(wind).not.toBeChecked();
    await page.clock.fastForward(1000);
    await expect(estimate.locator('dd').nth(1)).toHaveText('120 kt');
    expect(samples).toBe(1);
    const resumed = page.waitForRequest(req => req.url().endsWith(held));
    await wind.click();
    const next = await resumed;
    const restarted = page.waitForEvent('requestfailed', req => req === next);
    await page.getByRole('button', { name: 'New measurement' }).click();
    await restarted;
    await expect(estimate).toHaveCount(0);
  } finally { await request.post('/__test/awc-grids', { data: { releaseFrame: true } }); }
  await page.mouse.click(750, 460); await page.mouse.click(400, 460);
  await expect(estimate).toContainText('Outdated forecast');
  await expect(estimate.locator('dd')).toHaveText([/\d{3}°T/, '84 kt', /0:\d\d/, '—']);
  await expect(page.locator('.ruler-bearing')).toHaveText('—');
  await expect(page.locator('.ruler-true-bearing')).toHaveText('270°T');
});

async function workspaceRulerWithRoute(page: Page) {
  await page.addInitScript(() => localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2,
    entries: ['350000N1200000W', '350000N1190000W', '360000N1190000W']
      .map((text, index) => ({ id: `ruler-entry-${index}`, text })),
  })));
  await page.goto('/');
  await expect(page.locator('.startup-screen')).toHaveCount(0);
  await expect(page.locator('.route-token')).toHaveCount(3);
  await expect(page.locator('.route-token.is-pending')).toHaveCount(0);
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
}

for (const control of ['route menu', 'NavLog', 'waypoint menu'] as const) {
  test(`Escape dismisses the ${control} while preserving the active ruler`, async ({ page }) => {
    await workspaceRulerWithRoute(page);
    if (control === 'waypoint menu') await page.locator('.route-token').first().click();
    else {
      await page.getByRole('button', { name: 'Route actions', exact: true }).click();
      if (control === 'NavLog') await page.getByRole('menuitem', { name: 'Show NavLog', exact: true }).click();
    }
    const panel = control === 'route menu' ? page.getByRole('menu', { name: 'Route actions', exact: true })
      : control === 'NavLog' ? page.getByRole('region', { name: 'NavLog', exact: true }) : page.locator('.route-token-menu');
    await expect(panel).toBeVisible();
    const focus = control === 'route menu' ? page.getByRole('menuitem', { name: 'Show NavLog', exact: true })
      : control === 'NavLog' ? page.getByLabel('NavLog rows', { exact: true })
        : panel.getByRole('menuitem').first();
    await expect(focus).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  });
}

test('Escape cancels a route reorder before the ruler fallback and release cannot commit it', async ({ page }) => {
  await workspaceRulerWithRoute(page);
  await page.clock.install();
  const source = page.locator('.route-token').first(), before = await entryIds(page);
  const start = await center(source), end = await center(page.locator('.route-token').nth(2));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.clock.runFor(500);
  await expect(source).toHaveClass(/is-dragging/);
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.keyboard.press('Escape');
  await expect(source).not.toHaveClass(/is-dragging/);
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up();
  expect(await entryIds(page)).toEqual(before);
  await expect(page.locator('.route-token-menu')).toHaveCount(0);
  await toggle(page).focus();
  await page.keyboard.press('Escape');
  await expect(toggle(page)).toHaveAttribute('aria-pressed', 'false');
});

for (const size of [{ width: 320, height: 568 }, { width: 744, height: 1133 }, { width: 1133, height: 744 }]) {
  test(`workspace ruler sits below Layers and fits at ${size.width}×${size.height}`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(toggle(page)).toBeEnabled();
    const layers = (await page.getByRole('button', { name: 'Open map layers', exact: true }).boundingBox())!;
    const ruler = (await toggle(page).boundingBox())!;
    expect(ruler.x).toBe(layers.x);
    expect(ruler.y).toBe(layers.y + layers.height + 9);
    await toggle(page).tap();
    const map = (await page.getByLabel('Aviation chart map').boundingBox())!;
    await page.touchscreen.tap(map.x + map.width * .5, map.y + map.height * .55);
    await expect(grip(page, 'end')).toBeVisible();
    await expect(page.locator('.ruler-bearing')).toHaveText(/\d{3}°M/);
    await expect(page.locator('.ruler-true-bearing')).toHaveText(/\d{3}°T/);
    const magneticBearing = (await page.locator('.ruler-bearing').boundingBox())!;
    const trueBearing = (await page.locator('.ruler-true-bearing').boundingBox())!;
    expect(trueBearing.y).toBeGreaterThanOrEqual(magneticBearing.y + magneticBearing.height);
    expect(trueBearing.x + trueBearing.width).toBeCloseTo(magneticBearing.x + magneticBearing.width, 0);
    const card = (await page.getByRole('region', { name: 'Ruler measurement' }).boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(map.x);
    expect(card.x + card.width).toBeLessThanOrEqual(map.x + map.width);
    for (const control of await page.locator('.ruler-actions button').all()) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeCloseTo(32);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('ruler-workspace.png') });
  });
}


test('grip events coalesce within a frame and cancellation discards the pending endpoint', async ({ page }) => {
  await fixture(page);
  await page.touchscreen.tap(500, 500);
  const point = await center(grip(page, 'end'));
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  const result = await page.evaluate(async origin => {
    const layer = window.rulerAudit.layer, before = layer.getSnapshot();
    let publications = 0;
    const release = layer.subscribe(() => publications++);
    const move = (offset: number) => window.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1,
      clientX: origin.x + offset, clientY: origin.y + offset, cancelable: true,
    }));
    for (let i = 1; i <= 20; i++) move(i);
    const queued = publications;
    await new Promise(requestAnimationFrame);
    const drawn = publications, changed = layer.getSnapshot().end !== before.end;
    move(80);
    window.dispatchEvent(new Event('blur'));
    await new Promise(requestAnimationFrame);
    const restored = layer.getSnapshot().end === before.end;
    release();
    return { queued, drawn, changed, restored };
  }, point);
  await page.mouse.up();
  expect(result).toEqual({ queued: 0, drawn: 1, changed: true, restored: true });
});
