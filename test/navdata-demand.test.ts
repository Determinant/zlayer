import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createWorkspaceReadContext } from '../src/workspace/read-context';
import { PluginRegistry, PluginScope } from '../src/core/layers/bridge';
import type { WorkspacePluginApis } from '../src/workspace/plugin-apis';
import { notice } from './fixtures/notams';
import { Hooks, hookModule } from './helpers/hooks';

const loader = registerHooks({ resolve(specifier, context, next) {
  return specifier === 'react' ? { url: hookModule, shortCircuit: true } : next(specifier, context);
} });
const { useWorkspaceNavData } = await import('../src/workspace/use-navdata-demand');
loader.deregister();
const { createNotamsPlugin } = await import('../src/layers/notams/plugin');
const { createWeatherAwcPlugin } = await import('../src/layers/weather-awc/plugin');

test('workspace follows independent reader and PIREP demand without the NavData plugin', async t => {
  const hooks = new Hooks();
  Object.assign(globalThis, { testHooks: hooks, document: Object.assign(new EventTarget(), { visibilityState: 'hidden' }),
    window: new EventTarget() });
  const registry = new PluginRegistry<WorkspacePluginApis>(), owner = new PluginScope();
  const notams = registry.registration('notams', createNotamsPlugin());
  const weather = createWeatherAwcPlugin(), awc = registry.registration('weather-awc', weather);
  t.after(() => {
    owner.dispose(); hooks.unmount(); awc.deactivate(); notams.deactivate();
    for (const key of ['testHooks', 'document', 'window']) Reflect.deleteProperty(globalThis, key);
  });
  const revision = '2026-09-03';
  const catalog = createWorkspaceReadContext({ schemaVersion: 1, revision, generatedAt: '2026-09-03T12:00:00Z',
    charts: [], weather: [], navigation: (['airports', 'navaids', 'fixes'] as const).map(id => ({
      id, title: id, url: `https://nav.test/${id}`, count: 1, sourceCount: 1, minZoom: 0,
    })) }, []);
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!String(url).startsWith('https://nav.test/')) return new Response(null, { status: 404 });
    requests.push(url);
    return Response.json({ type: 'FeatureCollection', metadata: { effectiveDate: revision, source: 'FAA' },
      features: [{ type: 'Feature', id: 'TEST', properties: { ident: 'TEST', name: 'TEST' },
        geometry: { type: 'Point', coordinates: [0, 0] } }] });
  });
  const render = () => hooks.render(() => useWorkspaceNavData(registry, {
    catalog, enabled: false, routesEnabled: false, metars: undefined,
    savedVisibility: { airports: true, navaids: true, fixes: true, 'vfr-waypoints': false },
  }));
  render();
  notams.activate(); awc.activate();
  render(); await tick();
  assert.deepEqual(requests, []);
  const preview = registry.forScope(owner).get('notams')!.previewChart();
  preview.update([notice()]);
  render(); await tick();
  const reader = render().references.notams;
  assert.deepEqual(Object.keys(reader), ['airports', 'navaids']);
  weather.input.set({ ...weather.preferences.select({ awcEnabled: true, awcPireps: true }), change() {} });
  render(); await tick();
  const both = render();
  assert.equal(both.startup.loading, false);
  assert.deepEqual(both.input.data, {});
  assert.equal(both.references.notams, reader);
  const shared = both.references.weather.navigation;
  assert.deepEqual(Object.keys(shared), ['airports', 'navaids', 'fixes']);
  assert.equal(shared.airports, reader.airports);
  assert.equal(requests.length, 3);
  preview.release();
  assert.deepEqual(render().references.notams, {});
  assert.equal(render().references.weather.navigation, shared);
  awc.deactivate();
  assert.deepEqual(render().references.weather.navigation, {});
  awc.activate();
  render(); await tick();
  assert.deepEqual(Object.keys(render().references.weather.navigation), ['airports', 'navaids', 'fixes']);
  weather.input.set({ ...weather.input.require(), awcPireps: false });
  assert.deepEqual(render().references.weather.navigation, {});
});
