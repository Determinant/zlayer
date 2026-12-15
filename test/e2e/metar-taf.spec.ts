import { test, expect } from '@playwright/test';
import { selectNavigationResult as selectAirport } from './navigation-search';
import { mockWeatherStations } from './weather-station-fixture';

// These client lifecycle cases own intercepted report responses. WebKit cannot
// intercept the worker's requests; service-worker bypass is covered in taf.spec.ts.
test.beforeEach(async ({ context }) => {
  await mockWeatherStations(context);
  await context.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
});

const now = Date.parse('2026-09-17T18:00:00Z');
const stations = [
  { id: 'KLAX', coordinates: [-118.40, 33.94] },
  { id: 'KBUR', coordinates: [-118.36, 34.20] },
  { id: 'KTOA', coordinates: [-118.34, 33.80] },
];
const metar = ({ id, coordinates }: typeof stations[number]) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates },
  properties: { id, obsTime: now / 1000, rawOb: `METAR ${id} 171800Z 28010KT 10SM BKN012`, wdir: 280, wspd: 10, visib: 10 },
});
const taf = ({ id, coordinates }: typeof stations[number]) => ({
  icaoId: id, lon: coordinates[0], lat: coordinates[1], issueTime: new Date(now).toISOString(),
  validTimeFrom: now / 1000, validTimeTo: now / 1000 + 86400,
  rawTAF: `TAF ${id} 171800Z 1718/1818 28010KT P6SM SCT030`, fcsts: [],
});

