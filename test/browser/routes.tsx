import { compositionAirways, compositionFixes, compositionPreferred, compositionTerminal } from '../fixtures/route-composition';
import { identificationFixes, identificationStations } from '../fixtures/route-identification';
import codedTerminal from '../fixtures/coded-terminal-procedures.json';
// Local, network-free route editor fixture. Not included in production builds.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapLibreMap, setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { installRouteLayers, syncRoute } from '../../src/layers/routes/renderer';
import { installNavigationLayers, syncNavigationData } from '../../src/layers/navigation/renderer';
import { ROUTE_LINE_ANCHOR } from '../../src/core/map/layer';
import type { RoutePlan } from '@zlayer/domain';
import 'maplibre-gl/dist/maplibre-gl.css';
import { createRoot } from 'react-dom/client';
import { isTerminalProceduresData, type CatalogResponse, type GeoPointFeature, type FeatureCollectionResponse, type NavigationData, type TerminalProceduresData } from '@zlayer/contracts';
import approachRoutes from '../fixtures/route-approach-legs.json';
import moffettRoutes from '../fixtures/route-approach-nuq.json';
import northBayRoutes from '../fixtures/route-approach-north-bay.json';
import { arizonaTerminal } from '../fixtures/route-approach-arizona';
import { refinementTerminal, refinementPublishedCatalog } from '../fixtures/route-approach-refinement';
import { jsonIdentity } from '../../src/core/data/json-identity';
import departures from '../fixtures/route-departures.json';
import { departureNavigation } from '../fixtures/route-departure-navigation';
import { attachRouteDepartures, captureRadialPositions, createRouteResolver, migrateRouteProfileClimb } from '@zlayer/domain';
import { EdgePanels, PanelDefaults } from '../../src/core/ui/edge-panels';
import { FeatureDetailsPanel } from '../../src/workspace/feature-details-panel';
import { createMetarClient } from '../../src/layers/metar-taf/metar/client';
import { nearbyVorStations } from '@zlayer/domain';
import { RouteBar } from '../../src/layers/routes/bar';
import { createRoutesPlugin } from '../../src/layers/routes/plugin';
import { createNotamsPlugin } from '../../src/layers/notams/plugin';
import { createTerrainPlugin } from '../../src/layers/terrain/plugin';
import { createProfileProbe } from './profile-probe';
import { createProfileMarkerLayer } from '../../src/layers/routes/profile-marker';
import { bindMapLayer } from '../../src/core/map/contribution';
import { createWindProbe } from './wind-probe';
import { PluginRegistry } from '../../src/core/layers/bridge';
import type { WorkspacePluginApis } from '../../src/workspace/plugin-apis';
import type { RouteMapPreview } from '../../src/layers/routes/map-preview';
import { createGpsService } from '../../src/core/gps/service';
import { useDirectTo } from '../../src/layers/routes/use-direct-to';
import { useRouteDraft } from '../../src/layers/routes/use-draft';
import { appendRouteText, insertRouteTextBefore, moveRouteEntry, removeRouteEntry, replaceRouteText,
  routeDraftFromText, setRouteApproach, setRouteDeparture, setRouteArrival } from '../../src/layers/routes/draft';
import '../../src/styles.css';
import '../../src/shell/map-edge-tools.css';
import '@fontsource/b612/400.css';
import '@fontsource/b612/700.css';

