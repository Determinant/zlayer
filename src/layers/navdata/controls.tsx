import { Fragment, useId, type CSSProperties } from 'react';
import type { NavigationData, NavigationLayerId } from '@zlayer/contracts';
import { routingCatalog, type CatalogReadSource } from '../../workspace/read-context';
import { NAVIGATION_LAYERS, type LayerVisibility } from './definitions';
import type { NavigationLoadState } from './data/use-data';
import type { FixDisplaySettings } from './map/fix-display';
import { FixDisplayControls } from './map/fix-display-controls';
import type { AirportStationState } from './data/use-airport-stations';
export type NavigationControlsInput = {
  catalog: CatalogReadSource; visibility: LayerVisibility; fixDisplay: FixDisplaySettings;
  navigationData: NavigationData; loadState: NavigationLoadState;
  globalAirports?: AirportStationState | undefined;
  onFixDisplayChange(settings: FixDisplaySettings): void; onVisibilityChange(id: NavigationLayerId): void;
};
export function NavigationControls({ catalog, visibility, fixDisplay, navigationData, loadState, globalAirports,
  onFixDisplayChange, onVisibilityChange }: NavigationControlsInput) {
  const fixDetailsId = useId();
  return (
    <section className="layer-section">
      <div className="section-title">
        <h3 className="ui-section-title">NavData</h3>
        <span>Selectable</span>
      </div>
      <div className="toggle-list">
        {NAVIGATION_LAYERS.map((layer) => {
          const catalogLayer = routingCatalog(catalog).navigation.find((item) => item.id === layer.id);
          return (
            <Fragment key={layer.id}>
              <button
                className={visibility[layer.id] ? 'is-active' : ''}
                type="button"
                onClick={() => onVisibilityChange(layer.id)}
                role="switch"
                aria-checked={visibility[layer.id]}
                aria-controls={layer.id === 'fixes' && visibility.fixes ? fixDetailsId : undefined}
              >
                <span
                  className="layer-swatch"
                  style={{ '--swatch': layer.color } as CSSProperties}
                >
                  {layer.shortTitle}
                </span>
                <span className="ui-item-copy layer-copy">
                  <strong>{layer.title}</strong>
                  <small>{navigationLayerSummary(
                    loadState[layer.id],
                    navigationData[layer.id]?.features.length,
                    catalogLayer?.sourceCount ?? 0,
                  )}</small>
                </span>
                <span className="switch" aria-hidden="true"><i /></span>
              </button>
              {layer.id === 'fixes' && visibility.fixes && (
                <div id={fixDetailsId} className="fix-display-options content-reveal">
                  <FixDisplayControls value={fixDisplay} onChange={onFixDisplayChange} />
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
      {globalAirports && <p className="ui-note" role="status">
        {globalAirports.error ? `Global airport stations: ${globalAirports.error}${globalAirports.snapshot ? ' · Saved reference retained' : ''}`
          : globalAirports.loading && !globalAirports.snapshot ? 'Loading global airport stations…'
          : globalAirports.snapshot ? `${globalAirports.snapshot.stations.length.toLocaleString()} global weather stations`
          : 'Global airport stations not downloaded'}
        {!!globalAirports.snapshot?.unlocated.length && ` · ${globalAirports.snapshot.unlocated.length} without coordinates`}
      </p>}
    </section>
  );
}
function navigationLayerSummary(
  status: NavigationLoadState[NavigationLayerId],
  loadedCount: number | undefined,
  sourceCount: number,
): string {
  if (status === 'loading') return 'Loading package…';
  if (status === 'error') return 'Package unavailable';
  if (status === 'partial') return `${(loadedCount ?? 0).toLocaleString()} in coverage · Partial data`;
  if (status === 'ready') return `${(loadedCount ?? 0).toLocaleString()} in coverage`;
  return `${sourceCount.toLocaleString()} source records`;
}
