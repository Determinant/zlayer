import assert from 'node:assert/strict';
import test from 'node:test';
import { createGpsService } from '../src/core/gps/service';
import { readSimulatorAttitude, readXPlaneFix } from '../src/core/gps/xplane';
import { createAhrsLayer } from '../src/layers/ahrs/layer';
import { createOwnshipLayer } from '../src/layers/ownship/layer';
import { ownshipGeometry } from '../src/layers/ownship/geometry';

const packet = (text: string) => new TextEncoder().encode(text).buffer;
const report = 'XGPS2,-122.12,37.45,1066.8,270,64.3\0';
const xatt = 'XATT2,123.4,-4.2,30.1\0';

test('native XATT carries true heading, pitch and roll in that order', () => {
  assert.deepEqual(readSimulatorAttitude(packet(xatt), 4), { time: 4, tilt: { roll: 30.1, pitch: -4.2 },
    heading: { degrees: 123.4, magnetic: false }, iasKnots: null, tasKnots: null });
  for (const text of [report, 'XATT2,12,3', 'XATT2,12,,3', 'XATT,90,1,NaN', 'XATT,361,0,0',
    'XATT,45,181,1', 'XATT,45,1,-181', 'XATT,20,0,0,0', xatt + xatt]) {
    assert.equal(readSimulatorAttitude(packet(text), 0), null);
  }
});

test('XGPS reads longitude first, keeps true track and MSL units, and rejects other datagrams', () => {
  const clock = { timestamp: 1000, time: 1 };
  const parse = (text: string) => readXPlaneFix(packet(text), clock);
  assert.deepEqual(parse(report), { ...clock, coordinates: [-122.12, 37.45], speed: 64.3, track: 270,
    accuracy: 0, simulatedMslMeters: 1066.8, altitude: null, altitudeAccuracy: null, estimated: false });
  assert.equal(parse('XGPS1, 5, -30, 0, 360, 12\r\n')?.track, 0);
  assert.equal(parse('XGPSMy Sim,1,2,-10,90,0')?.track, null);
  for (const text of ['XATT1,1,2,3,4,5', 'XTRA2,1,2,3,4,5', 'XGPS1,1,2,3,4', 'XGPS1,1,2,3,4,5,6',
    'XGPS1,181,2,3,4,5', 'XGPS1,1,-91,3,4,5', 'XGPS1,1,2,,4,5', 'XGPS1,1,2,NaN,4,5',
    'XGPS1,1,2,3,361,5', 'XGPS1,1,2,3,4,-1', 'XGPS1,1,2,3,4,2000', report + report]) {
    assert.equal(parse(text), null, text);
  }
});

function setup(t: test.TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 10_000 });
  const visibility = Object.assign(new EventTarget(), { hidden: false });
  const now = () => Date.now() / 1000;
  const sockets: WebSocket[] = [];
  const closes: number[] = [];
  let watchCount = 0, device!: PositionCallback;
  const gps = createGpsService({ secure: () => true, visibility, now,
    geolocation: () => ({
      watchPosition(success) { device = success; return ++watchCount; },
      clearWatch() { watchCount--; },
    }),
    connect(url) {
      assert.equal(url, 'ws://127.0.0.1:49002');
      const id = sockets.length;
      const socket = { close() { closes.push(id); } } as WebSocket;
      sockets.push(socket);
      return socket;
    },
  });
  const send = (text = report, socket = sockets.at(-1)!) => socket.onmessage!(new MessageEvent('message', { data: packet(text) }));
  return { gps, sockets, send, visibility, closes, now, watches: () => watchCount,
    deviceFix: () => device({ timestamp: Date.now(), coords: { latitude: 37, longitude: -122, accuracy: 5 } } as GeolocationPosition) };
}

test('one simulator connection follows demand, expires without XGPS and never falls back to device location', t => {
  const s = setup(t);
  s.gps.setSource('xplane');
  assert.equal(s.sockets.length, 0);
  const first = s.gps.acquire(), last = s.gps.acquire();
  t.after(last);
  first();
  assert.equal(s.sockets.length, 1);
  const socket = s.sockets[0]!;
  assert.equal(socket.binaryType, 'arraybuffer');
  socket.onopen!(new Event('open'));
  assert.equal(s.gps.getSnapshot().state, 'waiting');
  s.send();
  const fix = s.gps.getSnapshot().fix;
  assert.ok(fix);
  t.mock.timers.tick(9000);
  s.send('XATT2,90,0,0'); s.send('XGPS1,0,91,5,90,60');
  t.mock.timers.tick(1000);
  assert.equal(s.gps.getSnapshot().state, 'stale');
  assert.equal(s.gps.getSnapshot().fix, fix);
  s.send();
  assert.equal(s.gps.getSnapshot().state, 'tracking');
  socket.onerror!(new Event('error'));
  assert.equal(s.gps.getSnapshot().state, 'stale');
  t.mock.timers.tick(5000);
  assert.equal(s.sockets.length, 2);
  s.send(report, socket);
  assert.equal(s.gps.getSnapshot().state, 'stale');
  s.send();
  assert.equal(s.gps.getSnapshot().state, 'tracking');
  s.visibility.hidden = true; s.visibility.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60_000);
  assert.equal(s.sockets.length, 2);
  assert.equal(s.gps.getSnapshot().fix, null);
  s.visibility.hidden = false; s.visibility.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(15_000);
  assert.equal(s.gps.getSnapshot().state, 'unavailable');
  last(); t.mock.timers.tick(60_000);
  assert.deepEqual(s.closes, [0, 1, 2]);
  assert.equal(s.sockets.length, 3);
  assert.equal(s.watches(), 0);
});