test('KPAO station choices are available before reports and never change with missing data, expiry or failed refreshes', async ({ page, context }) => {
  await page.clock.install({ time: now });
  const bay = [
    { id: 'KOAK', coordinates: [-122.233, 37.718] },
    { id: 'KSJC', coordinates: [-121.924, 37.359] },
    { id: 'KNUQ', coordinates: [-122.049, 37.416], taf: false },
    { id: 'KPAO', coordinates: [-122.115, 37.461], taf: false },
    { id: 'KSFO', coordinates: [-122.366, 37.620] },
    { id: 'KHAF', coordinates: [-122.500, 37.514] },
    { id: 'KLVK', coordinates: [-121.815, 37.693] },
  ];
  await mockWeatherStations(context, bay);
  await context.addInitScript(({ metars, tafs }) => {
    localStorage.setItem('zlayers.metars.v1', JSON.stringify(metars));
    localStorage.setItem('zlayers.tafs.v1', JSON.stringify(tafs));
  }, { metars: { type: 'FeatureCollection', features: [metar(bay[0]!)] }, tafs: [taf(bay[0]!)] });
  await context.route('**/nav/airports.geojson*', async route => {
    const response = await route.fetch(), body = await response.json();
    const airport = body.features.find((feature: { properties: { ident: string } }) => feature.properties.ident === 'KSMO');
    airport.id = 'airport:KPAO'; airport.geometry.coordinates = [-122.115, 37.461];
    Object.assign(airport.properties, { ident: 'KPAO', icaoId: 'KPAO', faaId: 'PAO', name: 'PALO ALTO' });
    await route.fulfill({ response, json: body });
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let delay = true, failed = false;
  const batches: Record<'METAR' | 'TAF', string[][]> = { METAR: [], TAF: [] };
  for (const name of ['METAR', 'TAF'] as const) {
    await context.route(`**/api/weather/${name === 'METAR' ? 'metars.geojson' : 'tafs.json'}?*`, async route => {
      const params = new URL(route.request().url()).searchParams;
      expect(params.has('bbox')).toBe(false);
      const ids = (params.get('ids') ?? '').split(',');
      if (failed) { await route.fulfill({ status: 400 }); return; }
      if (!ids.includes(name === 'METAR' ? 'KPAO' : 'KSJC')) { await route.fulfill({ json: name === 'METAR' ? { type: 'FeatureCollection', features: [] } : [] }); return; }
      batches[name].push(ids);
      if (delay) await gate;
      // Missing nearest reports and unsolicited reports cannot change the reference list.
      const reports = [...bay].reverse().filter(s => s.id !== 'KPAO' && s.id !== 'KSJC');
      await route.fulfill({ json: name === 'METAR' ? { type: 'FeatureCollection', features: reports.map(metar) } : reports.map(taf) });
    });
  }
  const expected = { METAR: [/^KPAO/, /^KNUQ/, /^KSJC/, /^KSFO/, /^KOAK/], TAF: [/^KSJC/, /^KSFO/, /^KOAK/, /^KHAF/, /^KLVK/] };
  const first = { METAR: 'KPAO', TAF: 'KSJC' };
  try {
    await page.goto('/'); await selectAirport(page, 'KPAO');
    for (const name of ['METAR', 'TAF'] as const) {
      const section = page.getByRole('region', { name, exact: true });
      const selector = section.getByRole('combobox', { name: `${name} station` });
      await expect(selector.locator('option')).toHaveText(expected[name]);
      await expect(selector).toHaveValue(first[name]);
      await expect(section).toHaveAttribute('aria-busy', 'true');
      await expect.poll(() => batches[name].length).toBe(1);
      expect(batches[name][0]).toHaveLength(5);
      expect(batches[name][0]).toContain(first[name]);
      if (name === 'TAF') expect(batches[name][0]).not.toContain('KNUQ');
    }
  } finally { delay = false; release(); }
  for (const name of ['METAR', 'TAF'] as const) {
    const section = page.getByRole('region', { name, exact: true });
    await expect(section).toHaveAttribute('aria-busy', 'false');
    await expect(section).toContainText(`No ${name} available for ${first[name]}`);
    await expect(section.getByRole('combobox')).toHaveValue(first[name]);
    await section.getByRole('combobox').selectOption('KSFO');
    await expect(section).toContainText(`${name} KSFO`);
    expect(batches[name]).toHaveLength(1);
  }
  failed = true;
  await page.clock.runFor(5 * 60_000 + 1000);
  for (const name of ['METAR', 'TAF'] as const) {
    const section = page.getByRole('region', { name, exact: true });
    await expect(section).toContainText('Refresh unavailable');
    await expect(section.getByRole('combobox')).toHaveValue('KSFO');
    await expect(section.locator('option')).toHaveText(expected[name]);
  }
  await context.setOffline(true);
  await page.clock.fastForward(25 * 3600_000);
  for (const name of ['METAR', 'TAF'] as const) {
    const selector = page.getByRole('combobox', { name: `${name} station` });
    await expect(selector).toHaveValue('KSFO');
    await expect(selector.locator('option')).toHaveText(expected[name]);
  }
});

test('combined airport reports keep independent selections and refresh schedules, and reset together on airport changes', async ({ page, context }) => {
  await page.clock.install({ time: now });
  const searches = { metar: 0, taf: 0 };
  const own = { id: 'KSBA', coordinates: [-119.84, 34.43] };
  await context.route('**/api/weather/metars.geojson?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const nearby = (params.get('ids') ?? '').includes('KLAX');
    if (nearby) searches.metar++;
    const reports = nearby ? stations : (params.get('ids') ?? '').split(',').includes('KSBA') ? [own] : [];
    return route.fulfill({ json: { type: 'FeatureCollection', features: reports.map(metar) } });
  });
  await context.route('**/api/weather/tafs.json?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const nearby = (params.get('ids') ?? '').includes('KLAX');
    if (nearby) searches.taf++;
    return route.fulfill({ json: (nearby ? stations : params.get('ids') === 'KSBA' ? [own] : []).map(taf) });
  });
  await page.goto('/');
  await selectAirport(page, 'KSMO');
  const observation = page.getByRole('region', { name: 'METAR', exact: true });
  const forecast = page.getByRole('region', { name: 'TAF', exact: true });
  const metarStation = observation.getByRole('combobox', { name: 'METAR station' });
  const tafStation = forecast.getByRole('combobox', { name: 'TAF station' });
  await expect(metarStation).toHaveValue('KLAX');
  await expect(tafStation).toHaveValue('KLAX');
  expect(searches).toEqual({ metar: 1, taf: 1 });

  // A manual choice shortly before a refresh must not postpone its timer.
  await page.clock.runFor(45_000);
  await metarStation.selectOption('KBUR');
  await expect(observation).toContainText('METAR KBUR');
  await expect(tafStation).toHaveValue('KLAX');
  expect(searches).toEqual({ metar: 1, taf: 1 });
  await page.clock.runFor(16_000);
  await expect.poll(() => searches.metar).toBe(2);
  expect(searches.taf).toBe(1);
  await expect(metarStation).toHaveValue('KBUR');

  await page.clock.runFor(3 * 60_000);
  await tafStation.selectOption('KTOA');
  await expect(forecast).toContainText('TAF KTOA');
  await expect(metarStation).toHaveValue('KBUR');
  expect(searches.taf).toBe(1);
  await page.clock.runFor(61_000);
  await expect.poll(() => searches.taf).toBe(2);
  expect(searches.metar).toBeGreaterThan(2);
  await expect(metarStation).toHaveValue('KBUR');
  await expect(tafStation).toHaveValue('KTOA');

  await expect(observation).toHaveAttribute('aria-busy', 'false');
  await expect(forecast).toHaveAttribute('aria-busy', 'false');
  await context.setOffline(true);
  await expect(observation).toContainText('Offline');
  await expect(forecast).toContainText('Offline');
  const beforeOffline = { ...searches };
  await page.clock.runFor(6 * 60_000);
  expect(searches).toEqual(beforeOffline);
  await expect(metarStation).toHaveValue('KBUR');
  await expect(tafStation).toHaveValue('KTOA');

  await context.setOffline(false);
  await selectAirport(page, 'KSBA');
  await expect(observation).toContainText('METAR KSBA');
  await expect(forecast).toContainText('TAF KSBA');
  await expect(metarStation).toHaveCount(0);
  await expect(tafStation).toHaveCount(0);
  await selectAirport(page, 'KSMO');
  await expect(metarStation).toHaveValue('KLAX');
  await expect(tafStation).toHaveValue('KLAX');
});

