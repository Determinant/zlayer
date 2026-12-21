import { expect, test, type WebSocketRoute } from '@playwright/test';
import { countWatches, countWatchStarts, mockGps, sendFix } from './ownship-fixture';
import published from '../fixtures/route-approach-published.json' with { type: 'json' };

test('SIM HSI follows the attached IAP final, allows manual legs and updates on removal', async ({ page, request }, info) => {
  await request.post('/__test/published-approaches');
  let interval: ReturnType<typeof setInterval> | undefined;
  try {
    await page.clock.setFixedTime(new Date('2026-09-20T23:00:00Z'));
    await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:49002\/?$/, socket => {
      // Midpoint of DEBBS → RW31 on the KSNS ILS, with an independent GPS track.
      interval = setInterval(() => {
        socket.send(Buffer.from('XGPS2,-121.5170561084,36.5494003427,500,328,44\0'));
        socket.send(Buffer.from('XATT2,328,0,0\0'));
      }, 100);
    });
    const procedure = published.airports.find(a => a.id === 'KSNS')!.procedures.find(p => p.name === 'ILS RWY 31')!;
    await page.addInitScript(procedure => {
      localStorage.setItem('zlayer-ui:position-source', JSON.stringify({ version: 1, value: 'xplane' }));
      localStorage.setItem('zlayers-map-preferences-v1', JSON.stringify({ chartBase: '', ownshipEnabled: false }));
      localStorage.setItem('zlayer-plugin:routes:draft', JSON.stringify({ version: 2, entries: [
        { id: 'from', text: '360000N1220000W' }, { id: 'turn', text: '360000N1210000W' },
        { id: 'airport', text: 'KSNS', approach: { airportId: 'KSNS', procedureId: procedure.id,
          name: procedure.name, cycle: '2609', entry: { routeId: 'KSNS:I31', transitionId: 'transition-fix:SNS2:1',
            name: 'ARTYY', effectiveDate: '2026-09-03' } } },
      ] }));
    }, procedure);
    await page.goto('/');
    await expect(page.locator('.route-attached-approach')).toHaveText('ILS 31 · ARTYY');
    await page.getByRole('button', { name: 'Show AHRS toolbox', exact: true }).click();
    const hsi = page.getByRole('region', { name: 'Horizontal situation indicator' });
    const selector = hsi.getByRole('combobox', { name: 'HSI route leg' });
    await expect(selector.locator('option:checked')).toHaveText('Auto · nearest · IAP · DEBBS → RW31');
    await expect(hsi.getByRole('img')).toHaveAttribute('aria-label', /DEBBS to RW31\. .*On course/);
    await expect(hsi.getByTestId('hsi-course')).toBeVisible();
    await expect(hsi.getByTestId('hsi-track')).toBeVisible();
    await hsi.screenshot({ path: info.outputPath('hsi-approach.png') });
    const manual = selector.locator('option').filter({ hasText: 'FREZZ → DEBBS' });
    await selector.selectOption({ label: await manual.innerText() });
    await expect(hsi.getByRole('img')).toHaveAttribute('aria-label', /FREZZ to DEBBS/);
    await page.getByRole('button', { name: 'Remove ILS RWY 31 approach from KSNS' }).click();
    await expect(selector).toHaveValue('auto');
    await expect(selector.locator('option')).toHaveCount(3);
    await expect(hsi.getByRole('img')).toHaveAttribute('aria-label', /to KSNS/);
  } finally {
    clearInterval(interval);
    await request.post('/__test/reset');
  }
});

