import type { Map as MapLibreMap, ImageSource, ExpressionSpecification } from 'maplibre-gl';
import type { FeatureCollection } from 'geojson';
import { createSourceSubmission } from '../../core/map/source-submission';
import { WorkerClient } from '../../core/data/worker-client';
import { withAbort } from '../../core/data/abort';
import { WEATHER_LAYER_ANCHOR, removeLayerResources, type MapLayerModule } from '../../core/map/layer';
import { jsonIdentity } from '../../core/data/json-identity';
import { landingSources } from './landing-sources';
import type { CatalogReadSource } from '../../workspace/read-context';
import { observeOfflineInventory } from '../../offline/inventory-events';
import { chartRoot } from '../../workspace/catalog/feed';
import { project, type Segment, type Point } from '../../core/geo/route-corridor';
import { emptyLandings, type LandingStatus, type LandingSelection } from './landing-data';
import type { LandingDisplayWorker } from './landing-display';
import { emptyAreas, type GlideAreas } from './types';
import type { LandingHeatImage } from './landing-heat';
import { createLandingHeatLayer } from './landing-heat-layer';
import { nearbyGlideOrigin } from './coverage';

export type LandingInput = { catalog?: CatalogReadSource | undefined; enabled: boolean; segments: Segment[]; ranges: GlideAreas; retry: number };
const HEAT = 'glide-landing-shading', RASTER = 'glide-landing-detail-image';
const SOURCE = 'glide-landing-areas', LAYERS = ['glide-landing-fill', 'glide-landing-trim', 'glide-landing-outline'];
const colors: ExpressionSpecification = ['match', ['get', 'tier'], 2, '#53e52d', '#a23bff'];

/** Only a nearby live range may retain completed detail during replacement.
 * Compare against the displayed snapshot, so repeated fixes cannot extend it
 * indefinitely. Manual points and other planning changes invalidate immediately. */
function nearbyRanges(previous: GlideAreas, next: GlideAreas): boolean {
  const a = previous.features.find(f => f.properties?.glideKind === 'ownship')?.properties;
  const b = next.features.find(f => f.properties?.glideKind === 'ownship')?.properties;
  return !!a && !!b && !b.glideIncomplete && a.glideRatio === b.glideRatio
    && nearbyGlideOrigin(a.glideOrigin, b.glideOrigin, a.glideAltitudeFt, b.glideAltitudeFt, b.glideRatio)
    && JSON.stringify(previous.features.filter(f => f.properties?.glideKind !== 'ownship'))
      === JSON.stringify(next.features.filter(f => f.properties?.glideKind !== 'ownship'));
}

