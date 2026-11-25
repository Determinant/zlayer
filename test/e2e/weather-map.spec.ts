import { expect, test } from '@playwright/test';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { FeatureCollectionResponse } from '@zlayer/contracts';
import { decode } from 'fast-png';

declare global {
  interface Window {
    weatherMapAudit: {
      map: MapLibreMap; errors: string[]; queries: () => number; stations: () => string[];
      loadAirports: () => void; setVisibility: (value: boolean) => void; setEnabled: (value: boolean) => void;
      setAirports: (value: FeatureCollectionResponse) => void;
    };
  }
}

test('weather scope follows late tiles and camera changes while unrelated renders leave it idle', async ({ page }) => {
  const requests: string[][] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // This fixture has no service worker; browser interception exercises the real map/client directly.
  await page.route('**/weather-map-test?*', route => {
    const ids = new URL(route.request().url()).searchParams.get('ids')!.split(',');
    requests.push(ids);
    return route.fulfill({ json: { type: 'FeatureCollection', features: ids.map(id => ({ type: 'Feature',
      geometry: { type: 'Point', coordinates: [id === 'KAAA' ? -122 : -112, 37] },
      properties: { id, obsTime: Date.now() / 1000, fltcat: id === 'KAAA' ? 'VFR' : 'IFR' },
    })) } });
  });
  await page.goto('/test/browser/weather-map.html');
  await page.waitForFunction(() => window.weatherMapAudit?.map.loaded());
  expect(requests).toEqual([]);
  await page.evaluate(() => window.weatherMapAudit.loadAirports());
  const stations = () => page.evaluate(() => window.weatherMapAudit.stations());
  await expect.poll(stations).toEqual(['KAAA']);
  await expect.poll(() => requests).toEqual([['KAAA']]);
  await page.waitForFunction(() => window.weatherMapAudit.map.loaded());
  const idleQueries = await page.evaluate(async () => {
    const audit = window.weatherMapAudit, start = audit.queries();
    for (let i = 0; i < 20; i++) { const rendered = audit.map.once('render'); audit.map.triggerRepaint(); await rendered; }
    return audit.queries() - start;
  });
  expect(idleQueries).toBe(0);
  await page.evaluate(() => window.weatherMapAudit.map.jumpTo({ center: [-112, 37] }));
  await expect.poll(stations).toEqual(['KBBB']);
  await expect.poll(() => requests).toEqual([['KAAA'], ['KBBB']]);
  const categories = () => page.evaluate(async () => {
    const data = await (window.weatherMapAudit.map.getSource('metar-airports') as GeoJSONSource).getData();
    return data.type === 'FeatureCollection' ? data.features.map(feature => feature.properties?.displayFlightCategory).sort() : [];
  });
  await expect.poll(categories).toEqual(['IFR', 'VFR']);
  await page.evaluate(() => window.weatherMapAudit.setEnabled(false));
  await expect.poll(categories).toEqual(['N/A', 'N/A']);
  await page.evaluate(() => window.weatherMapAudit.setVisibility(false));
  await expect.poll(stations).toEqual([]);
  await page.evaluate(() => { window.weatherMapAudit.setVisibility(true); window.weatherMapAudit.setEnabled(true); });
  await expect.poll(stations).toEqual(['KBBB']);
  await expect.poll(categories).toEqual(['IFR', 'VFR']);
  expect(await page.evaluate(() => window.weatherMapAudit.errors)).toEqual([]);
  expect(errors).toEqual([]);
});