const composition = new URLSearchParams(location.search).has('composition');
const moffett = new URLSearchParams(location.search).has('nuq');
const sid = new URLSearchParams(location.search).has('sid');
const northBay = new URLSearchParams(location.search).get('north-bay');
const coded = new URLSearchParams(location.search).has('coded');
const arizona = new URLSearchParams(location.search).has('arizona');
const refinement = new URLSearchParams(location.search).get('refinement');
const refinedTerminal = refinement ? refinementTerminal(refinement) : undefined;
const refined = refinedTerminal?.approaches!.procedures[0];
const refinedCenter = refined?.final.find(l => l.fix?.role === 'MAP')?.fix?.coordinate;
const navigation: FeatureCollectionResponse = { type: 'FeatureCollection', features: ['KSFO', 'KSJC', 'KNUQ', 'O69', 'KAPC', 'KSTS', ...(refined ? [refined.airport] : arizona ? ['KIWA'] : [])].map((ident, i) => ({
  type: 'Feature', id: ident, geometry: { type: 'Point', coordinates: [
    [-122.375, 37.619], [-121.929, 37.362], [-122.049, 37.416], [-122.605, 38.258], [-122.281, 38.213], [-122.813, 38.509], refinedCenter ?? [-111.655, 33.307],
  ][i]! as [number, number] }, properties: { ident, faaId: ident.replace(/^K/, ''), ...(ident.startsWith('K') ? { icaoId: ident } : {}) },
})), meta: { layer: 'airports', revision: '2026-09-03', returned: arizona || refined ? 7 : 6, truncated: false } };
if (coded) {
  navigation.features.push({ type: 'Feature', id: 'KSNA', properties: { ident: 'KSNA', faaId: 'SNA', icaoId: 'KSNA' },
    geometry: { type: 'Point', coordinates: [-117.868, 33.676] } });
  navigation.meta.returned++;
}
if (new URLSearchParams(location.search).has('profile-arrival')) navigation.features[0]!.properties.elevationFt = 13;
const rawTerminal = composition ? compositionTerminal : coded ? codedTerminal : sid ? departures : refinedTerminal ?? (arizona ? arizonaTerminal(new URLSearchParams(location.search).has('missing-intercept'))
  : northBay ? northBayRoutes : moffett ? moffettRoutes : approachRoutes);
if (!isTerminalProceduresData(rawTerminal)) throw new Error('Invalid approach fixture');
const terminal: TerminalProceduresData = rawTerminal;
const publishedCatalog = refinement ? refinementPublishedCatalog(refinement, new URLSearchParams(location.search).get('plate') ?? '') : undefined;
const references: NavigationData = { airports: navigation };
if (sid) references.fixes = departureNavigation;
if (new URLSearchParams(location.search).has('navigation')) {
  const fix = terminal.approaches!.procedures.find(procedure => procedure.id === 'KSFO:I28R')!.final.find(leg => leg.fix?.ident === 'AXMUL')!.fix!;
  references.fixes = { ...navigation, meta: { ...navigation.meta, layer: 'fixes', returned: 1 }, features: [
    { type: 'Feature', id: 'fix:AXMUL', geometry: { type: 'Point', coordinates: fix.coordinate },
      properties: { kind: 'fix', ident: fix.ident, lowArtcc: 'ZOA' } },
  ] };
}
if (new URLSearchParams(location.search).has('entities')) {
  for (const [layer, points] of [
    ['fixes', [['SUNOL', 'REPORTING_POINT']]],
    ['vfr-waypoints', [['VPWAM', 'VFR']]],
    ['navaids', [['OSI', 'VOR/DME'], ['REIGA', 'NDBDME']]],
  ] as const) {
    references[layer] = { ...navigation, meta: { ...navigation.meta, layer, returned: points.length },
      features: points.map(([ident, type], index) => ({ type: 'Feature', id: `${layer}:${ident}`,
        geometry: { type: 'Point', coordinates: [-122.2 + index * .05, 37.5] }, properties: { ident, type } })) };
  }
}
if (composition) references.fixes = compositionFixes;
if (new URLSearchParams(location.search).has('identification')) {
  references.navaids = identificationStations;
  if (!references.fixes) references.fixes = identificationFixes;
}
const resolve = createRouteResolver(Object.values(references), composition ? compositionAirways : undefined, terminal,
  composition ? compositionPreferred : undefined);
