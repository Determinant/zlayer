import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isGlobalPressureCatalog } from '@zlayer/contracts';
import { createInfoServer } from '../tools/info-server/server';
import { digest } from '../tools/info-server/upstream';
import { resourceFor } from '../tools/info-server/weather-resources';
import { pressureSourceUrl } from '../tools/info-server/pressure-source';
import reference from './fixtures/global-pressure/reference.json';

// A constant scalar uses GRIB simple packing with zero bits/sample. Keep the
// qualified complete globe and identity metadata, without decoding 25 large fixtures.
async function scalar(runTime: number, lead: number, pressure: number, noisy = false) {
  const raw = await readFile(new URL('./fixtures/global-pressure/gfs-20261124-12-f000.grib2', import.meta.url));
  const sections = new Map<number, Buffer>();
  for (let at = 16; at < raw.length - 4; at += raw.readUInt32BE(at)) sections.set(raw[at + 4]!, Buffer.from(raw.subarray(at, at + raw.readUInt32BE(at))));
  const ids = sections.get(1)!, date = new Date(runTime);
  ids.writeUInt16BE(date.getUTCFullYear(), 12); ids[14] = date.getUTCMonth() + 1; ids[15] = date.getUTCDate(); ids[16] = date.getUTCHours();
  sections.get(4)!.writeUInt32BE(lead, 18);
  const packing = Buffer.alloc(21); packing.writeUInt32BE(21); packing[4] = 5; packing.writeUInt32BE(1440 * 721, 5); packing.writeFloatBE(pressure, 11);
  const bitmap = Buffer.from([0, 0, 0, 6, 6, 255]), values = Buffer.alloc(5 + (noisy ? 1440 * 721 / 8 : 0));
  values.writeUInt32BE(values.length); values[4] = 7;
  if (noisy) {
    packing.writeFloatBE(99900, 11); packing.writeUInt16BE(8, 15); packing[19] = 1;
    for (let row = 0; row < 721; row++) values.fill(row % 2 ? 0xaa : 0x55, 5 + row * 180, 5 + (row + 1) * 180);
  }
  const bytes = Buffer.concat([raw.subarray(0, 16), ids, sections.get(3)!, sections.get(4)!, packing, bitmap, values, Buffer.from('7777')]);
  bytes.writeBigUInt64BE(BigInt(bytes.length), 8); return bytes;
}