test('cached reports open idle offline, resume on reconnect, and stop refreshing when the card closes', async ({ page, context }) => {
  await page.clock.install({ time: now });
  const requests = { metar: 0, taf: 0 };
  let offline = false;
  await context.route('**/api/weather/metars.geojson?*', route => {
    requests.metar++;
    if (offline) return route.abort('internetdisconnected');
    const nearby = (new URL(route.request().url()).searchParams.get('ids') ?? '').includes('KLAX');
    return route.fulfill({ json: { type: 'FeatureCollection', features: nearby ? stations.map(metar) : [] } });
  });
  await context.route('**/api/weather/tafs.json?*', route => {
    requests.taf++;
    if (offline) return route.abort('internetdisconnected');
    const nearby = (new URL(route.request().url()).searchParams.get('ids') ?? '').includes('KLAX');
    return route.fulfill({ json: nearby ? stations.map(taf) : [] });
  });
  await page.goto('/');
  await selectAirport(page, 'KSMO');
  const observation = page.getByRole('region', { name: 'METAR', exact: true });
  const forecast = page.getByRole('region', { name: 'TAF', exact: true });
  await expect(observation.getByRole('combobox')).toHaveValue('KLAX');
  await expect(forecast.getByRole('combobox')).toHaveValue('KLAX');
  await expect(observation).toHaveAttribute('aria-busy', 'false');
  await expect(forecast).toHaveAttribute('aria-busy', 'false');
  await page.getByRole('button', { name: 'Close detail', exact: true }).click();
  offline = true;
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await selectAirport(page, 'KSMO');
  await expect(observation).toContainText('Cached report');
  await expect(forecast).toContainText('Cached forecast');
  for (const section of [observation, forecast]) {
    await expect(section).toContainText('Offline');
    await expect(section).toHaveAttribute('aria-busy', 'false');
    await expect(section).not.toContainText('Refreshing');
  }
  const beforeIdle = { ...requests };
  await page.clock.runFor(6 * 60_000);
  expect(requests).toEqual(beforeIdle);
  offline = false;
  await context.setOffline(false);
  await expect(observation).toContainText('Updated');
  await expect(forecast).toContainText('Updated');
  await expect(observation).toHaveAttribute('aria-busy', 'false');
  await expect(forecast).toHaveAttribute('aria-busy', 'false');

  // Nearby searches belong to the open card, independently of map METAR demand.
  let nearbyRequests = 0;
  page.on('request', request => {
    if (request.url().includes('/weather/') && (new URL(request.url()).searchParams.get('ids') ?? '').includes('KLAX')) nearbyRequests++;
  });
  await page.getByRole('button', { name: 'Close detail', exact: true }).click();
  await expect(observation).toHaveCount(0);
  await expect(forecast).toHaveCount(0);
  await page.clock.runFor(6 * 60_000);
  expect(nearbyRequests).toBe(0);
  await selectAirport(page, 'KSMO');
  await expect(observation).toContainText('METAR KLAX');
  await expect(forecast).toContainText('TAF KLAX');
  await expect.poll(() => nearbyRequests).toBe(2);
  await expect(observation).toHaveAttribute('aria-busy', 'false');
  await expect(forecast).toHaveAttribute('aria-busy', 'false');
  // Stowing retains the mounted card and station choices, but releases demand.
  await page.getByRole('button', { name: 'Hide KSMO details', exact: true }).click();
  await expect(observation).toHaveCount(0);
  await page.clock.runFor(6 * 60_000);
  expect(nearbyRequests).toBe(2);
  await page.getByRole('button', { name: 'Show KSMO details', exact: true }).click();
  await expect(observation.getByRole('combobox')).toHaveValue('KLAX');
  await expect(forecast.getByRole('combobox')).toHaveValue('KLAX');
  await expect.poll(() => nearbyRequests).toBe(4);
});