test('SIM instruments bypass calibration, flag missing attitude and recover without changing source', async ({ page }, testInfo) => {
  const connections: WebSocketRoute[] = [];
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:49002\/?$/, socket => { connections.push(socket); });
  await mockGps(page);
  await page.addInitScript(() => {
    localStorage.setItem('zlayer-ui:position-source', JSON.stringify({ version: 1, value: 'xplane' }));
    localStorage.setItem('zlayers-map-preferences-v1', JSON.stringify({ chartBase: '', ownshipEnabled: false }));
    Object.defineProperty(DeviceMotionEvent, 'requestPermission', { configurable: true, value: async () => {
      document.body.dataset.requestedMotion = 'yes';
      return 'denied';
    } });
  });
  await page.goto('/');
  const show = page.getByRole('button', { name: 'Show AHRS toolbox', exact: true });
  await show.click();
  const panel = page.getByRole('region', { name: 'AHRS toolbox', exact: true });
  const cross = panel.getByTestId('ahrs-cross');
  await expect(cross).toHaveText('No attitude');
  await expect(panel.getByText('Calibrate attitude')).toHaveCount(0);
  await expect.poll(() => connections.length).toBe(1);
  const gps = Buffer.from('XGPS2,-122,37,1066.8,270,64.3\0');
  connections[0]!.send(gps);
  await expect(panel.getByRole('img', { name: 'GPS altitude: 3500 feet' })).toBeVisible();
  await expect(cross).toBeVisible();
  let attitude: Buffer | undefined = Buffer.from('6501007dffde8a980066007e', 'hex');
  const interval = setInterval(() => {
    connections[0]!.send(gps);
    if (attitude) connections[0]!.send(attitude);
  }, 100);
  try {
    await expect(panel.getByRole('img', { name: /Roll 12.5°, pitch -3.4°/ })).toBeVisible();
    await expect(panel.getByText('HDG 271° M', { exact: true })).toBeVisible();
    await expect(panel.getByText('TAS 126 KT')).toBeVisible();
    await expect(cross).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath('sim-instruments.png') });
    attitude = undefined;
    await expect(cross).toHaveText('No attitude');
    await expect(panel.getByTestId('ahrs-moving-horizon')).toHaveCount(0);
    await expect(panel.getByRole('img', { name: 'Ground speed: 125 knots' })).toBeVisible();
    attitude = Buffer.from('XATT2,90,5,-25\0');
    await expect(panel.getByRole('img', { name: /Roll -25.0°, pitch 5.0°/ })).toBeVisible();
    await expect(cross).toHaveCount(0);
  } finally { clearInterval(interval); }
  expect(await countWatchStarts(page)).toBe(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-requested-motion', 'yes');
  await page.getByRole('button', { name: 'Hide AHRS toolbox', exact: true }).click();
  await expect(show).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await show.click();
  await expect(cross).toHaveText('No attitude');
  await page.getByLabel('Settings and offline downloads').click();
  await page.getByText('Advanced', { exact: true }).click();
  await page.getByRole('radio', { name: 'Device GPS' }).check();
  await page.getByLabel('Close settings').click();
  await expect(panel.getByRole('button', { name: 'Calibrate', exact: true })).toBeVisible();
  await expect(cross).toHaveText('Calibration');
});

test('Advanced switches between device GPS and the local simulator and restores only the source', async ({ page }, testInfo) => {
  const connections: WebSocketRoute[] = [];
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:49002\/?$/, socket => { connections.push(socket); });
  await mockGps(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Show GPS status', exact: true }).click();
  const panel = page.getByLabel('GPS aircraft status');
  const badge = page.getByText('SIM', { exact: true });
  await expect.poll(() => countWatches(page)).toBe(1);
  await sendFix(page);
  await expect(panel).toContainText('120 kt');
  const open = async () => {
    await page.getByLabel('Settings and offline downloads').click();
    await page.getByText('Advanced', { exact: true }).click();
  };
  const device = page.getByRole('radio', { name: 'Device GPS' });
  const simulator = page.getByRole('radio', { name: 'X-Plane (localhost)' });
  await open();
  await expect(device).toBeChecked();
  expect(connections).toHaveLength(0);
  await simulator.check();
  await expect(page.getByRole('group', { name: 'Position source' })).toContainText('Bridge connected · Waiting for X-Plane');
  expect(await countWatches(page)).toBe(0);
  const packet = Buffer.from('XGPS2,-119.84,34.42,1066.8,270,64.3\0');
  connections[0]!.send(packet);
  await expect(page.getByText('Receiving X-Plane position')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('xplane-settings.png') });
  await page.getByLabel('Close settings').click();
  await expect(badge).toBeVisible();
  await expect(panel).toContainText('270°T · 125 kt · 3500 ft MSL');
  await page.getByRole('button', { name: 'Hide GPS status', exact: true }).click();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(badge).toBeInViewport();
  await page.reload();
  await expect.poll(() => connections.length).toBe(2);
  await expect(badge).toBeInViewport();
  await page.getByRole('button', { name: 'Show GPS status', exact: true }).click();
  await expect(panel).toContainText('Waiting for X-Plane');
  await expect(panel).not.toContainText('125 kt');
  connections[1]!.send(packet);
  await expect(panel).toContainText('3500 ft MSL');
  await expect(page.getByRole('button', { name: 'Center aircraft' })).toBeInViewport();
  await page.getByRole('button', { name: 'Center aircraft' }).click();
  await page.screenshot({ path: testInfo.outputPath('xplane-phone.png') });
  await connections[1]!.close();
  await expect(panel).toContainText('X-Plane position stale');
  expect(await countWatchStarts(page)).toBe(0);
  await open();
  await expect(simulator).toBeChecked();
  await device.check();
  await page.getByLabel('Close settings').click();
  await expect(badge).toHaveCount(0);
  await expect.poll(() => countWatches(page)).toBe(1);
  await sendFix(page);
  await expect(panel).toContainText('120 kt · ±5 m');
});