const catalog: CatalogResponse = { schemaVersion: 1, revision: '2026-09-03', generatedAt: '2026-09-16T00:00:00Z',
  // Give saved-route previews the same references as the fixture's active editor.
  navigation: Object.values(references).map(collection => ({
    id: collection.meta.layer, title: collection.meta.layer, minZoom: 0,
    count: collection.features.length, sourceCount: collection.features.length,
    url: URL.createObjectURL(new Blob([JSON.stringify({ type: 'FeatureCollection', features: collection.features,
      metadata: { effectiveDate: collection.meta.revision, source: 'Route editor fixture' } })], { type: 'application/json' })),
  })), charts: [], weather: [], terminalProcedures: {
    id: 'terminal-procedures', title: 'Published procedure routes', url: '/route-approach-legs.json', count: terminal.procedures.length, sourceCount: terminal.procedures.length,
    ...(publishedCatalog ? { jsonSha256: jsonIdentity(terminal) } : {}),
  }, procedures: {
    id: 'procedures', title: 'Test approaches', url: '/route-approaches.json', cycle: '2609',
    ...(publishedCatalog ? { associationStatus: 'available', jsonSha256: jsonIdentity(publishedCatalog) } : {}),
    effectiveDate: '2026-09-03', expirationDate: '2026-10-01', airportCount: 1, sourceAirportCount: 1,
    procedureCount: moffett || northBay || arizona || refined ? 1 : 4, sourceProcedureCount: moffett || northBay || arizona || refined ? 1 : 4,
  } };

if (!localStorage.getItem('zlayer-plugin:routes:draft')) localStorage.setItem('zlayer-plugin:routes:draft',
  JSON.stringify({ version: 2, entries: routeDraftFromText(refined?.airport ?? (arizona ? 'KIWA' : northBay ?? (moffett ? 'KNUQ' : 'KSFO UNKNOWN KSJC'))).entries }));