test('simulator instruments lease one socket without Ownship, calibration, device sensors or GPS aiding', async t => {
  const s = setup(t);
  s.gps.setSource('xplane');
  let motion = 0;
  const ahrs = createAhrsLayer(s.gps, { now: s.now, timeOrigin: 0,
    motion: () => { motion++; throw new Error('unexpected device motion request'); } });
  t.after(ahrs.dispose);
  const read = ahrs.readDisplaySnapshot;
  assert.equal(s.sockets.length, 0);
  ahrs.setVisible(true);
  await ahrs.calibrate();
  await ahrs.startRecording();
  const release = ahrs.acquireHeading(() => assert.fail('no device heading'));
  release();
  assert.equal(ahrs.recorder.accepting(), false);
  assert.equal(motion, 0);
  assert.equal(s.watches(), 0);
  assert.equal(s.sockets.length, 1);
  assert.equal(read().warning, 'No attitude');
  s.sockets[0]!.onopen!(new Event('open'));
  let changes = 0;
  t.after(s.gps.subscribe(() => { changes++; }));
  s.send(xatt);
  assert.equal(changes, 0);
  assert.equal(read().crossed, false);
  assert.equal(read().gpsLive, false);
  assert.equal(read().attitude, null, 'no synthetic estimator state');
  assert.equal(read().simulator?.tilt?.roll, 30.1);
  t.mock.timers.tick(400);
  s.send('XATT2,90,NaN,0');
  s.send('XGPS2,10,20,1066.8,42,0');
  t.mock.timers.tick(101);
  assert.equal(read().simulator, null);
  assert.equal(read().warning, 'No attitude');
  assert.equal(read().altitude, 1066.8);
  assert.equal(read().speed, 0);
  assert.equal(read().track, null);
  s.send(xatt);
  assert.equal(read().crossed, false, 'stationary attitude recovers without calibration');
  t.mock.timers.tick(3000);
  s.send(xatt);
  assert.equal(read().gpsLive, false);
  assert.equal(read().crossed, false);
  assert.equal(read().altitude, null);
  s.sockets[0]!.onclose!(new CloseEvent('close'));
  assert.equal(read().warning, 'No attitude');
  t.mock.timers.tick(5000);
  s.send(xatt, s.sockets[0]);
  assert.equal(read().simulator, null);
  s.send(xatt);
  assert.equal(read().crossed, false);
  ahrs.setVisible(false);
  assert.equal(s.gps.getSnapshot().state, 'off');
  assert.equal(s.gps.getSimulatorAttitude(), null);
  ahrs.setVisible(true);
  assert.equal(read().warning, 'No attitude');
  s.send(xatt);
  assert.equal(read().crossed, false);
  s.gps.setSource('device');
  assert.equal(read().phase, 'idle');
  assert.equal(read().warning, 'Calibration');
  assert.equal(s.watches(), 0);
  assert.equal(motion, 0);
});

test('switching clears the last position, cancels device motion and ignores late callbacks', async t => {
  const s = setup(t), ownship = createOwnshipLayer(s.gps);
  t.after(ownship.detach);
  ownship.setEnabled(true); ownship.attach();
  let stops = 0;
  const ahrs = createAhrsLayer(s.gps, { now: s.now, timeOrigin: 0,
    motion: () => ({ start: async () => {}, stop() { stops++; } }) });
  t.after(ahrs.stop);
  await ahrs.calibrate();
  s.deviceFix();
  assert.equal(ownship.getSnapshot().state, 'tracking');
  s.gps.setSource('xplane');
  assert.equal(stops, 1);
  s.deviceFix();
  assert.equal(ownship.getSnapshot().fix, null);
  assert.equal(s.watches(), 0);
  s.send();
  assert.equal(ownship.getSnapshot().state, 'tracking');
  assert.deepEqual(ownshipGeometry(ownship.getSnapshot()).features.map(f => f.properties?.kind), ['aircraft', 'projection']);
  assert.equal(ahrs.readDisplaySnapshot().gpsLive, true);
  assert.equal(ahrs.readDisplaySnapshot().warning, 'No attitude');
  s.send(xatt);
  assert.equal(ahrs.readDisplaySnapshot().simulator?.heading?.degrees, 123.4);
  s.gps.setSource('device');
  s.send();
  s.send(xatt);
  assert.equal(ahrs.readDisplaySnapshot().phase, 'idle');
  assert.equal(ahrs.readDisplaySnapshot().gpsLive, false);
  assert.equal(ahrs.readDisplaySnapshot().simulator, undefined);
  assert.equal(ownship.getSnapshot().fix, null);
  assert.equal(s.watches(), 1);
  assert.deepEqual(s.closes, [0]);
  s.deviceFix();
  assert.deepEqual(ownship.getSnapshot().fix?.coordinates, [-122, 37]);
});

test('a late motion permission cannot revive a device session after a simulator round trip', async t => {
  const s = setup(t);
  let grant!: () => void;
  const permission = new Promise<void>(resolve => { grant = resolve; });
  const ahrs = createAhrsLayer(s.gps, { now: s.now, timeOrigin: 0,
    motion: () => ({ start: () => permission, stop() {} }) });
  t.after(ahrs.dispose);
  const pending = ahrs.calibrate();
  assert.equal(ahrs.getSnapshot().phase, 'requesting');
  s.gps.setSource('xplane');
  assert.equal(ahrs.getSnapshot().phase, 'simulator');
  s.send(xatt);
  assert.equal(ahrs.readDisplaySnapshot().crossed, false);
  s.gps.setSource('device');
  grant();
  await pending;
  assert.equal(ahrs.getSnapshot().phase, 'idle');
  assert.equal(s.watches(), 0);
  assert.equal(s.gps.getSnapshot().state, 'off');
});
