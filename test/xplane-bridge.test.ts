import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startBridge } from '../tools/xplane-bridge';
import { createLoupeDecoder } from '../tools/loupe-gdl90';
import { readSimulatorAttitude, readXPlaneFix } from '../src/core/gps/xplane';

test('X-Plane bridge forwards UDP datagrams intact to each local WebSocket reader', { timeout: 5000 }, async t => {
  const { udp, ws } = startBridge({ mode: 'xgps' }, 0, 0);
  const sender = createSocket('udp4');
  t.after(() => {
    for (const client of ws.clients) client.terminate();
    ws.close();
    udp.close();
    sender.close();
  });
  await Promise.all([once(udp, 'listening'), once(ws, 'listening')]);
  const address = ws.address();
  assert.ok(address && typeof address === 'object');
  assert.equal(address.address, '127.0.0.1');
  assert.equal(udp.address().address, '127.0.0.1');
  const url = `ws://127.0.0.1:${address.port}`;
  const blocked = new WebSocket(url, { origin: 'https://unrelated.example' });
  await assert.rejects(once(blocked, 'open'), /401/);

  const readers = [new WebSocket(url, { origin: 'http://localhost:4173' }),
    new WebSocket(url, { origin: 'https://zlayer.fly' }), new WebSocket(url)];
  await Promise.all(readers.map(client => once(client, 'open')));
  for (const packet of [Buffer.from('XGPS2,-122.1,37.4,350,90,45\0'), Buffer.from([0, 0xff, 0x7e])]) {
    const messages = Promise.all(readers.map(client => once(client, 'message')));
    sender.send(packet, udp.address().port, '127.0.0.1');
    for (const [data, binary] of await messages) {
      assert.equal(binary, true);
      assert.deepEqual(data, packet);
    }
  }
});

// Loupe's four 1 Hz messages with synthetic coordinates, including an escaped altitude byte.
const heartbeat = Buffer.from('7e008100000000008cab7e', 'hex');
const ownship = Buffer.from('7e0a00000000200000a000000c39bb07e00e40014e313233414220200082287e', 'hex');
const height = Buffer.from('7e0b007d5d0003c85f7e', 'hex');
const id = Buffer.from('7e65000100000000123456784c6f75706520466c4c6f75706520466c696768746465636b0000000144757e', 'hex');
// Loupe update_ahrs with 12.5° roll, -3.4° pitch, 271.2° magnetic, 102 KIAS
// and 64.82 m/s TAS. Both roll and converted TAS require GDL90 escaping.
const attitude = Buffer.from('7e6501007d5dffde8a980066007d5ecfc87e', 'hex');

test('Loupe attitude is independent of GPS bursts and preserves field validity and heading reference', () => {
  const decode = createLoupeDecoder();
  const read = (hex: string) => readSimulatorAttitude(Uint8Array.from(decode(Buffer.from(hex, 'hex'))!).buffer, 2);
  const corrupt = Buffer.from(attitude);
  corrupt[5] = 0;
  assert.equal(decode(corrupt), undefined);
  assert.deepEqual(read('7e65017fff00008384ffffffff75ed7e'), { time: 2, tilt: null,
    heading: { degrees: 90, magnetic: true }, iasKnots: null, tasKnots: null });
  assert.deepEqual(read('7e6501fea20015ffff006e0078e93a7e'), { time: 2, tilt: { roll: -35, pitch: 2.1 },
    heading: null, iasKnots: 110, tasKnots: 120 });
  assert.deepEqual(read('7e6501ff9a00390df70063006fbb3e7e')?.heading, { degrees: 357.5, magnetic: false });
  for (const packet of [heartbeat, ownship, height]) decode(packet, 0);
  assert.equal(decode(attitude, 20)?.length, 12);
  assert.match(decode(id, 40)!.toString(), /^XGPSLoupe,/);
  assert.equal(decode(attitude, 1200)?.length, 12);
});

test('GDL90 drops invalid GPS, corrupt frames, missing or old heights and non-MSL heights', () => {
  const invalid = Buffer.from('7e00010000000000b4767e', 'hex');
  const ellipsoid = Buffer.from('7e65000100000000123456784c6f75706520466c4c6f75706520466c696768746465636b0000000045757e', 'hex');
  const corrupt = Buffer.from(ownship);
  corrupt[9] = 42;
  const decode = createLoupeDecoder();
  for (const packets of [[invalid, ownship, height, id], [heartbeat, corrupt, height, id],
    [heartbeat, ownship, height, ellipsoid], [heartbeat, ownship, id], [heartbeat, ownship, height, heartbeat, id]]) {
    for (const packet of packets) assert.equal(decode(packet, 0), undefined);
  }
  for (const packet of [heartbeat, ownship, height]) assert.equal(decode(packet, 0), undefined);
  assert.equal(decode(id, 1000), undefined);
});

test('GDL90 discovery advertises its own UDP endpoint and forwards one XGPS fix to the local map', { timeout: 5000 }, async t => {
  const plugin = createSocket('udp4');
  plugin.bind(0, '127.0.0.1');
  await once(plugin, 'listening');
  const { udp, ws } = startBridge({ mode: 'gdl90', discoveryPort: plugin.address().port }, 0, 0);
  t.after(() => {
    for (const client of ws.clients) client.terminate();
    ws.close();
    udp.close();
    plugin.close();
  });
  await Promise.all([once(udp, 'listening'), once(ws, 'listening')]);
  const address = ws.address();
  assert.ok(address && typeof address === 'object');
  const discovery = once(plugin, 'message');
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
  client.binaryType = 'arraybuffer';
  const received = once(client, 'message');
  const [request, from] = await discovery;
  assert.equal(from.address, '127.0.0.1');
  assert.deepEqual(JSON.parse(request.toString()), { App: 'ForeFlight', GDL90: { port: udp.address().port } });
  for (const packet of [heartbeat, ownship, height, id]) plugin.send(packet, udp.address().port, from.address);
  const [data, binary] = await received;
  assert.equal(binary, true);
  const fix = readXPlaneFix(data, { timestamp: 1000, time: 1 });
  assert.deepEqual(fix?.coordinates, [-135, 45]);
  assert.equal(fix?.track, 90);
  assert.equal(fix?.speed, 64.82);
  assert.equal(fix?.simulatedMslMeters, 190.5);
  const next = once(client, 'message');
  plugin.send(attitude, udp.address().port, from.address);
  const [body] = await next;
  assert.equal(readXPlaneFix(body, { timestamp: 1100, time: 1.1 }), null);
  assert.deepEqual(readSimulatorAttitude(body, 1.1), { time: 1.1, tilt: { roll: 12.5, pitch: -3.4 },
    heading: { degrees: 271.2, magnetic: true }, iasKnots: 102, tasKnots: 126 });
});
