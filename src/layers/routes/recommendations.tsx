import { pluginStorage } from './storage';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogResponse } from '@zlayer/contracts';
import { airportRouteIdent, preferredRouteAirports,
  type RouteFeaturePins } from '@zlayer/domain';
import { loadRouteResources, routeResourceKey } from './resources';
import type { RouteDraft } from './draft';
import { RecommendationResults } from './recommendation-results';
import type { RouteMapPreview } from './map-preview';
import { usePreviewPanel } from './use-preview-panel';
import { useRouteResource } from './use-resource';
import { usePluginState } from '../../core/ui/use-persistent-state';
import { isBoolean } from '../../core/storage/ui-state';
import { withStationAirports } from '../navigation/data';
import type { RouteAirportStations } from './use-references';

const HINT = 'Enter at least two airports: departure first and destination last. Intermediate waypoints do not affect recommendations.';
const NO_PREVIEW = () => {};

export function RouteRecommendations({ catalog, airportStations, tokens, pins, onUseRoute, onPreviewChange = NO_PREVIEW }: {
  catalog: CatalogResponse;
  airportStations?: RouteAirportStations | undefined;
  tokens: readonly string[];
  pins: RouteFeaturePins;
  onUseRoute: (draft: RouteDraft) => void;
  onPreviewChange?: (preview: RouteMapPreview | undefined) => void;
}) {
  const [open, setOpen] = usePluginState(pluginStorage, 'recommendations-open', false, isBoolean);
  const [preserveRestoredView, setPreserveRestoredView] = useState(open);
  // Results can unmount while the route is edited; a new airport pair is no longer a restored preview.
  const restoredEndpoints = useRef([tokens[0], tokens.at(-1)]);
  const sameEndpoints = tokens[0] === restoredEndpoints.current[0] && tokens.at(-1) === restoredEndpoints.current[1];
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const inset = usePreviewPanel(open, panel, closeButton, restoreFocus => {
    setOpen(false); if (restoreFocus) button.current?.focus();
  }, button);
  const key = routeResourceKey(catalog, 'recommendations');
  const canLoad = tokens.length >= 2;
  const { data, error, retry } = useRouteResource(open && canLoad ? key : undefined, async () => {
    const { data, unavailable, airways, terminal, failed } = await loadRouteResources(catalog, 'recommendations');
    if (unavailable.includes('airports')) throw new Error('Airport data unavailable');
    return { navigation: data, airways, terminal, partial: failed };
  });
  const navigation = useMemo(() => {
    const airports = withStationAirports(data?.navigation.airports, airportStations?.collection);
    return airports ? { ...data?.navigation, airports } : data?.navigation;
  }, [data, airportStations?.collection]);
  const pair = useMemo(() => navigation ? preferredRouteAirports(tokens, navigation.airports?.features ?? [], pins) : undefined,
    [navigation, canLoad, tokens[0], tokens.at(-1), pins[0], pins[tokens.length - 1]]);
  const useRoute = (draft: RouteDraft) => { onUseRoute(draft); setOpen(false); button.current?.focus(); };

  useEffect(() => { if (!sameEndpoints) setPreserveRestoredView(false); }, [sameEndpoints]);

  return <>
    <span id="route-recommend-hint" className="route-recommend-hint">{HINT}</span>
    <button ref={button} type="button" className="ui-button ui-button--compact route-recommend" title={HINT}
      aria-describedby="route-recommend-hint"
      aria-expanded={open} aria-pressed={open} aria-controls={open ? 'route-recommendations' : undefined}
      aria-haspopup="dialog" onClick={() => { setPreserveRestoredView(false); setOpen(value => !value); }}>Advise</button>
    {open && <div ref={panel} id="route-recommendations" className="ui-panel-content route-preview-panel route-recommendations"
      role="dialog" aria-labelledby="route-recommendations-title" aria-describedby="route-recommendations-hint">
      <header className="route-recommend-header">
        <div><span className="ui-meta route-recommend-caption">Route recommendations</span>
          <h2 className="ui-panel-title" id="route-recommendations-title">{pair ? `${airportRouteIdent(pair.origin)} → ${airportRouteIdent(pair.destination)}` : 'Choose airports'}</h2></div>
        <button ref={closeButton} type="button" className="ui-button ui-button--compact ui-button--quiet ui-button--icon route-recommend-close" aria-label="Close recommendations"
          onClick={() => { setOpen(false); button.current?.focus(); }}>×</button>
      </header>
      <div className="route-recommend-body">
      <p id="route-recommendations-hint" className={pair ? 'route-recommend-hint' : undefined}>{HINT}</p>
      {error && <div role="alert"><p>{data
        ? 'Could not refresh recommendations. Previously loaded data remains available.'
        : 'Could not load recommendations. Connect to download the data, or retry your saved copy.'}</p>
        <p className="route-recommend-error">{error}</p>
        <button className="ui-button ui-button--compact" type="button" onClick={retry}>Retry</button></div>}
      {!canLoad ? <p role="status">For example, enter <strong>KSBA KSMO</strong> in the route box.</p>
        : !navigation ? !error && <p role="status">Loading navigation data…</p>
        : !navigation?.airports ? <div role="status"><p>Airport data unavailable.</p>
          <button className="ui-button ui-button--compact" type="button" onClick={retry}>Retry navigation</button></div>
        : !pair ? <p role="status">The first and last entries must be airport identifiers, such as KSBA and KSMO.</p>
        : <>
          <RecommendationResults catalog={catalog} pair={pair} navigation={navigation} airways={data?.airways}
            terminal={data?.terminal}
            preserveView={preserveRestoredView && sameEndpoints} onPreviewInteraction={() => setPreserveRestoredView(false)}
            inset={inset} onPreviewChange={onPreviewChange} onUseRoute={useRoute} />
          {data?.partial && !error && <div role="status"><p>Some navigation data is unavailable. Route details may be incomplete.</p>
            <button className="ui-button ui-button--compact" type="button" onClick={retry}>Retry navigation</button></div>}
        </>}
      </div>
    </div>}
  </>;
}
