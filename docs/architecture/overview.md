# Architecture

[Documentation](../README.md) / Architecture

ZLayer is a static TypeScript PWA with a shared weather and NOTAM info server.
Browsers read versioned files over HTTPS; local user state lives in browser storage.
The server stores disposable weather responses and prepared numeric grids, plus
durable FAA NMS and graphical TFR snapshots with separate request-admission state.
It has no account service or per-user backend.

```text
FAA sources ──► faa-downloader ────► dated static files ──► charts.tedyin.com ──► PWA
AWC reports / advisories ────────────────────► TypeScript info server ──────────┘
AWC/WPC analysis / forecast GeoJSON ─────────► TypeScript info server ──────────┘
NOAA IFI on NOMADS ──────────────────────────► TypeScript info server ──────────┘
NOAA HRRR on Google Cloud / AWS ─────────────► TypeScript info server ──────────┘
FAA NMS ────────────────────────────────────► TypeScript info server ──────────┘
FAA graphical TFR index / XML ───────────────► TypeScript info server ──────────┘
NOAA radar / storm motion ───────────────────► TypeScript info server ──────────┘
USGS 3DEP / FAA Daily DOF ──► packaged static feed ──► terrain / obstruction workers ┘
Terrarium elevation tiles ───────────────────► terrain fallback worker ─────────────┘
Device Geolocation API ──────────────────────► shared GPS source ─► map / AHRS ──────┘
X-Plane XGPS/XATT or Loupe GDL90 ─► bridge ─► shared GPS source ─► map / AHRS
Device Motion API ──────────────────────────► experimental AHRS toolbox ────────────┘
```

## Contents

