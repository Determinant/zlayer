import type { GlideApi } from '../../layers/glide/public';
import type { MapContributionContext } from '../../core/map/contribution';
import type { MapLayerModule } from '../../core/map/layer';
import type { MapSelectionInput } from '../../core/map/selection';
import type { createLayerInput } from '../../core/layers/store';
import { PluginScope, type PluginBridge } from '../../core/layers/bridge';
import type { RoutesApi, RouteMapEditing } from '../../layers/routes/public';
import type { RulerApi } from '../../layers/ruler/public';
import type { PlatesApi } from '../../layers/plates/public';
import type { WeatherAwcApi } from '../../layers/weather-awc/public';
import type { NotamsApi } from '../../layers/notams/public';
import type { LayerScope } from '../../core/layers/scope';
import { MapGestures } from './gestures';
import { selectedPreview } from '../../layers/routes/map-preview';

type SelectionBridge = PluginBridge<{ routes: RoutesApi; ruler: RulerApi; plates: PlatesApi; glide: GlideApi; 'weather-awc': WeatherAwcApi; notams: NotamsApi }>;

/** One selection lifetime per map, independent of any optional renderer. */
export function createSelectionContribution(input: ReturnType<typeof createLayerInput<MapSelectionInput>>,
  connectPlugins: (scope: LayerScope) => SelectionBridge, context: MapContributionContext): MapLayerModule<void> {
  let scope: PluginScope | undefined;
  return { id: 'workspace-selection', slot: 'route', update() {},
    mount() {
      scope = new PluginScope(context.reportError);
      const bridge = connectPlugins(scope);
      let activeTool = false;
      const gestures = new MapGestures(context.map, {
        toolActive: () => activeTool,
        interactiveLayerIds: context.interactiveLayerIds,
        resolveFeature: feature => input.require().resolveFeature(feature),
        onSelect: (feature, pointId) => input.require().onSelect(feature, pointId),
        primaryAction: point => bridge.get('weather-awc')?.primaryAction?.(point) ?? bridge.get('notams')?.contextActions(point)[0],
        contextActions: point => [...bridge.get('notams')?.contextActions(point) ?? [],
          ...bridge.get('weather-awc')?.contextActions(point) ?? [],
          ...bridge.get('glide')?.contextActions(point) ?? [],
          ...bridge.get('plates')?.contextActions(point) ?? []],
        onChooseNearby: (features, point, actions) => input.require().onChooseNearby(features, point, actions),
        onCloseNearby: () => input.require().onCloseNearby?.(),
      });
      scope.add(() => gestures.destroy());
      bridge.watch('routes', (api, connection) => {
        if (!api) return;
        let editing: RouteMapEditing | undefined;
        const update = (next: RouteMapEditing | undefined) => {
          editing = next;
          gestures.setRoutes(next && {
            route: () => selectedPreview(api.preview.getSnapshot())?.plan ?? api.plan.getSnapshot(),
            canEditRoute: () => editing === next && !api.preview.getSnapshot(),
            actions: api.actions, preview: next,
          });
        };
        connection.add(() => update(undefined));
        connection.observe(api.plan, () => gestures.cancelRouteDrag());
        connection.observe(api.preview, () => gestures.cancelRouteDrag());
        connection.observe(api.editing, update);
      });
      bridge.watch('ruler', (api, connection) => {
        const update = (next: boolean) => {
          if (next && !activeTool) gestures.cancelInteractions();
          activeTool = next;
        };
        if (api) connection.observe(api.active, update);
        else update(false);
      });
    },
    unmount() { scope?.dispose(); scope = undefined; },
  };
}
