import type { NavigationLayerId } from '@zlayer/contracts';
import type { PluginControl } from '../core/layers/use-plugins';
import type { ChartCacheState } from '../layers/charts/use-cache';
import type { LayerVisibility } from '../layers/navigation/definitions';
import type { useNavigationData } from '../layers/navigation/use-data';
import type { ObstructionStatus } from '../layers/obstructions/types';
import type { PlatesSnapshot } from '../layers/plates/layer';
import type { RouteLoadStatus } from '../layers/routes/use-plan';
import type { TerrainStatus } from '../layers/terrain/types';
import type { WorkspaceReadContext } from './read-context';

export type StartupStep = {
  id: string;
  label: string;
  state: 'loading' | 'rendering' | 'ready' | 'limited' | 'unavailable';
};
export const startupStepPending = (step: StartupStep) => step.state === 'loading' || step.state === 'rendering';

/** Show actual startup demand, named by the registered plugin that owns it. */
export function workspaceStartupSteps({ context, plugins, navigation, routes, plates, charts, terrain, obstructions, mapIdle }: {
  context: WorkspaceReadContext | undefined;
  plugins: readonly Pick<PluginControl, 'id' | 'title' | 'status' | 'enabled'>[];
  navigation: Pick<ReturnType<typeof useNavigationData>, 'loadState' | 'loading' | 'issues' | 'airways'> & {
    enabled: boolean; visibility: LayerVisibility;
  };
  routes: { enabled: boolean; hasEntries: boolean; status: RouteLoadStatus };
  plates: { enabled: boolean; snapshot: Pick<PlatesSnapshot, 'mapSelection' | 'mapImage' | 'mapRestoreError'> };
  charts: { count: number; state: ChartCacheState };
  terrain: { enabled: boolean; state: TerrainStatus['state'] };
  obstructions: { enabled: boolean; state: ObstructionStatus['state'] };
  mapIdle: boolean;
}): StartupStep[] {
  const steps: StartupStep[] = [{ id: 'workspace', label: 'Workspace', state: context ? 'ready' : 'loading' }];
  if (!context) return steps;
  const work = new Map<string, StartupStep['state']>();
  const { visibility } = navigation;
  if (navigation.enabled && Object.values(visibility).some(Boolean)) {
    const limited = navigation.issues.length > 0 || Object.entries(navigation.loadState).some(([id, state]) =>
      visibility[id as NavigationLayerId] && (state === 'error' || state === 'partial')) ||
      (visibility.fixes && !!context.routing.airways && !navigation.airways);
    work.set('navigation', navigation.loading ? 'loading' : limited ? 'limited' : 'ready');
  }
  if (routes.enabled && routes.hasEntries) work.set('routes',
    routes.status === 'loading' ? 'loading' : routes.status === 'error' ? 'unavailable'
      : routes.status === 'partial' ? 'limited' : 'ready');
  if (plates.enabled && plates.snapshot.mapSelection) work.set('plates',
    plates.snapshot.mapImage ? 'ready' : plates.snapshot.mapRestoreError ? 'unavailable' : 'loading');
  if (charts.count > 0) work.set('charts',
    charts.state === 'preparing' ? 'loading' : charts.state === 'unavailable' ? 'unavailable'
      : mapIdle ? 'ready' : 'rendering');
  for (const [id, { enabled, state }] of [['terrain', terrain], ['obstructions', obstructions]] as const) {
    // Idle means no requested coverage; zoom means no work at this scale.
    // Neither is a failed or unfinished startup task.
    if (enabled && state !== 'idle' && state !== 'zoom') work.set(id, state === 'error' ? 'unavailable' : state);
  }
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    const state = plugin.status === 'failed' || plugin.status === 'blocked' ? 'unavailable'
      : plugin.status === 'starting' ? 'loading'
        : plugin.status === 'degraded' ? 'limited' : work.get(plugin.id);
    if (state) steps.push({ id: plugin.id, label: plugin.title, state });
  }
  steps.push({ id: 'map', label: 'Map', state: mapIdle ? 'ready' : 'loading' });
  return steps;
}
