import { useEffect, useState } from 'react';
import { PluginScope, type PluginRegistry } from '../core/layers/bridge';
import { createLayerStore } from '../core/layers/store';
import type { WorkspacePluginApis } from './plugin-apis';
import type { NotamsApi } from '../layers/notams/public';
import { PlateNotams } from '../layers/notams/ui';
import { PlateNoticeContextLoader, type PlateNoticeProps } from '../layers/plates/notice-context';

/** The workspace composes optional feature UI; neither plugin imports the other's components. */
export function useNotamsApi(registry: PluginRegistry<WorkspacePluginApis>): NotamsApi | undefined {
  const [api, setApi] = useState<NotamsApi>();
  useEffect(() => {
    const scope = new PluginScope();
    registry.forScope(scope).watch('notams', (provider, connection) => {
      if (!provider) { setApi(undefined); return; }
      const state = createLayerStore(provider.state.getSnapshot());
      const tfrs = createLayerStore(provider.tfrs.getSnapshot());
      const charted = createLayerStore(provider.charted.getSnapshot());
      const chartedTfrs = createLayerStore(provider.chartedTfrs.getSnapshot());
      connection.observe(provider.state, state.publish);
      connection.observe(provider.tfrs, tfrs.publish);
      connection.observe(provider.charted, charted.publish);
      connection.observe(provider.chartedTfrs, chartedTfrs.publish);
      connection.add(() => charted.publish([]));
      connection.add(() => chartedTfrs.publish([]));
      setApi({ state, tfrs, charted, chartedTfrs, contextActions: point => connection.signal.aborted ? [] : provider.contextActions(point),
        retain: (query, online) => connection.signal.aborted ? () => {} : provider.retain(query, online),
        previewChart: () => {
          if (connection.signal.aborted) return { update() {}, highlight: () => () => {}, release() {} };
          const preview = provider.previewChart(), release = connection.add(preview.release);
          return { update(records) { if (!connection.signal.aborted) preview.update(records); },
            highlight: key => connection.signal.aborted ? () => {} : preview.highlight(key), release };
        },
        retry: () => { if (!connection.signal.aborted) provider.retry(); } });
    });
    return () => scope.dispose();
  }, [registry]);
  return api;
}
export function WorkspacePlateNotices({ registry, ...props }: PlateNoticeProps & {
  registry: PluginRegistry<WorkspacePluginApis>;
}) {
  const api = useNotamsApi(registry);
  return api ? <PlateNoticeContextLoader {...props}>{(context, retryCatalog) =>
    <PlateNotams api={api} context={context} active={props.active} retryCatalog={retryCatalog} />}</PlateNoticeContextLoader> : null;
}
