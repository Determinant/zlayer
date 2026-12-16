import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { GridClient } from '../src/layers/weather-awc/grids/client';
import { HRRR_DOWNLOAD_ROOT, isNativeManifest } from '../src/layers/weather-awc/grids/native-source';
import { encodeNativeCatalog } from '../src/layers/weather-awc/grids/native-catalog';
import { gridKey } from '../src/layers/weather-awc/grids/identity';
import { nativeCatalogFixture } from './fixtures/native-catalog';
import { cacheFixture } from './helpers/cache';

function fixture(t: TestContext) {
  const cache = cacheFixture(t, 'zlayers-plugin-files-v1:weather-awc:grid-catalogs');
  const values = new Map<string, string>();
  let denied = false;
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      const total = [...values].filter(([name]) => name !== key).reduce((n, [key, value]) => n + 2 * (key.length + value.length), 0) + 2 * (key.length + value.length);
      if (denied || total > 5 * 1024 * 1024) throw new DOMException('Full', 'QuotaExceededError');
      values.set(key, value);
    },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : Reflect.deleteProperty(globalThis, 'window'));
  const client = new GridClient('https://app.test/api/weather/grids/', true);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Catalog restoration must stay offline'); });
  return { ...cache, values, storage, client, deny: (value: boolean) => { denied = value; } };
}

test('complete native catalogs migrate out of the settings quota and restore every source identity offline', async t => {
  const { values, storage, client } = fixture(t);
  const manifests = ['clouds', 'icing', 'winds'].map(product => nativeCatalogFixture(product as 'clouds' | 'icing' | 'winds'));
  for (const manifest of manifests) assert.ok(isNativeManifest(manifest));
  storage.setItem('zlayer-plugin:routes:draft', '{"keep":true}');
  const inline = (manifest: typeof manifests[number]) => JSON.stringify({ endpoint: client.baseUrl, hrrrSource: HRRR_DOWNLOAD_ROOT, manifest: encodeNativeCatalog(manifest) });
  for (const manifest of manifests.slice(0, 2)) storage.setItem(`zlayer-plugin:weather-awc:grid-${manifest.product}`, inline(manifest));
  assert.throws(() => storage.setItem('zlayer-plugin:weather-awc:grid-winds', inline(manifests[2]!)), { name: 'QuotaExceededError' });
  assert.deepEqual((await client.restore('icing')).manifest, manifests[1], 'legacy inline catalogs remain readable before migration');
  for (const manifest of manifests) assert.equal(await client.remember(manifest), true);
  assert.ok([...values.values()].reduce((n, value) => n + value.length * 2, 0) < 2048, 'settings hold only small catalog pointers');
  assert.equal(values.get('zlayer-plugin:routes:draft'), '{"keep":true}');
  const reopened = new GridClient(client.baseUrl, true);
  for (const manifest of manifests) {
    const restored = (await reopened.restore(manifest.product)).manifest!;
    assert.deepEqual(restored, manifest);
    assert.deepEqual(restored.frames.map(frame => gridKey(restored, frame)), manifest.frames.map(frame => gridKey(manifest, frame)));
  }
});

for (const migrate of [false, true]) test(`failed catalog pointer replacements preserve the previous saved catalog (endpoint migration: ${migrate})`, async t => {
  const { client, values, deny } = fixture(t), original = nativeCatalogFixture('clouds');
  const previousClient = migrate ? new GridClient(new URL('/weather/noaa/', client.baseUrl).href, true) : client;
  assert.equal(await previousClient.remember(original), true);
  assert.deepEqual((await client.restore('clouds')).manifest, original);
  const key = 'zlayer-plugin:weather-awc:grid-clouds', previous = values.get(key);
  deny(true);
  for (let step = 1; step <= 3; step++) {
    const next = { ...original, checkedAt: original.checkedAt + step, publishedAt: original.publishedAt + step };
    assert.equal(await client.remember(next), false);
    assert.equal(values.get(key), previous);
  }
  assert.deepEqual((await client.restore('clouds')).manifest, original, 'failed saves cannot evict the referenced predecessor');
  deny(false);
  const replacement = { ...original, checkedAt: original.checkedAt + 4, publishedAt: original.publishedAt + 4 };
  assert.equal(await client.remember(replacement), true);
  assert.deepEqual((await client.restore('clouds')).manifest, replacement);
});

test('missing or corrupted catalog bodies cannot be restored from a settings pointer', async t => {
  const { client, stored } = fixture(t), manifest = nativeCatalogFixture('clouds');
  assert.equal(await client.remember(manifest), true);
  const [key, response] = [...stored][0]!;
  stored.set(key, new Response('corrupt', { headers: response.headers }));
  assert.equal((await client.restore('clouds')).manifest, undefined);
  stored.clear();
  assert.equal((await client.restore('clouds')).manifest, undefined);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.restore('clouds', controller.signal), { name: 'AbortError' });
});

test('concurrent catalog saves cannot replace a newer check with an older one', async t => {
  const { client, values } = fixture(t), original = nativeCatalogFixture('clouds');
  const newer = { ...original, checkedAt: original.checkedAt + 1, publishedAt: original.publishedAt + 1 };
  assert.deepEqual(await Promise.all([client.remember(newer), client.remember(original)]), [true, false]);
  assert.deepEqual((await client.restore('clouds')).manifest, newer);
  values.set('zlayer-plugin:weather-awc:grid-clouds', '{invalid');
  assert.equal(await client.remember(newer), true, 'a corrupt pointer can be replaced');
  assert.deepEqual((await client.restore('clouds')).manifest, newer);
  values.set('zlayer-plugin:weather-awc:grid-clouds', JSON.stringify({ version: 1, endpoint: 'invalid', sha256: 'a'.repeat(64) }));
  assert.equal(await client.remember(newer), true, 'an invalid prior address cannot block replacement');
  assert.deepEqual((await client.restore('clouds')).manifest, newer);
});
