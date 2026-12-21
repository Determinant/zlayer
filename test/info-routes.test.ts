import assert from 'node:assert/strict';
import test from 'node:test';
import { requestJson } from '../src/core/data/request-json';
import { transferFile } from '../src/core/storage/file-transfer';

test('old weather catalog and file URLs use the new API only on the app origin', async t => {
  const origin = 'https://app.test';
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'location', previous) : Reflect.deleteProperty(globalThis, 'location'));
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    requests.push(url);
    return Response.json(true);
  });
  const catalog = '/api/weather/grids/clouds.json';
  for (const url of [origin + catalog, origin + '/info-server' + catalog, 'https://other.test' + catalog]) {
    await requestJson(url, (v): v is boolean => typeof v === 'boolean', 'catalog');
  }
  await transferFile({ url: origin + '/api/weather/grids/frame.gz?v=2', label: 'frame', byteLength: 4 },
    async ({ blob }) => assert.equal(blob.size, 4));
  assert.deepEqual(requests, [origin + '/info-server' + catalog, origin + '/info-server' + catalog,
    'https://other.test' + catalog, origin + '/info-server/api/weather/grids/frame.gz?v=2']);
});