- [Responsibilities](#responsibilities)
- [Layer plugins](#layer-plugins)
- [Data layout](#data-layout)
- [Map rendering stack](#map-rendering-stack)
- [Offline model](#offline-model)
- [Performance rules](#performance-rules)

## Responsibilities

### Publishers

- `faa-downloader` builds chart MBTiles, normalized navigation GeoJSON, airway JSON, the
  complete d-TPP catalog, and combined electronic paper TPPs. Optional exports include
  preferred/TEC routes, terminal/approach geometry, route history and magnetic-model
  coefficients. Feed-wide terrain and obstruction products have independent versions.
- The info server publishes normalized weather snapshots, prepared forecast/radar
  products and local NOTAM/TFR datasets. The [data layout](#data-layout) describes
  the server/client boundary; the [server guide](../../tools/info-server/README.md#source-and-cache-contract)
  defines acquisition, preparation and publication rules.
- Publishers validate schemas, bounds, cycles, checksums, and source freshness once
  for all clients.

### Client

- React owns controls, search, route editing, and details; shareable URL state is planned.
- A small imperative runtime owns one MapLibre/WebGL instance. React publishes
  committed feature inputs to observable stores through `workspace/use-workspace-inputs.ts`;
  map adapters subscribe to their feature's inputs. Workspace notification assembly
  lives in `workspace/notifications.ts`. `MapRuntime.setContributions` reconciles map contributions
  on that same map, with independent loading and cancellation. Focus and route
  fitting remain explicit commands. Map construction registers resources in a
  core cleanup scope as they are acquired. Failed setup and normal shutdown share
  that scope, releasing pending contributions, camera-save listeners, layers and
  the map even if another cleanup fails. WebGL loss detaches adapters before the
  style is saved for restoration; they remount on the same map when its style is
  ready. See [map contribution lifecycle](layer-plugins.md#map-contribution-lifecycle).
- A product catalog maps stable IDs to raster/vector/GeoJSON assets and styles.
- Runtime guards reject malformed catalogs, navigation collections, and weather
  documents at the network boundary.
- Workers open only the visible chart base/overlay's spatial/zoom MBTiles needed by visible
  tiles. Prestitched packages use one MapLibre layer per family; legacy feeds retain
  viewport-gated sheet layers.
- File downloads share core scheduling, bounded streaming/storage and SHA-256
  verification; product adapters own format validation and demand. The service worker precaches the shell,
  caches requested metadata, and downloads each
  newly viewed MBTiles package once. A reusable SQLite worker extracts small packages
  into a bounded whole-package memory cache; legacy byte ranges stay local as well.

`WorkspaceReadContext` keeps the browsing catalog, committed regional bundles and
one national routing catalog explicit. It does not merge different saved regions'
navigation editions into a `CatalogResponse` or attach hidden metadata to one.
Within a browsing or saved catalog, raster publication dates may precede the
navigation/TPP cycle while their 56-day interval covers it; the
[feed contract](../data/chart-feed.md#date-discovery-and-selection) preserves each
source date and URL. Its combined chart list is only
for display controls; readers resolve an exact source catalog through the context.
Startup resolves committed metadata first, then checks saved-file health in the
background. Missing bytes cannot change edition ownership.

Immutable reference loaders use `ResourceCache` for in-flight coalescing, bounded
retention and retry after failure. Durable JSON reads choose one policy:
`cache-first`, `network-first` with a validated fallback, `network-only` for a
required refresh, or `cache-only` for legacy saved references. Required persistence
and pinning the validated response are independent of that read policy. NavData caches raw exports before deriving
coverage views. Route planning and recommendations share resource loading and reuse
resolvers for identical inputs while preserving their distinct product/retry policies.
`WorkerClient` owns RPC deadlines, error/messageerror handling and termination for
package decoding, legacy SQLite, route history, terrain and obstructions. A failed shared initialization
drains healthy calls; a crash settles all calls and permits fresh reader-pool retries.

## Layer plugins

A layer is a whole workspace feature: its data, behavior, presentation, and lifecycle.
Its presentation can be map imagery, weather circles and airport details, or a sliding
procedure panel. A MapLibre style layer is only a rendering primitive within a product.

Source is grouped by product under `src/layers/`: `charts/`, `metar-taf/`,
`weather-awc/`, `plates/`, `notams/`, `navdata/`, `routes/`, `glide/`, `terrain/`,
`obstructions/`, `ownship/`, `ahrs/`, and `ruler/`. Each folder
exposes internal entry points; these are still evolving, not a stable framework API.
Map adapters and the chart service-worker adapter have separate entry points so the
PDF viewer and map runtime remain lazy-loaded. `core/` holds reusable request, storage,
lifecycle, typed plugin discovery/connections, GPS acquisition, map primitives and
[shared UI](../features/shared-ui.md#shared-controls), with no imports from application modules. `workspace/`
owns catalog/read-context coordination, plugin registration, map runtime and camera,
gestures, composed preferences, selection/source retention, startup readiness policy,
and the cross-feature details panel. `offline/` owns
region lifecycle and persistence compatibility; `shell/` holds workspace controls
and layout. Route history's client,
store, worker and draft conversion live together in `layers/routes/history/`.

Import checks run with the type checks to enforce those boundaries and preserve lazy
renderers, data-only entries and workers without UI dependencies. Compatibility code
is only reachable through its designated offline persistence entry points.

Map contributions share one WebGL map. METAR owns visible demand, cached observations,
and timed refresh. Plates owns its selection and lazy viewer panel, plus an optional
georeferenced IAP map overlay. The viewer and overlay have independent lifecycles.
React observes product snapshots through `useLayerSnapshot` and sends actions.

The workspace creates one `core/gps/service.ts` instance and injects it into Ownship
and AHRS independently. Each feature leases GPS for its own active use; neither
plugin requires the other. Core owns the selected input and normalized fixes.
Device GPS uses one browser watch. The optional X-Plane input uses one local
WebSocket. AHRS reads simulator instruments directly and keeps simulated
observations out of device sensor fusion. See the
[shared GPS service contract](layer-plugins.md#shared-gps-service).

See [Layer plugins](layer-plugins.md) for the implemented boundaries, registration
points and responsibilities. Packaging products separately remains a design question.

## Data layout

```text
charts/cycles.json                # available edition dates
charts/terrain/manifest.json      # feed-wide, versioned elevation packages
charts/obstacles/manifest.json    # feed-wide FAA Daily DOF dataset
charts/airspace/manifest.json     # feed-wide FAA B/C/D and SUA volumes
charts/glide/manifest.json        # optional prepared off-airport candidate areas
charts/<cycle>/
├── *.pdf
├── mbtiles/
│   ├── <kind>-z<zoom>-r<depth>-<x>-<y>-<sha256>.mbtiles
│   └── manifest.json
├── nav/
│   ├── <manifest-listed hashed products>
│   └── manifest.json
├── cs/
│   └── catalog.json
└── tpp/
    ├── catalog.<sha256>.json
    └── manifest.json
```

All default weather requests use the same-origin TypeScript info server. It
preserves source-check times and rejects expired live responses; user state and
browser offline storage remain independent. The [AWC Weather plugin](../../src/layers/weather-awc/README.md)
reads normalized snapshots and [prepared numeric grids](../../src/layers/weather-awc/grids/README.md).
Source acquisition, catalog validation, advisory normalization, GRIB decoding,
projection and wind rotation run on the server, with numeric preparation in
bounded Node workers using TypeScript. The browser caches compact artifacts
through core; its worker validates native bands and interpolates selected wind
altitudes for rendering and point extraction. HRRR uses Google with a qualified
NOAA AWS fallback for incomplete source publications; IFI uses NOMADS.
Model run, source check and forecast-valid times remain independent of advisories.
One bounded disk cache shares source responses and processed forecasts across
viewers. Background updates prepare complete native generations before replacing
their catalogs. HTTP forecast reads only serve saved output; report/advisory
queries share their own cached acquisition. The
[weather guide](../../tools/info-server/weather.md) describes update and storage limits.

[FAA NMS collection](../../src/layers/notams/collection.md#info-server-integration)
runs optionally in that same info server process and exposes read-only `/info-server/api/notams/` routes.
Its credentials, request admission and durable dataset/quota state are owned by a
separate NMS module, outside weather cache eviction and release cache swaps.
The graphical TFR collector runs independently of NMS enablement and credentials.
Airport/TFR queries read local snapshots without contacting FAA; both collectors
retain durable admission history. The NOTAM guide describes the contract and
staging evidence; the [roadmap](../product/roadmap.md#airport-and-procedure-notams)
tracks rollout status and remaining deployment qualification.

Per-sheet MBTiles, receipts, and work files stay in the publisher's local
`dist/mbtiles/<cycle>/` cache alongside `dist/zips/`, outside the publishable `charts/`
tree. The client reads all chart bounds and content identities from the publisher's chart
manifest for a selected dated folder, then validates the navigation and procedure
manifests. Adding sheets to that manifest needs no client-side region list or rebuild.
The root `cycles.json` supplies available dates; Latest mode selects the newest
supported date with usable chart metadata, while explicit date choices stay pinned.
Every dated manifest is validated against that requested cycle.

## Map rendering stack

1. Continuous Esri World Imagery satellite/aerial basemap, or a configured replacement
2. Exclusive VFR sectional / IFR low / IFR high chart base, then an optional terminal-area or
   flyway overlay requiring the sectional base (coverage-limited, whole-file cached)
3. Optional georeferenced IAP image
4. Route-corridor terrain fill and contours, or viewport elevation shading
5. AWC forecast grids/advisories/wind barbs, then radar, then WPC surface vectors and labels, below the fixed weather anchor
6. TFR and temporary NOTAM area fills/outlines
7. Route lines, then ruler and navaid-identification connections
8. Ordinary FAA airport/NAVAID/VFR/fix symbols, inspected points, METAR airport
   circles and route waypoint circles, ordered by product slot
9. Foreground terrain labels, obstruction/context-fix symbols, route labels/hold
   arrows and navaid-identification/NOTAM labels and markers
10. The selected entity's symbols while its details panel is unstowed
11. Optional GPS aircraft, accuracy and projection

The map host mounts charts, plates, terrain, navigation, weather, route, annotation and ownship slots in
order. Fixed anchors keep imagery and weather below reference content. After every
reconciliation, the host orders declared area geometry, lines, ordinary symbols,
foreground labels/context markers, selected symbols, then ownship. Registration
order resolves ties within a band; asynchronous imports never decide priority.
Area shading is never painted over airport weather dots or route strokes, and
reference lines cannot run over point symbols. Products recreating style layers use their
band's host-owned insertion anchor to preserve order between reconciliations.
Selection uses the original product's source, styling, zoom/filter rules and visibility;
it cannot restore a disabled or failed source. Selected icons bypass symbol collisions,
and their hit targets follow the same drawing order. This keeps a chosen navaid above
a nearby airport's weather circle without raising every navaid. Stowing releases focus.

The crosshair and its one identifier are a non-colliding HTML overlay above the map
canvas, below shell panels and controls. Its open center leaves the native symbol
visible; the crosshair passes pointer events through, while its label retains selection.
Duplicate native names leave placement and hit testing as well as painting, so an
invisible label cannot steal another entity's click. Point clicks follow rendered
order before area inspection; route drag hit regions and ruler grips retain their
separate gesture ownership. The [UI stacking contract](../features/shared-ui.md#layout-contract)
keeps nearby choices and open map menus above panels, with app menus and modal
dialogs above the isolated map workspace.
Airways and SID/STARs appear through resolved route
geometry; there is no standalone national airway layer. [Radar observations and recent history](../../src/layers/weather-awc/radar/README.md)
and [PIREPs/AIREPs](../../src/layers/weather-awc/pireps/README.md) use the weather slot.
Satellite observations remain planned. [WPC analysis and Progs](../../src/layers/weather-awc/progs/README.md)
use the same weather slot and prepared server delivery.

Map contributions use fixed slots and namespaced IDs. Toggling one layer never
rebuilds the map or changes unrelated ordering. An absent chart tile means “outside published
coverage,” not a basemap or network failure; chart selection never limits panning.

## Offline model

Today, spatial/zoom chart packages and opened procedure books are cached on demand.
The package index also declares named regions with all intersecting chart files at
all zooms. The region planner deduplicates shared files, totals download bytes, and
requires every exact content identity for completeness. Publisher regions default
to FAA chart footprints. **Settings** instead selects U.S. state/territory
envelopes against that same archive grid, always including published VFR/IFR low/high, navigation
and all applicable whole plate/supplement books, individual-only plates and published
terrain packages at supported DEM detail levels, with sizes, progress, pause/resume, retry,
and removal. On-demand browsing and regional downloads share verified whole files:
small files live in Cache Storage, while large files stream into origin-private
file storage with small Cache Storage receipts. IndexedDB holds catalog/selection
records, not duplicate chart or PDF blobs. StorageManager reports quota
and persistence, and Web Locks coordinate windows. Viewed basemap tiles use a separate,
bounded one-day temporary cache and never count toward saved regions;
weather remains time-stamped and visibly stale. Obstruction data and
legacy off-airport landing files are cached on demand and excluded from regional
completeness. The glide-packages feed instead supplies numeric overviews and exact
detail blocks in shared immutable archives, included in new regional selections
and pinned with their catalog snapshot. See
[offline storage](../features/offline-storage.md) for guarantees, limits, and release checks.
Committed regional snapshots retain their edition online and offline; staged updates
activate only after verification. Settings groups editions by publisher/region;
**Update to latest** discovers the current effective cycle independently of browsing
and atomically replaces older records after the new snapshot verifies. File caches
stay shared; old unreferenced bytes expire through ordinary cleanup. Route drafts,
camera and workspace presentation
persist separately in localStorage; see [persistence contracts](../data/contracts.md#workspace-persistence).
Optional AHRS recordings use bounded IndexedDB chunks in the same offline database.
Settings offers a [full local reset](../features/offline-storage.md#full-local-reset) of app data
across open windows, with recovery if deletion is interrupted.
Route-corridor downloads and automatic cycle migration remain future work.

## Performance rules

- Cached shell/catalog state renders before background revalidation.
- National point files are fetched lazily, validated, then bounded to configured chart
  coverage; no full TPP book or offline package is scanned on startup.
- Navigation GeoJSON uses zoom/density rules. Future dense weather products should
  use bounded GeoJSON or vector tiles; raster animation must stay bounded.
- FAA chart rasters use 2× viewport sampling; WebGL downsamples the next deeper static
  tile level for clean linework on high-density displays. Chart visibility has no
  lower zoom cutoff. The MBTiles reader discovers both native zoom limits once per
  archive. It shrinks intersecting tiles below the minimum or crops/rescales a parent
  above the maximum (for older manifests with incorrect limits). Native missing tiles
  remain transparent; they must not be filled with tiles from another level.
- Obsolete reads and renders are cancelled.
- MapLibre, PDF.js and worker decoders load through separate entries. Settings code
  is bundled with the shell; its content mounts on first open and stays mounted so
  downloads survive closing the dialog.
- Source failure degrades one product, never the complete workspace. Optional runtime
  cache failures fall back to the network; verified chart storage, shell installation
  and explicit offline saves still require successful persistence.

### Chart I/O invariant

The network and persistent-storage cache unit is one `.mbtiles` file; the rendering
unit is one raster tile. Visible chart bases/overlays select only the spatial/zoom
packages they need. Named offline regions group those same files, not duplicate
large per-region archives. Low-zoom views request coarse mosaic files, not every
sheet's detail levels.

The service worker coalesces simultaneous first reads into one complete download,
verifies published SHA-256 and length, then publishes one immutable whole-file entry.
Small files use complete Cache Storage responses; large files use origin-private
file storage and a Cache Storage receipt. The [storage contract](../features/offline-storage.md#stored-files)
defines bounded writes, receipt publication, removal and reader lifetimes.
Chart layers wait for worker control so initial reads cannot bypass this path.
Core's [file-transfer framework](layer-plugins.md#file-downloads) bounds downloads,
streaming and cleanup across product adapters in each execution context; cached
files bypass the download queue.

Small packages use one reusable SQLite decoder and a bounded whole-package memory
pool. Legacy sheets use bounded paged readers, but all HEAD/Range requests are
answered by slicing a verified local file. Reader or memory-pool eviction reopens
from verified local storage, not the origin. Whole-package extraction is not persistent
per-tile caching; copies protect cached tile bytes from MapLibre's transfers.
See [chart-feed identity and caching](../data/chart-feed.md#identity-and-caching) for package
limits, pool sizes and transport details.

Discard queued reader opens when all requesting tiles become obsolete. Once a file
transfer starts, let it finish caching: cancelling one tile must not abort a shared
download. Hidden families must not initiate new reads. Legacy sheets additionally
need viewport-bounds gating, including wrapped antimeridian views, because low-zoom
tile bounds can intersect many large sheets.

Do not turn rendered tiles or SQLite pages into independent origin fetches. Request
fan-out against the same MBTiles file has caused substantially slower chart rendering.
Any exception requires a measured benchmark and an explicit architecture change.
