import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceReadContext } from '../src/workspace/read-context';
import { startupStepPending, workspaceStartupSteps } from '../src/workspace/startup';

function input(): Parameters<typeof workspaceStartupSteps>[0] {
  return {
    context: createWorkspaceReadContext({ schemaVersion: 1, revision: '2026-09-03', generatedAt: '2026-09-03T00:00:00Z',
      charts: [], navigation: [], weather: [] }, []), mapIdle: true,
    plugins: ['navigation', 'terrain', 'obstructions', 'metar', 'weather-awc'].map(id => ({ id, title: `Registered ${id}`, enabled: true, status: 'ready' })),
    navigation: { enabled: true, visibility: { airports: true, 'vfr-waypoints': false, navaids: false, fixes: false },
      loadState: { airports: 'ready' }, loading: false, issues: [], airways: undefined },
    routes: { enabled: true, hasEntries: false, status: 'idle' }, plates: { enabled: true, snapshot: {} },
    charts: { count: 0, state: 'ready' }, terrain: { enabled: true, state: 'idle' }, obstructions: { enabled: true, state: 'zoom' },
  };
}

test('startup uses registered names, omits undemanded data, and tracks terrain once loading is requested', () => {
  const state = input();
  assert.deepEqual(workspaceStartupSteps(state).map(step => step.label), ['Workspace', 'Registered navigation', 'Map']);
  state.terrain.state = 'loading';
  assert.equal(workspaceStartupSteps(state).find(step => step.id === 'terrain')?.state, 'loading');
  state.terrain.state = 'error';
  assert.equal(workspaceStartupSteps(state).find(step => step.id === 'terrain')?.state, 'unavailable');
  state.plugins = state.plugins.map(plugin => ({ ...plugin, enabled: false }));
  assert.deepEqual(workspaceStartupSteps(state).map(step => step.id), ['workspace', 'map']);
});

test('activation failures stay visible and only outstanding initial work delays entry', () => {
  const state = input();
  state.plugins = [...state.plugins, { id: 'another-plugin', title: 'Another plugin', enabled: true, status: 'failed' }];
  const steps = workspaceStartupSteps(state);
  assert.equal(steps.find(step => step.id === 'another-plugin')?.state, 'unavailable');
  assert.equal(steps.some(startupStepPending), false);
  state.navigation.loading = true;
  assert.equal(workspaceStartupSteps(state).some(startupStepPending), true);
});