test('hidden cards stay idle, cancel delayed nearby reports, and resume cleanly when visible', async ({ page, context }) => {
  await page.clock.install({ time: now });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const searches = { metar: 0, taf: 0 };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const obsolete = { id: 'KOLD', coordinates: [-118.45, 34.02] };
  await context.route('**/api/weather/metars.geojson?*', async route => {
    const nearby = (new URL(route.request().url()).searchParams.get('ids') ?? '').includes('KLAX');
    const delayed = nearby && ++searches.metar === 1;
    if (delayed) await pending;
    await route.fulfill({ json: { type: 'FeatureCollection', features: !nearby ? [] : (delayed ? [obsolete] : stations).map(metar) } });
  });
  await context.route('**/api/weather/tafs.json?*', async route => {
    const nearby = (new URL(route.request().url()).searchParams.get('ids') ?? '').includes('KLAX');
    const delayed = nearby && ++searches.taf === 1;
    if (delayed) await pending;
    await route.fulfill({ json: !nearby ? [] : (delayed ? [obsolete] : stations).map(taf) });
  });
  const visibility = (state: 'hidden' | 'visible') => page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  try {
    await page.goto('/');
    await visibility('hidden');
    await selectAirport(page, 'KSMO');
    const observation = page.getByRole('region', { name: 'METAR', exact: true });
    const forecast = page.getByRole('region', { name: 'TAF', exact: true });
    await page.clock.runFor(6 * 60_000);
    expect(searches).toEqual({ metar: 0, taf: 0 });
    await expect(observation).toHaveAttribute('aria-busy', 'false');
    await expect(forecast).toHaveAttribute('aria-busy', 'false');

    await visibility('visible');
    await expect.poll(() => searches).toEqual({ metar: 1, taf: 1 });
    await expect(observation).toHaveAttribute('aria-busy', 'true');
    await expect(forecast).toHaveAttribute('aria-busy', 'true');
    await visibility('hidden');
    await expect(observation).toHaveAttribute('aria-busy', 'false');
    await expect(forecast).toHaveAttribute('aria-busy', 'false');
    release();
    await page.clock.runFor(6 * 60_000);
    expect(searches).toEqual({ metar: 1, taf: 1 });
    for (const section of [observation, forecast]) {
      await expect(section.getByRole('combobox')).toHaveValue('KLAX');
      await expect(section.locator('option')).toHaveText([/^KLAX/, /^KBUR/, /^KTOA/]);
      await expect(section).not.toContainText('KOLD');
      await expect(section).not.toContainText('Refresh unavailable');
    }

    await visibility('visible');
    await expect(observation.getByRole('combobox')).toHaveValue('KLAX');
    await expect(forecast.getByRole('combobox')).toHaveValue('KLAX');
    await expect.poll(() => searches).toEqual({ metar: 2, taf: 2 });
    await page.clock.runFor(61_000);
    await expect.poll(() => searches.metar).toBe(3);
    expect(searches.taf).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});