function Fixture() {
  const showMap = new URLSearchParams(location.search).has('map');
  const [draft, setDraft] = useRouteDraft();
  const [profilePlugins] = useState(() => {
    const registry = new PluginRegistry<WorkspacePluginApis>(), routes = createRoutesPlugin(), terrain = createTerrainPlugin();
    const wind = new URLSearchParams(location.search).has('wind-probe') ? createWindProbe() : undefined;
    const weatherRegistration = wind && registry.registration('weather-awc', wind.plugin);
    const notamsRegistration = new URLSearchParams(location.search).has('tfrs') ? registry.registration('notams', createNotamsPlugin()) : undefined;
    if (wind && weatherRegistration) window.windProbe = Object.assign(wind.probe, { connection: weatherRegistration });
    if (new URLSearchParams(location.search).has('profile-probe')) {
      const { probe, api } = createProfileProbe(), original = terrain.publicApi;
      terrain.publicApi = scope => api(original(scope));
      window.profileProbe = probe;
    }
    return { routes, terrain, weatherRegistration, notamsRegistration, routeRegistration: registry.registration('routes', routes), terrainRegistration: registry.registration('terrain', terrain) };
  });
  const TerrainPanel = profilePlugins.terrain.panels[0]!.Component;
  const [preview, setPreview] = useState<RouteMapPreview>();
  const [selected, setSelected] = useState<{ feature: GeoPointFeature; pointId?: string | undefined }>();
  const [activePanel, setActivePanel] = useState<string | null>(new URLSearchParams(location.search).has('profile-panel') ? 'terrain' : null);
  const [identificationOpen, setIdentificationOpen] = useState(false);
  const [metarClient] = useState(createMetarClient);
  const identify = (feature: GeoPointFeature, pointId?: string) => {
    setSelected({ feature, pointId }); setIdentificationOpen(true); setActivePanel('details');
  };
  const [plate, setPlate] = useState('');
  const [revision, refresh] = useState(0);
  const resolved = useMemo(() => resolve(draft), [draft, revision]);
  const normalized = useMemo(() => captureRadialPositions(attachRouteDepartures(migrateRouteProfileClimb(draft, resolved), resolved, terminal), resolved), [draft, resolved]);
  useEffect(() => { if (draft !== normalized) setDraft(current => current === draft ? normalized : current); }, [draft, normalized, setDraft]);
  const plan = useMemo(() => {
    const plan = draft === normalized ? resolved : resolve(normalized);
    if (new URLSearchParams(location.search).has('long-constraints')) {
      // Exercise compact NavLog layout independently of published procedure geometry.
      const point = plan.waypoints.find(point => point.approachPhase);
      if (point) point.procedureConstraint = '≥ 13,000 ft · RNP 1 / ≥ 13,000 ft · ≤ 230 kt';
    }
    return plan;
  }, [draft, normalized, resolved]);
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('profile')) return;
    profilePlugins.terrain.input.set({ catalog, enabled: false, coverage: 'route', altitude: null,
      onToggle() {},
      onAltitudeChange: altitude => profilePlugins.terrain.input.set({ ...profilePlugins.terrain.input.require(), altitude }),
      onCoverageChange: coverage => profilePlugins.terrain.input.set({ ...profilePlugins.terrain.input.require(), coverage }) });
    window.profileConnections = { routes: profilePlugins.routeRegistration, terrain: profilePlugins.terrainRegistration, notams: profilePlugins.notamsRegistration,
      flight: profilePlugins.routes.flightProfile.getSnapshot };
    profilePlugins.routeRegistration.activate(); profilePlugins.terrainRegistration.activate();
    profilePlugins.notamsRegistration?.activate();
    if (!new URLSearchParams(location.search).has('wind-unloaded')) profilePlugins.weatherRegistration?.activate();
    return () => { profilePlugins.notamsRegistration?.deactivate(); profilePlugins.weatherRegistration?.deactivate(); profilePlugins.terrainRegistration.deactivate(); profilePlugins.routeRegistration.deactivate(); };
  }, [profilePlugins]);
  useEffect(() => profilePlugins.routes.input.set({ route: plan, routePreview: undefined, displayedRoutes: [plan], focusNonce: 0,
    onCruiseAltitudeChange: cruiseAltitudeFt => setDraft(current => ({ ...current,
      profile: { ...(current.profile ?? { cruiseAltitudeFt: 5500, crossings: [], legs: [] }), cruiseAltitudeFt } })),
    actions: { insert() {}, remove() {}, replace() {} } }), [profilePlugins, plan]);
  const [gps] = useState(createGpsService);
  const { action: directTo } = useDirectTo(gps, plan, setDraft);
  useEffect(() => new URLSearchParams(location.search).has('gps') ? gps.acquire() : undefined, [gps]);
  useEffect(() => {
    const update = () => refresh(value => value + 1);
    window.addEventListener('route-fixture-refresh', update);
    return () => window.removeEventListener('route-fixture-refresh', update);
  }, []);
  useEffect(() => {
    if (new URLSearchParams(location.search).has('open')) {
      document.querySelector<HTMLDetailsElement>('details.route-summary')?.setAttribute('open', '');
    }
  }, []);
  return <main className="app-shell">
    <header style={{ padding: 12 }}>Route regression checks</header>
    <RouteBar plan={plan} status="ready" catalog={catalog} navigationData={references}
      terrain={profilePlugins.routes.terrain}
      weather={profilePlugins.routes.weather}
      notams={profilePlugins.routes.notams}
      onProfileFocus={profilePlugins.routes.profileFocus.publish}
      onFlightProfile={profilePlugins.routes.flightProfile.publish}
      onDirectTo={directTo} onIdentify={identify}
      onApproachChange={(entry, approach) => setDraft(current => setRouteApproach(current, entry, approach))}
      onDepartureChange={(entry, departure) => setDraft(current => setRouteDeparture(current, entry, departure))}
      onArrivalChange={(entry, arrival) => setDraft(current => setRouteArrival(current, entry, arrival))}
      onRecommendationPreview={setPreview}
      onApproachPreview={setPreview}
      onOpenPlate={selection => setPlate(selection.procedure.name)}
      onUseRoute={setDraft} onEditDraft={setDraft} onClear={() => setDraft(routeDraftFromText(''))} onFit={() => {}}
      onAppendInput={input => setDraft(current => appendRouteText(current, input))}
      onInsertInput={(index, input) => setDraft(current => insertRouteTextBefore(current, index, input))}
      onReplaceInput={(entryId, input) => setDraft(current => replaceRouteText(current, entryId, input))}
      onRemoveEntry={index => setDraft(current => removeRouteEntry(current, index))}
      onMoveEntry={(from, to) => setDraft(current => moveRouteEntry(current, from, to))} />
    <section className="workspace"><div className="map-stage">
      {showMap && <RouteFixtureMap plan={plan} preview={preview} profileFocus={profilePlugins.routes.profileFocus} />}
      {!showMap && <section style={{ padding: '120px 16px 16px' }}>
        <p>Open the warning to read the error. Clear the route and paste KSFO DCT KSJC: one direct leg should appear.</p>
        <output>{plan.legs.length} legs; {plan.issues.length} issues</output>
        {plate && <p role="status">Opened plate: {plate}</p>}
      </section>}
      {new URLSearchParams(location.search).has('profile-panel') && <EdgePanels side="left" active={activePanel}
        onActiveChange={setActivePanel} className="map-edge-tools" individualTabs>
        <PanelDefaults value={{ name: 'terrain', label: 'terrain toolbox', side: 'left', tab: { edge: 'top', order: 0 } }}>
          <TerrainPanel />
        </PanelDefaults>
      </EdgePanels>}
      <EdgePanels side="right" active={activePanel} onActiveChange={setActivePanel} className="side-panels">
        {selected && <FeatureDetailsPanel feature={selected.feature} metarClient={metarClient} procedureResource={undefined}
          revision={catalog.revision} features={{ routes: true, weather: false, terrain: false, plates: false }}
          route={{ plan, update: setDraft, pointId: selected.pointId, navigationData: references, catalog,
            onIdentificationPreview: setPreview, onIdentify: identify }}
          identification={identificationOpen ? { stations: nearbyVorStations(selected.feature.geometry.coordinates,
            references.navaids?.features ?? []), loading: false } : undefined}
          onIdentificationChange={setIdentificationOpen} onOpenProcedure={() => {}}
          onClose={() => { setSelected(undefined); setIdentificationOpen(false); }} />}
      </EdgePanels>
    </div></section>
  </main>;
}
function RouteFixtureMap({ plan, preview, profileFocus }: { plan: RoutePlan; preview: RouteMapPreview | undefined;
  profileFocus: ReturnType<typeof createRoutesPlugin>['profileFocus'] }) {
  const container = useRef<HTMLDivElement>(null), map = useRef<MapLibreMap>(undefined), current = useRef({ plan, preview });
  current.current = { plan, preview };
  useEffect(() => {
    setWorkerUrl(workerUrl);
    const inspection = bindMapLayer(createProfileMarkerLayer(), profileFocus);
    let unsubscribe: (() => void) | undefined;
    const instance = new MapLibreMap({ container: container.current!, center: refinedCenter ?? (arizona ? [-111.65, 33.27] : northBay ? [-122.6, 38.25] : [-122.25, 37.58]), zoom: arizona ? 10 : 9,
      attributionControl: false, fadeDuration: 0, style: { version: 8, glyphs: '/fonts/{fontstack}/{range}.pbf', sources: {},
        layers: [{ id: 'fixture-background', type: 'background', paint: { 'background-color': '#142735' } },
          { id: ROUTE_LINE_ANCHOR, type: 'background', paint: { 'background-opacity': 0 } }] } });
    instance.on('load', () => {
      if (references.fixes) { installNavigationLayers(instance); syncNavigationData(instance, references); }
      installRouteLayers(instance); syncRoute(instance, current.current.plan, undefined, current.current.preview); map.current = instance;
      inspection.mount(instance);
      unsubscribe = inspection.subscribeInputs?.(() => inspection.update());
    });
    Object.assign(window, { approachMapAudit: instance });
    return () => { unsubscribe?.(); inspection.unmount(); map.current = undefined; instance.remove(); };
  }, [profileFocus]);
  useEffect(() => { if (map.current) syncRoute(map.current, plan, undefined, preview); }, [plan, preview]);
  return <div className="map-canvas" aria-label="Approach map" ref={container} />;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