for (const touch of [false, true]) test.describe(`airport density (${touch ? 'phone' : 'desktop'})`, () => {
  test.use(touch ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true } : {});
  test('zoom keeps major US and sparse global airports, with identical weather scope and stable camera placement', async ({ page }, testInfo) => {
    const points = [
      { id: 'KLAX', coordinates: [-118.4, 33.94], length: 12000 },
      { id: 'KSMO', coordinates: [-118.45, 34.02], length: 3500 },
      { id: 'ZUUU', coordinates: [103.95, 30.576], length: 0 },
      { id: 'ZSPD', coordinates: [121.8, 31.146], length: 0 },
    ];
    await page.route('**/weather-map-test?*', route => {
      const ids = new URL(route.request().url()).searchParams.get('ids')!.split(',');
      return route.fulfill({ json: { type: 'FeatureCollection', features: points.filter(p => ids.includes(p.id)).map(p => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: p.coordinates },
        properties: { id: p.id, obsTime: Date.now() / 1000, fltcat: 'VFR', rawOb: `${p.id} TEST METAR` },
      })) } });
    });
    await page.goto('/test/browser/weather-map.html');
    await page.waitForFunction(() => window.weatherMapAudit?.map.loaded());
    await page.evaluate(points => {
      window.weatherMapAudit.map.jumpTo({ center: [-118.4, 33.94], zoom: 10 });
      window.weatherMapAudit.setAirports({ type: 'FeatureCollection', meta: { revision: 'test', layer: 'airports', returned: 4, truncated: false },
        features: points.map(p => ({ type: 'Feature', id: p.id, geometry: { type: 'Point', coordinates: p.coordinates as [number, number] },
          properties: { kind: 'airport', icaoId: p.id, ident: p.id, facilityType: 'A', use: 'PU', towered: true,
            longestRunwayFt: p.length, ...(p.id.startsWith('Z') ? { referenceSource: 'awc-station', mapStationTaf: true } : {}) } })) });
    }, points);
    const stations = () => page.evaluate(() => window.weatherMapAudit.stations());
    await expect.poll(stations).toEqual(['KLAX', 'KSMO']);
    // Cache both observations first: hidden weather must not defeat decluttering.
    await expect.poll(() => page.evaluate(async () => {
      const data = await (window.weatherMapAudit.map.getSource('metar-airports') as GeoJSONSource).getData();
      return data.type === 'FeatureCollection' ? data.features.length : 0;
    })).toBe(2);
    const drawn = () => page.evaluate(() => [...new Set(window.weatherMapAudit.map.queryRenderedFeatures({
      layers: ['airports-major-points', 'airports-regional-points', 'airports-local-points', 'airports-weather-points'],
    }).map(f => f.properties.icaoId))].sort());
    for (const zoom of [5, 4, 3]) {
      await page.evaluate(zoom => window.weatherMapAudit.map.jumpTo({ zoom }), zoom);
      await expect.poll(drawn).toEqual(['KLAX']);
      await expect.poll(stations).toEqual(['KLAX']);
    }
    const png = decode(await page.locator('.maplibregl-canvas').screenshot());
    const offset = (Math.floor(png.height / 2) * png.width + Math.floor(png.width / 2)) * png.channels;
    expect([...png.data.slice(offset, offset + 3)]).toEqual([32, 198, 107]);
    await page.screenshot({ path: testInfo.outputPath('us-overview.png') });
    await page.evaluate(() => window.weatherMapAudit.map.jumpTo({ center: [113, 31], zoom: 3 }));
    await expect.poll(drawn).toEqual(['ZSPD', 'ZUUU']);
    await expect.poll(stations).toEqual(['ZSPD', 'ZUUU']);
    await page.screenshot({ path: testInfo.outputPath('china-overview.png') });
    await page.evaluate(() => window.weatherMapAudit.map.jumpTo({ center: [113.2, 31], bearing: 15 }));
    await expect.poll(drawn).toEqual(['ZSPD', 'ZUUU']);
    await page.evaluate(() => window.weatherMapAudit.setVisibility(false));
    await expect.poll(drawn).toEqual([]);
    await expect.poll(stations).toEqual([]);
    await page.evaluate(() => window.weatherMapAudit.setVisibility(true));
    await expect.poll(drawn).toEqual(['ZSPD', 'ZUUU']);
    expect(await page.evaluate(() => window.weatherMapAudit.errors)).toEqual([]);
  });
});