export function createLandingLayer(onStatus: (status: LandingStatus) => void): MapLayerModule<LandingInput> & { inspectAt(point: { x: number; y: number }): (() => Promise<LandingSelection | null>) | undefined } {
  const heatLayer = createLandingHeatLayer(HEAT, () => status(lastStatus));
  let map: MapLibreMap | undefined, client: WorkerClient<LandingDisplayWorker> | undefined;
  let input: LandingInput = { enabled: false, segments: [], ranges: emptyAreas(), retry: 0 }, routeKey = '', rangeKey = '', revision = 0, renderedKey: string | undefined;
  let followingGps = false, waitingForCamera = false, heatRevision = 0;
  let detailImage: LandingHeatImage | null = null;
  let running: { revision: number; heatRevision: number } | undefined, queued = false, revalidate = true, lastCheck = -Infinity, refreshAfter = -Infinity;
  let reclip = false;
  let timer: ReturnType<typeof setTimeout> | undefined, stopInventory: (() => void) | undefined;
  let sources = landingSources(undefined, "http://localhost/"), sourceIdentity = "";
  let lastStatus: LandingStatus = { state: 'idle' };
  let statusKey = '', retainedState: LandingStatus['state'] | undefined;
  const status = (next: LandingStatus) => {
    if (next.state !== 'loading') retainedState = undefined;
    lastStatus = next.state === 'loading' && retainedState ? { ...next, state: retainedState } : next;
    const visible = input.enabled && (heatLayer.failed || submission?.failed) ? { ...lastStatus, state: 'error' as const } : lastStatus;
    const key = JSON.stringify(visible);
    if (key !== statusKey) { statusKey = key; onStatus(visible); }
  };
  let submission: ReturnType<typeof createSourceSubmission> | undefined;
  let upload: AbortController | undefined;
  let collection: FeatureCollection = emptyLandings(), collectionRevision = 0, retried = false;
  let displayedRanges = emptyAreas();
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingKey: { key: string; revision: number; status: LandingStatus; ranges: GlideAreas } | undefined;
  const acknowledgeDetail = (key: string) => { renderedKey = `${renderedKey?.split('/')[0] ?? ''}/${key}`; };
  const vectorVisibility = (visible: boolean) => {
    const value = visible ? 'visible' : 'none';
    for (const id of LAYERS) if (map?.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== value) map.setLayoutProperty(id, 'visibility', value);
  };
  const renderCollection = async (data: FeatureCollection, retry = false) => {
    if (retry && collectionRevision !== revision) return false;
    collection = data;
    if (!retry) { collectionRevision = revision; retried = false; pendingKey = undefined; clearTimeout(retryTimer); retryTimer = undefined; }
    if (!data.features.length) vectorVisibility(false);
    const active = submission;
    if (!active) return false;
    upload?.abort();
    const pending = upload = new AbortController();
    const version = active.begin();
    try {
      const accepted = await withAbort(active.submit(version, data), pending.signal);
      if (accepted) {
        vectorVisibility(data.features.length > 0);
        if (retry && pendingKey?.revision === revision) {
          displayedRanges = pendingKey.ranges;
          acknowledgeDetail(pendingKey.key); status(pendingKey.status); pendingKey = undefined;
        }
      }
      return accepted;
    } catch (error) { active.reject(version, error); return false; }
    finally { if (upload === pending) upload = undefined; }
  };
  const clearDetail = () => {
    displayedRanges = emptyAreas(); retainedState = undefined;
    renderedKey = `${renderedKey?.split('/')[0] ?? ''}/`;
    void renderCollection(emptyLandings());
    detailImage = null;
    if (map?.getLayer(RASTER)) map.setLayoutProperty(RASTER, 'visibility', 'none');
  };
  const clearHeat = () => {
    renderedKey = `/${renderedKey?.split('/')[1] ?? ''}`;
    heatLayer.hide();
  };
  const clear = () => { clearDetail(); clearHeat(); };
  const hasTarget = () => input.segments.length > 0 || input.ranges.features.length > 0;
  const cancel = () => {
    revision++; heatRevision++;
    reclip = false;
    if (upload) { submission?.invalidate(); upload.abort(); pendingKey = undefined; acknowledgeDetail(''); }
    const id = running?.revision;
    if (id !== undefined && client) void client.call(worker => worker.cancel(id)).catch(() => {});
  };
  const release = () => { heatLayer.clear(); detailImage = null; client?.dispose(); client = undefined; running = undefined; queued = false; renderedKey = undefined; };
  const query = async () => {
    timer = undefined;
    if (!map || !input.enabled || !hasTarget() || document.hidden) return;
    // Movement can outlast an admission timer. Keep that demand until moveend
    // or idle confirms the camera settled; do not require another gesture.
    if (map.isMoving() && !followingGps) { waitingForCamera = true; return; }
    waitingForCamera = false;
    if (running) { queued = true; return; }
    const job = running = { revision, heatRevision }, bounds = map.getBounds(), zoom = map.getZoom(), ranges = input.ranges;
    const cachedOnly = reclip && !!client && !client.retired;
    reclip = false;
    let more = false;
    const width = bounds.getEast() - bounds.getWest(), height = bounds.getNorth() - bounds.getSouth();
    const discover = map.getZoom() >= 7 && width <= 45 && height <= 25;
    const now = Date.now();
    const check = !cachedOnly && discover && (now < lastCheck || now >= refreshAfter && (revalidate || now - lastCheck >= 5 * 60_000));
    if (displayedRanges.features.length && ['ready', 'partial', 'limited'].includes(lastStatus.state)) retainedState = lastStatus.state;
    status({ ...lastStatus, state: discover ? 'loading' : 'zoom' });
    try {
      if (!client || client.retired) {
        client = new WorkerClient<LandingDisplayWorker>(new Worker(new URL('./landing.worker.ts', import.meta.url), { type: 'module' }), 'Landing areas unavailable');
        heatLayer.clear(); renderedKey = undefined;
      }
      const result = await client.call(worker => worker.query({ id: job.revision,
        sources, manifestUrl: new URL(`${chartRoot()}/glide/manifest.json`, location.href).href,
        bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], segments: input.segments, ranges, zoom,
        discover, cachedOnly, heatTiles: heatLayer.keys(), revalidate: check, ...(renderedKey === undefined ? {} : { renderedKey }),
      }));
      if (!map || job.heatRevision !== heatRevision) return;
      // Admission is not completion: canceled refreshes remain pending. Failed
      // refreshes retry on later demand after a cooldown, never a polling loop.
      if (result.refreshed) { revalidate = false; lastCheck = Date.now(); refreshAfter = -Infinity; }
      else if (check) { revalidate = true; refreshAfter = Date.now() + 60_000; }
      more = result.more;
      const [heatKey = '', detailKey = ''] = result.renderKey.split('/');
      if (lastStatus.sourceKey && result.status.sourceKey && lastStatus.sourceKey !== result.status.sourceKey) clearDetail();
      if (result.heat !== undefined) {
        heatLayer.set(result.heat ?? []);
        // Do not retain uploaded arrays through a slower vector-source receipt.
        delete result.heat;
      }
      renderedKey = `${heatKey}/${renderedKey?.split('/')[1] ?? ''}`;
      // A range update only invalidates detail. Ready route imagery and its
      // acknowledgment remain useful while the latest range is being prepared.
      if (job.revision !== revision) return;
      if (result.detailPending) { status(result.status); return; }
      const submitted = result.collection ? renderCollection(result.collection) : undefined;
      // Retain the receipt before awaiting MapLibre: an error event can schedule
      // a successful retry while the original upload promise is still pending.
      const receipt = pendingKey = { key: detailKey, revision, status: result.status, ranges };
      if (result.raster !== undefined) {
        detailImage = result.raster;
        if (detailImage) {
          const [west, south, east, north] = detailImage.bounds;
          const pixels = new ImageData(detailImage.rgba as Uint8ClampedArray<ArrayBuffer>, detailImage.width, detailImage.height);
          map.getSource<ImageSource>(RASTER)?.updateImage({ image: pixels,
            coordinates: [[west, north], [east, north], [east, south], [west, south]] });
        }
        map.setLayoutProperty(RASTER, 'visibility', detailImage?.shadedCells ? 'visible' : 'none');
      }
      const accepted = submitted ? await submitted : !submission?.failed;
      if (!map || job.revision !== revision) return;
      if (accepted) { displayedRanges = ranges; acknowledgeDetail(detailKey); status(result.status); pendingKey = undefined; }
      else if (pendingKey === receipt) {
        status({ ...result.status, state: 'error' });
      }
    } catch {
      more = false;
      if (map && job.revision === revision) status({ ...lastStatus, state: 'error' });
    } finally {
      if (running === job) {
        running = undefined;
        if (queued || more && job.heatRevision === heatRevision) {
          queued = false; schedule(reclip || more && job.heatRevision === heatRevision);
        }
      }
    }
  };
  const schedule = (continuation = false) => {
    if (!map) return;
    if (!input.enabled || !hasTarget()) {
      waitingForCamera = false;
      clearTimeout(timer); timer = undefined;
      clear(); release(); status({ state: input.enabled ? 'route' : 'idle' }); return;
    }
    if (document.hidden) return;
    if (running) { queued = true; return; }
    // Debounce new camera demand once; completed batches yield to the event
    // loop, then continue immediately. No polling when complete or hidden.
    if (timer === undefined) timer = setTimeout(() => { void query(); }, continuation ? 0 : 150);
  };
  const moving = (event: { type: string; gpsCamera?: boolean }) => {
    followingGps = event.gpsCamera === true;
    if (followingGps) return;
    waitingForCamera = true;
    clearTimeout(timer); timer = undefined; queued = false; cancel();
  };
  const moved = () => {
    followingGps = false; heatLayer.retry();
    if (submission?.failed && retryTimer === undefined) void renderCollection(collection, true);
    schedule();
  };
  const idle = () => { if (waitingForCamera && map && !map.isMoving()) schedule(); };
  const resized = () => { heatLayer.retry(); schedule(); };
  const visibility = () => {
    if (document.hidden) { heatLayer.pause(); moving({ type: 'visibilitychange' }); }
    else { heatLayer.retry(); schedule(); }
  };
  const recover = () => { heatLayer.retry(); revalidate = true; refreshAfter = -Infinity; cancel(); schedule(); };
  return {
    id: 'glide-landings', slot: 'weather',
    inspectAt(point) {
      if (!map || !client || !input.enabled || !hasTarget()) return;
      const coordinate = map.unproject([point.x, point.y]);
      if (detailImage) {
        const [w, s, e, n] = detailImage.bounds, nw = project([w, n]), se = project([e, s]);
        const local = project([coordinate.lng, coordinate.lat]); local[0] += Math.round((nw[0] + se[0]) / 2 - local[0]);
        const x = Math.floor((local[0] - nw[0]) / (se[0] - nw[0]) * detailImage.width);
        const y = Math.floor((local[1] - nw[1]) / (se[1] - nw[1]) * detailImage.height);
        if (x < 0 || y < 0 || x >= detailImage.width || y >= detailImage.height || !detailImage.rgba[(y * detailImage.width + x) * 4 + 3]) return;
      } else if (!map.queryRenderedFeatures([point.x, point.y], { layers: [LAYERS[0]!] }).length) return;
      const active = client, sourceKey = lastStatus.sourceKey;
      return async () => {
        // A menu pins the geographic point, not the range generation at opening.
        // Validate against current accepted detail when the user chooses Inspect.
        if (active !== client || !input.enabled || sourceKey !== lastStatus.sourceKey || !renderedKey?.split('/')[1]) return null;
        const current = revision;
        let site: LandingSelection | null;
        try { site = await active.call(worker => worker.inspect([coordinate.lng, coordinate.lat] as Point)); }
        catch (error) {
          // Teardown or newer demand can reject a still-pending worker call.
          if (active !== client || current !== revision) return null;
          throw error;
        }
        return active === client && current === revision && site?.sourceKey === sourceKey ? site : null;
      };
    },
    mount(target) {
      map = target;
      map.addSource(RASTER, { type: 'image', coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] });
      // MapLibre simplifies geometry at each tile zoom; close views retain the original boundaries.
      map.addSource(SOURCE, { type: 'geojson', data: emptyLandings(), maxzoom: 16, tolerance: 0.75,
        attribution: 'Landing candidates: USGS, USDA Forest Service, FAA, <a href="https://docs.overturemaps.org/attribution/">Overture Maps</a>; <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>' });
      const before = map.getLayer('glide-outline-trim') ? 'glide-outline-trim'
        : map.getLayer(WEATHER_LAYER_ANCHOR) ? WEATHER_LAYER_ANCHOR : undefined;
      map.addLayer(heatLayer.layer, before);
      map.addLayer({ id: RASTER, type: 'raster', source: RASTER, layout: { visibility: 'none' },
        paint: { 'raster-opacity': 1, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } }, before);
      map.addLayer({ id: LAYERS[0]!, type: 'fill', source: SOURCE,
        paint: { 'fill-color': colors, 'fill-opacity': 0.62, 'fill-antialias': false } }, before);
      map.addLayer({ id: LAYERS[1]!, type: 'line', source: SOURCE,
        paint: { 'line-color': '#242333', 'line-width': 1.5, 'line-opacity': 0.75 } }, before);
      map.addLayer({ id: LAYERS[2]!, type: 'line', source: SOURCE,
        paint: { 'line-color': colors, 'line-width': 0.75 } }, before);
      submission = createSourceSubmission(map, SOURCE, () => {
        // A source error can precede setData settlement. Do not let that failed
        // vector upload hold the entire progressive heat job open.
        upload?.abort();
        if (!pendingKey && renderedKey !== undefined) pendingKey = { key: renderedKey.split('/')[1] ?? '', revision, status: lastStatus, ranges: displayedRanges };
        acknowledgeDetail(''); vectorVisibility(false);
        if (input.enabled) status({ ...lastStatus, state: 'error' });
        if (!retried && collectionRevision === revision) {
          retried = true;
          retryTimer = setTimeout(() => { retryTimer = undefined; void renderCollection(collection, true); }, 100);
        }
      });
      map.on('movestart', moving); map.on('moveend', moved); map.on('resize', resized); map.on('idle', idle);
      window.addEventListener('online', recover); document.addEventListener('visibilitychange', visibility);
      stopInventory = observeOfflineInventory(recover);
      schedule();
    },
    update(next) {
      const nextRoute = JSON.stringify(next.segments), nextRanges = JSON.stringify(next.ranges);
      const routeChanged = nextRoute !== routeKey, rangeChanged = nextRanges !== rangeKey, toggle = next.enabled !== input.enabled;
      const retry = next.retry !== input.retry;
      let sourceChanged = false;
      if (next.catalog !== input.catalog) {
        const nextSources = landingSources(next.catalog, globalThis.location?.href ?? 'http://localhost/');
        const key = nextSources ? jsonIdentity(nextSources) : '';
        sourceChanged = key !== sourceIdentity; sourceIdentity = key; sources = nextSources;
      }
      input = next; routeKey = nextRoute; rangeKey = nextRanges;
      if (!routeChanged && !rangeChanged && !toggle && !retry && !sourceChanged) return;
      // Moving ranges invalidate publication, but let shared file acquisition finish.
      // The queued query clips those cached records to the latest range. Removing
      // all ranges, manual route changes and teardown still cancel obsolete demand.
      if (sourceChanged || routeChanged || toggle || retry || !next.ranges.features.length) cancel();
      else { revision++; reclip = true; }
      if (sourceChanged || rangeChanged || toggle) {
        if (!sourceChanged && !routeChanged && !toggle && !retry && nearbyRanges(displayedRanges, next.ranges)) {
          // Replace completed data directly. The worker's cached presentation
          // pass supplies the exact new clip; no empty GPU/source upload first.
          retainedState = ['ready', 'partial', 'limited'].includes(lastStatus.state) ? lastStatus.state : undefined;
          submission?.invalidate(); upload?.abort(); pendingKey = undefined;
          clearTimeout(retryTimer); retryTimer = undefined; acknowledgeDetail('');
        } else clearDetail();
      }
      if (sourceChanged || routeChanged || toggle) clearHeat();
      if (sourceChanged) heatLayer.clear();
      if (retry) heatLayer.retry();
      if (retry || sourceChanged) { revalidate = true; refreshAfter = -Infinity; }
      if (sourceChanged && lastStatus.sourceKey) status({ state: 'loading', sourceKey: `pending:${sourceIdentity}` });
      schedule(reclip);
    },
    unmount() {
      clearTimeout(retryTimer); retryTimer = undefined;
      submission?.destroy(); submission = undefined; pendingKey = undefined; collection = emptyLandings();
      upload?.abort(); upload = undefined;
      cancel(); clearTimeout(timer); timer = undefined; release();
      stopInventory?.(); stopInventory = undefined;
      window.removeEventListener('online', recover); document.removeEventListener('visibilitychange', visibility);
      if (map) {
        map.off('movestart', moving); map.off('moveend', moved); map.off('resize', resized); map.off('idle', idle);
        removeLayerResources(map, [...LAYERS].reverse().concat(RASTER, HEAT), [SOURCE, RASTER]);
      }
      followingGps = waitingForCamera = false; map = undefined; status({ state: 'idle' });
    },
  };
}