test('global pressure publication is atomic, reuses immutable inputs, retains old cycles and restores without upstream requests', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zlayer-global-pressure-')); t.after(() => rm(directory, { recursive: true, force: true }));
  let now = reference.runTime + 5 * 3600_000, newest = reference.runTime, partial = false, corrected = false, noisy = false;
  let broken: false | 'framing' | 'geometry' = false;
  let reads = 0, ranges = 0;
  const fetcher: typeof fetch = async (input, init) => {
    reads++;
    const url = String(input), index = url.endsWith('.idx'), match = /gfs\.(\d{4})(\d{2})(\d{2})\/(\d{2})\/.*f(\d{3})/.exec(url)!;
    assert.ok(match, 'only GFS acquisition is expected');
    const run = Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!, +match[4]!), lead = +match[5]!;
    if (run > newest || partial && run === newest && lead === 15) return new Response(null, { status: 404 });
    const bytes = await scalar(run, lead, corrected && lead === 0 ? 100400 : 100000, noisy && lead === 0), etag = `"${digest(bytes)}"`;
    if (index) return new Response(`1:0:d=${match.slice(1, 5).join('')}:PRMSL:mean sea level:${lead ? `${lead} hour fcst` : 'anl'}:\n2:${bytes.length}:d=${match.slice(1, 5).join('')}:PRES:surface:anl:\n`);
    if (init?.method === 'HEAD') return new Response(null, { headers: { 'content-length': String(bytes.length + 1), etag } });
    const headers = new Headers(init?.headers); ranges++;
    assert.equal(headers.get('if-match'), etag); assert.equal(headers.get('range'), `bytes=0-${bytes.length - 1}`);
    if (broken === 'framing') bytes[0] = 0;
    if (broken === 'geometry') for (let at = 16; at < bytes.length - 4; at += bytes.readUInt32BE(at)) {
      if (bytes[at + 4] === 3) { bytes[at + 71] = 64; break; }
    }
    return new Response(Uint8Array.from(bytes), { status: 206,
      headers: { etag, 'content-length': String(bytes.length), 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length + 1}` } });
  };
  const options = { directory, now: () => now, spacing: 0, startUpdates: false, fetch: fetcher };
  const app = await createInfoServer(options); t.after(() => app.close());
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const url = origin + '/api/weather/progs/global-pressure.json';
  assert.equal((await fetch(url)).status, 503); assert.equal(reads, 0, 'HTTP never starts ingestion');
  const refresh = async () => { app.pressure.refresh(); await app.pressure.close(); };
  await refresh(); assert.equal(app.pressure.status.error, undefined); assert.equal(app.pressure.status.ready, true);
  const first: unknown = await (await fetch(url)).json(); assert.ok(isGlobalPressureCatalog(first)); assert.equal(first.frames.length, 25);
  const oldFile = `${origin}/api/weather/progs/global-pressure/${first.frames[0]!.path}`;
  assert.equal((await fetch(oldFile)).status, 200);
  const firstRanges = ranges; now += 6 * 60_000; await refresh();
  assert.equal(ranges, firstRanges, 'fresh object metadata reuses version-pinned raw ranges');
  corrected = true; now += 6 * 60_000; await refresh();
  const correctedCatalog = await (await fetch(url)).json();
  assert.equal(ranges, firstRanges + 1); assert.notEqual(correctedCatalog.frames[0].sha256, first.frames[0]!.sha256);
  assert.equal((await fetch(oldFile)).status, 200, 'previous readers retain their artifacts');
  newest += 6 * 3600_000; now = newest + 5 * 3600_000; partial = true; await refresh();
  assert.equal(app.pressure.status.runTime, first.runTime, 'one missing middle lead cannot publish a partial cycle');
  assert.equal(app.pressure.status.error, undefined, 'the preceding complete cycle remains checked');
  partial = false;
  for (const damage of ['framing', 'geometry'] as const) {
    if (damage === 'geometry') { newest += 6 * 3600_000; now = newest + 5 * 3600_000; }
    const retained: number | undefined = app.pressure.status.runTime;
    broken = damage; now += 6 * 60_000; await refresh();
    assert.ok(app.pressure.status.error); assert.equal(app.pressure.status.runTime, retained);
    const failedRanges = ranges;
    broken = false; now += 31_000; await refresh();
    assert.equal(app.pressure.status.error, undefined, `${damage} rejection must reacquire the same object version`);
    assert.ok(ranges > failedRanges); assert.equal(app.pressure.status.runTime, newest);
  }
  noisy = true; now += 6 * 60_000; await refresh();
  assert.match(app.pressure.status.error!, /node limit/);
  const limitedRanges = ranges;
  now += 31_000; await refresh();
  assert.match(app.pressure.status.error!, /node limit/);
  assert.equal(ranges, limitedRanges, 'processing limits must not invalidate otherwise valid raw bytes');
  noisy = false; now += 6 * 60_000; await refresh();
  assert.equal(app.pressure.status.error, undefined);
  assert.equal((await fetch(oldFile + '?range=other')).status, 400);
  const before = reads; await app.close();
  const restored = await createInfoServer(options); t.after(() => restored.close());
  assert.equal(restored.pressure.status.ready, true); assert.equal(restored.pressure.status.runTime, newest); assert.equal(reads, before);
  const beforeRanges = ranges; now += 6 * 60_000; restored.pressure.refresh(); await restored.pressure.close();
  assert.equal(restored.pressure.status.error, undefined); assert.equal(ranges, beforeRanges, 'restart retains the version-pinned GFS input cache');
  const catalog = await restored.cache.read(resourceFor('/api/weather/progs/global-pressure.json')); assert.ok(catalog);
  assert.equal(pressureSourceUrl(newest, 72).endsWith('.f072'), true);
});
