import { pluginStorage } from './storage';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogResponse } from '@zlayer/contracts';
import { airportRouteIdent, preferredRouteAirports,
  type RouteFeaturePins } from '@zlayer/domain';
import type { RouteDraft } from './draft';
import { RecommendationResults } from './recommendation-results';
import type { RouteMapPreview } from './map-preview';
import { usePreviewPanel } from './use-preview-panel';
import { usePluginState } from '../../core/ui/use-persistent-state';
import { isBoolean } from '../../core/storage/ui-state';
import { useRouteReferences, type RouteAirportStations } from './use-references';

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
  const canLoad = tokens.length >= 2;
  const { data: navigation, airways, terminal, status, pending, retry } = useRouteReferences(
    catalog, open && canLoad, airportStations, 'recommendations');
  const pair = useMemo(() => preferredRouteAirports(tokens, navigation.airports?.features ?? [], pins),
    [navigation, canLoad, tokens[0], tokens.at(-1), pins[0], pins[tokens.length - 1]]);
  const incomplete = status === 'partial' || status === 'error' || !navigation.airports || !!airportStations && !airportStations.collection;
  const retryReferences = () => { retry(); airportStations?.retry?.(); };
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
      {canLoad && airportStations?.error && <p className="route-recommend-error" role="alert">
        Global airport stations: {airportStations.error}
        {airportStations.collection && ' Previously loaded stations remain available.'}</p>}
      {!canLoad ? <p role="status">For example, enter <strong>KSBA KSMO</strong> in the route box.</p>
        : !pair && pending ? <p role="status">Loading airport references…</p>
        : !pair && incomplete ? <p role="status">Airport references are incomplete. Connect or retry to resolve these endpoints.</p>
        : !pair ? <p role="status">The first and last entries must be airport identifiers, such as KSBA and KSMO.</p>
        : <RecommendationResults catalog={catalog} pair={pair} navigation={navigation} airways={airways}
            terminal={terminal}
            preserveView={preserveRestoredView && sameEndpoints} onPreviewInteraction={() => setPreserveRestoredView(false)}
            inset={inset} onPreviewChange={onPreviewChange} onUseRoute={useRoute} />}
      {canLoad && incomplete && !pending && <div role="status"><p>Some navigation data is unavailable. Route details may be incomplete.</p>
        <button className="ui-button ui-button--compact" type="button" onClick={retryReferences}>Retry references</button></div>}
      </div>
    </div>}
  </>;
}
