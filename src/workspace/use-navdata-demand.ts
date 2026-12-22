import { useEffect, useMemo, useState } from 'react';
import type { NavigationLayerId } from '@zlayer/contracts';
import { PluginScope, type PluginRegistry } from '../core/layers/bridge';
import { createLayerStore } from '../core/layers/store';
import { useLayerSnapshot } from '../core/layers/use-snapshot';
import { useMagneticModel } from '../core/geo/use-magnetic-model';
import { useNavDataController, useNavigationSubset } from '../layers/navdata/use-controller';
import { fetchMagneticModel } from './catalog/catalog';
import type { WorkspacePluginApis } from './plugin-apis';
import type { WorkspaceReadContext } from './read-context';

const none: readonly NavigationLayerId[] = [];

type NavDataOptions = Omit<Parameters<typeof useNavDataController>[0], 'references' | 'catalog'> & {
  catalog: WorkspaceReadContext | undefined;
};

/** Readers can stay active when the NavData UI is off. */
export function useWorkspaceNavData(registry: PluginRegistry<WorkspacePluginApis>, options: NavDataOptions) {
  const [readers] = useState(() => createLayerStore(none));
  const [pireps] = useState(() => createLayerStore(none));
  useEffect(() => {
    const scope = new PluginScope();
    const bridge = registry.forScope(scope);
    bridge.bindStore('notams', api => api.navDataDemand, readers, none);
    bridge.bindStore('weather-awc', api => api.navDataDemand, pireps, none);
    return () => scope.dispose();
  }, [registry, readers, pireps]);
  const readerLayers = useLayerSnapshot(readers), pirepLayers = useLayerSnapshot(pireps);
  const layers = useMemo(() => [...readerLayers, ...pirepLayers], [readerLayers, pirepLayers]);
  const { references, ...controller } = useNavDataController({ ...options, references: layers });
  const notams = useNavigationSubset(references, readerLayers);
  const navigation = useNavigationSubset(references, pirepLayers);
  const model = useMagneticModel(options.catalog?.browsing.revision, pirepLayers.length > 0, fetchMagneticModel);
  return { ...controller, references: { notams, weather: { navigation, magneticModel: model ?? undefined } } };
}
