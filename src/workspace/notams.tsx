import { useEffect, useState } from 'react';
import { PluginScope, type PluginRegistry } from '../core/layers/bridge';
import { createLayerStore, type LayerStore } from '../core/layers/store';
import type { WorkspacePluginApis } from './plugin-apis';
import type { NotamReaderApi } from '../layers/notams/public';
import { PlateNotams } from '../layers/notams/ui';
import { PlateNoticeContextLoader, type PlateNoticeProps } from '../layers/plates/notice-context';

// React may still read the last snapshot between revocation and the next render.
function readerStore<T>(connection: PluginScope, source: LayerStore<T>, cleared?: T): LayerStore<T> {
  const store = createLayerStore(source.getSnapshot());
  if (cleared !== undefined) connection.add(() => store.publish(cleared));
  connection.observe(source, store.publish);
  return store;
}

export function useNotamsApi(registry: PluginRegistry<WorkspacePluginApis>) {
  const [api, setApi] = useState<NotamReaderApi>();
  useEffect(() => {
    const scope = new PluginScope();
    registry.forScope(scope).watch('notams', (provider, connection) => {
      if (!provider) { setApi(undefined); return; }
      setApi({
        state: readerStore(connection, provider.state),
        charted: readerStore(connection, provider.charted, []),
        chartedTfrs: readerStore(connection, provider.chartedTfrs, []),
        retain: (query, online) => connection.signal.aborted ? () => {} : connection.add(provider.retain(query, online)),
        previewChart: () => {
          if (connection.signal.aborted) return { update() {}, highlight: () => () => {}, release() {} };
          const preview = provider.previewChart(), release = connection.add(preview.release);
          return { update(records) { if (!connection.signal.aborted) preview.update(records); },
            highlight: key => connection.signal.aborted ? () => {} : preview.highlight(key), release };
        },
      });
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
