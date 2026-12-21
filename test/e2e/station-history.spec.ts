import { expect, test } from '@playwright/test';
import { selectNavigationResult } from './navigation-search';
import { mockWeatherStations } from './weather-station-fixture';
import type { StationHistory } from '@zlayer/contracts';

const hour = 3600_000, at = Date.parse('2026-09-17T18:00:00Z');
function sample(station: string): StationHistory {
  const coverage = [{ start: at - 24 * hour, end: at }];
  return { station, schemaVersion: 1, asOf: at, metarCoverage: coverage, tafCoverage: coverage,
    observations: Array.from({ length: 24 }, (_, i) => {
      const observedAt = at - (23 - i) * hour - 300_000, direction = (240 + i * 10) % 360 || 360;
      const tempC = Math.round(12 + 5 * Math.sin(i / 4)), dewpointC = 3 + Math.round(2 * Math.cos(i / 4));
      const speedKt = Math.round(12 + 6 * Math.cos(i / 3)), gustKt = i < 15 ? null : speedKt + 8;
      const time = new Date(observedAt).toISOString().slice(8,16).replace(/[-T:]/g, '');
      return { observedAt, receivedAt: observedAt + 60_000, raw: `METAR ${station} ${time}Z 11013KT 10SM BKN045 10/05 A3004`,
        category: i > 18 ? 'VFR' : 'MVFR', direction, speedKt, gustKt, tempC, dewpointC, spreadC: tempC - dewpointC,
        altimeterInHg: 29.81 + i / 100, ceilingStatus: 'measured', ceilingFt: i > 18 ? 4500 : 1200 + i * 100,
        visibilitySm: i > 18 ? 10 : 5, visibilityText: i > 18 ? '10+' : '5' };
    }),
    forecasts: [false, true].map(amd => {
      const issued = at - (amd ? 2 : 6) * hour;
      return { receivedAt: issued + 120_000, report: { icaoId: station, issueTime: new Date(issued).toISOString(),
        validTimeFrom: issued / 1000, validTimeTo: (at + 6 * hour) / 1000,
        rawTAF: `TAF ${amd ? 'AMD ' : ''}${station} ${amd ? '171600Z 1716' : '171200Z 1712'}/1724 12012KT P6SM BKN040`,
        fcsts: [{ timeFrom: issued / 1000, timeTo: (at + 6 * hour) / 1000, visib: '6+', wdir: 120, wspd: 12, clouds: [{ cover: 'BKN', base: 4000 }] }] } };
    }) };
}

test.use({ hasTouch: true });

test('station history is on demand, supports inspection and follows each chosen station offline', async ({ page, context }) => {
  await mockWeatherStations(context);
  await context.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
  await page.clock.install({ time: at });
  const queries: string[] = [];
  await context.route('**/api/weather/station-history.json?*', route => {
    const station = new URL(route.request().url()).searchParams.get('id')!;
    queries.push(station); return route.fulfill({ json: sample(station) });
  });
  await page.goto('/');
  await selectNavigationResult(page, 'KSMO');
  const metar = page.getByRole('button', { name: 'METAR history for KLAX' });
  await expect(metar).toBeVisible();
  expect(queries).toEqual([]);
  await metar.click();
  const dialog = page.getByRole('dialog', { name: /KLAX · 24h history/ });
  const plot = dialog.getByRole('slider');
  await expect(plot).toHaveAttribute('aria-valuenow', '24');
  await expect(dialog).toContainText('30.04');
  await expect(dialog).toContainText('TAF AMD KLAX');
  await dialog.getByRole('button', { name: 'Previous observation' }).click();
  await expect(plot).toHaveAttribute('aria-valuenow', '23');
  await plot.press('Home');
  await expect(plot).toHaveAttribute('aria-valuenow', '1');
  await expect(dialog).toContainText('No matching TAF');
  await plot.hover({ position: { x: 290, y: 50 } });
  await expect(plot).not.toHaveAttribute('aria-valuenow', '1');
  await plot.press('End');
  await dialog.getByRole('combobox').selectOption('1');
  await expect(dialog.locator('.taf-lines')).toContainText('TAF KLAX');
  await dialog.getByRole('tab', { name: 'METAR log' }).click();
  await dialog.getByRole('button', { name: /Inspect METAR/ }).first().click();
  await expect(plot).toHaveAttribute('aria-valuenow', '24');
  await page.setViewportSize({ width: 375, height: 760 });
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await plot.tap({ position: { x: 20, y: 80 } });
  await expect(plot).not.toHaveAttribute('aria-valuenow', '24');
  await dialog.getByRole('tab', { name: 'METAR log' }).click();
  const table = dialog.getByRole('table');
  const firstTime = table.locator('tbody td').first();
  const x = (await firstTime.boundingBox())!.x;
  await table.evaluate(el => { el.parentElement!.scrollLeft = 250; });
  await expect.poll(async () => (await firstTime.boundingBox())!.x).toBeCloseTo(x, 0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('combobox', { name: 'TAF station' }).selectOption('KBUR');
  await page.getByRole('button', { name: 'TAF history for KBUR' }).click();
  const forecast = page.getByRole('dialog', { name: /KBUR · 24h history/ });
  await expect(forecast.getByRole('tab', { name: 'TAF log' })).toHaveAttribute('aria-selected', 'true');
  await expect(forecast).toContainText('TAF AMD KBUR');
  await forecast.getByRole('button', { name: 'Previous TAF version' }).click();
  await expect(forecast).toContainText('TAF KBUR');
  await forecast.getByRole('button', { name: 'Close' }).click();
  await context.setOffline(true);
  await metar.click();
  await expect(dialog).toContainText('Offline');
  await expect(dialog).toContainText('30.04');
  expect(queries).toEqual(['KLAX', 'KBUR']);
});

test('station history follows a cold import, keeps saved rows on error, and stops polling on close', async ({ page, context }) => {
  await mockWeatherStations(context);
  await context.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, 'serviceWorker'); });
  await page.clock.install({ time: at });
  let reads = 0;
  await context.route('**/api/weather/station-history.json?*', route => {
    reads++;
    if (reads === 3) return route.fulfill({ status: 404, json: { error: 'Unknown weather resource' } });
    const history = sample('KLAX');
    history.metarCoverage = [];
    if (reads === 2) history.backfill = { metar: { checkedAt: at, status: 'ready' } };
    else { history.observations = []; history.forecasts = []; history.filling = ['metar', 'taf']; }
    return route.fulfill({ json: history });
  });
  await page.goto('/');
  await selectNavigationResult(page, 'KSMO');
  await page.getByRole('button', { name: 'METAR history for KLAX' }).click();
  const dialog = page.getByRole('dialog', { name: /KLAX · 24h history/ });
  await expect(dialog).toContainText('Loading METAR from AWC');
  await expect(dialog.getByRole('slider')).toHaveAttribute('aria-valuenow', '24', { timeout: 8000 });
  await expect(dialog).toContainText('AWC history checked');
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog).toContainText('History endpoint unavailable (404)');
  await expect(dialog).toContainText('30.04');
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog).toContainText('Loading METAR from AWC');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.clock.fastForward(5000);
  expect(reads).toBe(4);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'METAR history for KLAX' }).click();
  await expect(dialog).toContainText('Offline');
  await expect(dialog).toContainText('30.04');
});
