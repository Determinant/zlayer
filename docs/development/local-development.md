# Local development

[Documentation](../README.md) / Development

The root package owns the PWA and `tools/info-server/`, a Node 24 TypeScript
weather and NOTAM service. Only `packages/contracts` and `packages/domain` are npm workspaces.
Vite's local forwarding rules live in `tools/dev-proxy.ts`.

## Contents

- [Run and configure](#run-and-configure)
- [X-Plane 11 bridge](#x-plane-11-bridge)
- [Data and proxies](#data-and-proxies)
- [Compatibility traps](#compatibility-traps)
- [Verification](#verification)
- [Maintaining test coverage](#maintaining-test-coverage)

## Run and configure

Use Node.js 24 or newer. `npm ci` installs the committed lockfile; use `npm install`
when intentionally changing dependencies.

```bash
npm ci
npm run dev
npm run verify
```

Run from the repository root. Vite reads `.env` and `.env.local` there; see
[.env.example](../../.env.example). Vite listens on port 4173 with strict port selection.
`npm run build` writes static `dist/`.

```bash
VITE_ZLAYERS_CHART_REVISION=2026-09-03 npm run dev
VITE_ZLAYERS_CHART_ROOT=https://example.test/charts npm run dev
```

Development proxies `/chart-data` to `https://charts.tedyin.com/charts` by default.
The hosted app at [zlayer.fly](https://zlayer.fly/) sets `VITE_ZLAYERS_CHART_ROOT=/chart-data`
to serve the same files on its own origin. Production builds that omit this setting
use the chart origin directly and require CORS. Blank or `latest`
`VITE_ZLAYERS_CHART_REVISION` discovers dates from that root's `cycles.json` and defaults
to the latest supported release. An explicit date sets the initial preference; the
FAA data cycle menu under Settings → General can pin any published or saved edition
and return to Default · Latest. Visible online windows recheck on return, reconnect
and every five minutes; no client date list or rebuild is needed. Publication layout, manifest fallback
and cache identity rules belong in the [chart-feed contract](../data/chart-feed.md).

On first launch, the camera centers KPAO at zoom 9, independently of feed ordering;
after that, center, zoom, bearing and pitch are restored, including when refresh
interrupts camera movement. Panel visibility, selected airport/tab, recommendations
and the plate reader also resume; see the [workspace persistence contract](../data/contracts.md#workspace-persistence).
Chart bases, overlays, fix display, FAA/METAR switches, terrain visibility/scope/altitude mode,
obstruction visibility and GPS
visibility restore from each plugin’s `zlayer-plugin:<id>:preferences` record
(localStorage schema version 2) before map creation, including offline. The former
`zlayers-map-preferences-v1` record migrates into those scopes on read. Historical
`VITE_ZLAYERS_*` environment names remain supported.
Invalid preference fields default independently; unavailable chart choices fall back
without overwriting the saved choice, and denied storage leaves session controls usable.
These preferences are per origin, not cookies or cross-device sync. Legacy terminal/
flyway choices become sectional plus that overlay; base-map-only stays off.
See [layer plugins](../architecture/layer-plugins.md) and [fix display](../../src/layers/navdata/fix-display.md) for display rules.
Route drafts use `zlayer-plugin:routes:draft` with version 2 entry records, migrating
the former `zlayer-route-draft-v1` slot and preserving
entry IDs and exact feature pins; see [route persistence](../../src/layers/routes/README.md#persistence-and-compatibility).

## X-Plane 11 bridge

Start a flight and run one [bridge](../../tools/xplane-bridge.ts) on the simulator
computer. Stop the previous bridge with Ctrl+C before switching inputs.

| Simulator output | Command | UDP input |
| --- | --- | --- |
| Built-in mapping apps, single destination | `npm run bridge` | XGPS and optional XATT at `127.0.0.1:49002` |
| Built-in mapping apps, broadcast | `npm run bridge -- --broadcast` | XGPS and optional XATT on all IPv4 interfaces at port `49002`. Use a trusted network. |
| Loupe Flightdeck plugin | `npm run bridge -- --gdl90` | GDL90 at `127.0.0.1:4000`, discovery sent to `127.0.0.1:63093` |

For built-in XGPS, open **Settings → Network → iPhone, iPad and External Apps →
Other mapping apps**. Choose **Transmit to a single mapping app** with the
destination above or **Broadcast to all mapping apps**. These modes forward
each datagram unchanged. Neither requires changing X-Plane's UDP API ports.

On Linux, [XP11's `--disable_networking` workaround](https://www.x-plane.com/kb/fixing-x-plane-11-getting-stuck-on-will-init-net-on-linux/)
disables built-in mapping output. With Loupe installed, keep the workaround
and use `--gdl90`. While a local WebSocket client is connected, the bridge
sends a [ForeFlight discovery message](https://www.foreflight.com/connect/spec/)
to the plugin every five seconds. Loupe remembers one destination, so running
another receiver at the same time can interrupt updates.

The [Loupe adapter](../../tools/loupe-gdl90.ts) checks each frame's checksum
and combines the plugin's valid heartbeat, ownship, geometric altitude and
MSL-capable ID into one XGPS report. It separately forwards each verified
[ForeFlight AHRS](https://www.foreflight.com/connect/spec/) message as a
12-byte body beginning with `65 01` in hex. Traffic is ignored. This mode
supports Loupe's simulator output only. Restart the bridge after updating
its code. Use a Loupe build that converts X-Plane TAS from m/s to knots.
Older builds put m/s into the knots field and cannot be distinguished on the wire.

On the same computer, open ZLayer and choose **Settings → General → Advanced →
Position source → X-Plane (localhost)**. Turn **GPS aircraft** on for the map or
open [AHRS](../../src/layers/ahrs/README.md#simulator-instruments) for direct
instruments. Allow local network access if prompted. Look for **SIM** in
the header and check the
[GPS panel](../../src/layers/ownship/README.md#x-plane-position) for the first fix.
Switch back to **Device GPS** when finished. The choice persists across reloads.

All modes deliver binary WebSocket messages on `ws://127.0.0.1:49002` over
loopback. Allowed browser origins are `http://localhost:4173`,
`http://127.0.0.1:4173` and `https://zlayer.fly`. The hosted app needs a build
with the source selector and a browser that permits local WebSocket connections.
If the bridge reports UDP input but the app is waiting, inspect the packets in
another terminal for `XGPS` lines. Stop with Ctrl+C.

```bash
node -e "new WebSocket('ws://127.0.0.1:49002').onmessage = async e => console.log(e.data.size === 12 ? Buffer.from(await e.data.arrayBuffer()).toString('hex') : await e.data.text())"
```

## Data and proxies

The app consumes normalized `nav/`, `tpp/` and `cs/` metadata and published chart/PDF
files, never raw FAA source ZIPs. No local publisher path or credential enters the bundle.
All chart reads use the [whole-file I/O invariant](../architecture/overview.md#chart-io-invariant);
chart layers wait for service-worker control before requesting archives. Custom feed
roots must follow the same cache and CORS contract.

For preparation failures and retry behavior, see
[chart-cache startup and recovery](../../src/layers/charts/README.md#startup-and-recovery).

With blank weather URL settings, Vite forwards `/info-server/`
to `https://zlayer.fly`, preserving paths and queries. Local development shares
the backend's prepared data through the public API; it starts no local backend or
separate source cache.

To test [station history](../../tools/info-server/weather.md#station-history)
before deploying the endpoint, set `ZLAYER_DEV_LOCAL_HISTORY=1` in
`.env.development.local`. On the first history request Vite runs the local
info server handler with background updates disabled. History queries can
contact AWC and save reports in `.cache/dev-history/`. Other requests still
use the shared server. Restart Vite after backend edits. Remove this flag
to use the deployed endpoint again. Explicit `INFO_API_ORIGIN` or
`WEATHER_API_ORIGIN` takes precedence.

To work on the [info backend](../../tools/info-server/README.md), run
`npm run info:serve` in one terminal and
`INFO_API_ORIGIN=http://127.0.0.1:8787 npm run dev` in another. This explicit local
backend uses `.cache/weather/` and must prepare its own data. This also sends
Progs through that backend; `/info-server/api/weather/progs/{analysis,forecast}.json`
serves only its prepared WPC snapshots. Check `healthz.progs` before using a newly
started backend. `VITE_ZLAYERS_PROGS_FEED_URL` can select an archived directory of
validated surface snapshots; it defaults to `/info-server/api/weather/progs/`. Radar also uses
this backend: `/info-server/api/weather/radar/latest.json` and immutable scan files. Inspect
`healthz.radar` for readiness and unavailable stations.
`VITE_ZLAYERS_RADAR_FEED_URL` overrides the prepared radar directory. Restart
`npm run info:serve` after backend edits; that command does not watch source files.
`INFO_API_ORIGIN` is a shell setting, not a browser URL or a Vite `.env` variable. Report URL overrides
must follow the AWC GeoJSON/JSON contracts; archived advisory/grid overrides remain
available for fixtures.
The development proxy accepts the former `WEATHER_API_ORIGIN` setting as a fallback;
`INFO_API_ORIGIN` takes precedence when both are set.

The same `INFO_API_ORIGIN` routes NOTAM requests. To enable local collection, use
the server guide's [NOTAM settings](../../tools/info-server/deployment.md#faa-credentials)
and retain `.cache/notams/` independently of the disposable weather cache.

Vite also forwards `/chart-data` to the FAA static feed and the qualified
`/faa-procedures/<cycle>/<filename>.PDF` paths to FAA. Raw weather acquisition stays
inside the server. Production must install the server and HTTPS reverse-proxy
routes separately; uploading `dist/` does not create them. The
[plugin guide](../../src/layers/metar-taf/README.md#source-access-and-report-presentation)
describes report freshness; [weather delivery](../../src/layers/weather-awc/README.md#development-and-production-delivery)
describes advisory acquisition.
Individual-only FAA plates, including military HIGH procedures, remain required even
when all bound TPP books are hosted. See [deployment readiness](deployment.md)
for exact host requirements and known release gaps.

The default basemap uses Esri World Imagery satellite/aerial tiles, matching the
`faa-downloader` glide preview, with imagery attribution. The map remains capped at zoom 13.
`VITE_ZLAYERS_BASEMAP_TILE_URL` replaces it with one opaque raster source;
`VITE_ZLAYERS_BASEMAP_STYLE_URL` supplies a complete style, including attribution.
This is not SkyVector's tile service. Review provider/offline terms before public release.

Route terrain uses separate elevation packages from the chart feed, preferring saved
regional packages when available. Without a packaged source, it falls back to Terrarium
tiles configured with `VITE_ZLAYERS_TERRAIN_TILE_URL` (Mapzen terrain on AWS by default).
Basemap settings do not change the route DEM; see [route terrain](../../src/layers/terrain/README.md).
The map aircraft starts enabled unless the user saved an Off preference.
Device GPS uses the Geolocation API with permission and requires HTTPS or localhost.
In device mode, AHRS acquires the same GPS watch when activated, even with the map
marker off. Its Calibrate action requests motion permission where required.
Calibration can finish without a GPS fix.
AHRS remains experimental and has not been validated in flight. Its
[calibration and display policy](../../src/layers/ahrs/README.md#calibration-and-validity)
and [sensor/stow lifecycle](../../src/layers/ahrs/README.md#sensors-and-display-lifecycle)
describe the warnings, pause recovery and Stop/Background/Cancel behavior.

The [METAR/TAF plugin guide](../../src/layers/metar-taf/README.md) describes map/card demand,
request limits, nearby stations, cached-report recovery and forecast presentation.
Use it when debugging weather through the proxies above.

## Compatibility traps

- Workspace controllers live in `App` state. `src/workspace/products.ts` reloads
  the development page when controller/factory updates reach it, so React Fast
  Refresh cannot leave old instances or map callbacks running after a source edit.
  Component-only updates still use Fast Refresh; production builds omit this boundary.
- `comlink` is pinned to **4.3.0**, matching the numeric message protocol embedded in
  the prebuilt `sql.js-httpvfs` worker. Upgrade wrapper and worker together; keep the
  bundled worker protocol test passing.
- MapLibre's worker uses Vite's explicit `?worker&url` entry. The library's relative
  default does not emit its worker/shared imports into the production build.
- Touch rotation requires at least a 20-degree twist before engaging; close fingers
  retain MapLibre's larger native threshold. The activation movement is discarded,
  then normal rotation continues until a finger lifts. Pinch zoom is unaffected.
  `src/core/map/touch-rotation.ts` adapts the pinned MapLibre handler because it has
  no public rotation-threshold setter; its tests use the real library handler.
- PDF.js and its worker both use the matching compatibility build for Safari polyfills.
- The production shell inventory includes lazy chunks, workers and WASM. Test the
  built app for offline launch; Vite's development module graph is not equivalent.

## Verification

`npm run verify:standard` is the normal precommit gate, subject to the
[server-only scope rule](../../AGENTS.md#verification-and-documentation). It runs
checks, all root/workspace Node tests, both production builds, and the Chromium
smoke suite. AHRS unit coverage stays included; its browser smoke cases cover
calibration, live attitude through GPS loss, sensor cleanup and permission denial.

Run focused browser tests for the behavior being changed as well. Long AHRS
sensor replays, exhaustive panel-transition matrices and the complete browser/graphics
suites stay outside the standard gate. Changes to those behaviors still require
their relevant cases, such as the AHRS suite for sensor-fusion changes or the
affected graphics suites for renderer changes. Keep smoke coverage small and
representative; advancing a virtual sensor clock still executes every callback
and can drive substantial rendering work.

Keep data regressions in focused Node tests and exercise their browser integration
once per distinct behavior. Add viewport, density or input combinations only when
they test a corresponding layout or interaction difference. A fixed-density case
must use `@explicit-density` so the retina project does not repeat it unchanged.
When replacing a regression test, remove the superseded assertion or case rather
than retaining both by default; preserve unique failure and recovery paths.

```bash
npx playwright install --with-deps chromium
npm run verify:standard
# Example: camera and plate-map changes
npm run test:browser -- test/e2e/map-navigation.spec.ts test/e2e/plate-map.spec.ts
```

`npm run verify:full` remains exhaustive: it runs `verify`, every Chromium browser
test (including long AHRS simulations and graphics), and additional graphics
coverage in Firefox, WebKit and 2× WebKit, without smoke filtering. Run it before
releases or when a complete regression run is explicitly needed. It is not the
routine precommit gate.

```bash
npx playwright install --with-deps chromium firefox webkit
npm run verify:full
```

Suites run sequentially because tests mutate the fixture server's state. Full local
verification builds one fresh fixture server, resets its state before each browser
suite, and closes it afterward. A failed suite does not skip subsequent suites,
and any failure makes the command fail.
Browser artifacts are kept separately under `test-results/local/browser`,
`test-results/local/graphics` and `test-results/local/firefox`. On Linux, Firefox
runs headed, using `xvfb-run -a` if `DISPLAY` is unset; install Xvfb when running
without a desktop display. Missing browsers or display dependencies are failures.
This checks the current OS; the manual GitHub matrix retains separate Linux and
macOS coverage.

On Linux hosts without Playwright's Ubuntu-compatible browser libraries, use its
matching container image (currently `v1.63.0-noble`, Node 24). Keep the image version
aligned with the installed Playwright package. Run with the workspace owner's UID
and GID so builds and test artifacts remain writable:

```bash
docker run --rm --init --shm-size=1g --user "$(id -u):$(id -g)" \
  -e npm_config_cache=/tmp/zlayer-npm \
  -e XDG_CACHE_HOME=/tmp/zlayer-cache -e XDG_CONFIG_HOME=/tmp/zlayer-config \
  -v "$PWD:/work" -w /work \
  mcr.microsoft.com/playwright:v1.63.0-noble npm run verify:standard
```

The init process reaps browser children and supports Xvfb's startup signalling.
Writable XDG directories let Firefox initialize its caches even when the host UID
maps to an image account without a writable home directory.
Replace `verify:standard` with `verify:full` for an exhaustive container run.
Run one verification job at a time; overlapping suites compete for CPU, especially
with software-rendered WebGL, and native runs share a mutable fixture server.
On slower hosts, `ZLAYER_TEST_STARTUP_TIMEOUT_MS` can extend the 240-second fixture
preparation deadline for `test:browser:session` and `verify:full`. It does not change
browser-test timeouts or skip native weather preparation.

The container's fixture port is isolated from host development servers. For a
native run with an occupied fixture port, set `ZLAYER_TEST_PORT` to a free port.
Keep container networking enabled: with `--network=none`, Chromium reports
`navigator.onLine === false` even when loopback HTTP works, so an uncached chart
feed cannot start. Offline scenarios control connectivity within their own tests.

`npm run verify` checks generated theme files, import boundaries and strict TypeScript
(including Playwright configs), runs the root and workspace Node tests, and builds
both the production app and the info server with its CPU workers.
`npm run check:imports` separately checks source ownership, persistence migration entries,
data/worker isolation from UI runtimes, and lazy renderer/decoder loading. Node tests
cover contracts, routing, cache integrity, queue recovery, worker messages and lifecycle
races. A small hook scheduler covers lifecycle behavior; server-rendered markup covers
labels/states, not real focus, layout, touch or DOM events. Avoid fixed-delay sleeps,
source-text assertions and incidental markup ordering.

`npm run test:notams:corpus` runs the [frozen 1,000-airport NOTAM audit](../../src/layers/notams/validation.md#frozen-1000-airport-regression)
and the [U.S. ARTCC area/obstruction replay](../../test/fixtures/notams-us-artcc/README.md).
Both are also included in `npm test` and CI verification. The compressed local
fixture requires no network, credentials or browser; focused semantic cases run
alongside it in the ordinary suite.

`npm run test:info:notams` checks the server's NMS ingestion and reconciliation
boundary: identity/lifecycle/representation combinations, captured source cases,
collection, admission, delivery, restart recovery and readiness. It includes
explicit contradictions and a simulated daily reconciliation cycle. Use it for
changes to the [source comparison policy](../../src/layers/notams/source-comparison.md#decision-acceptance-criteria);
browser and PWA checks are separate.

`npm run test:weather:corpus` runs the [curated METAR/TAF decoder regressions](../../packages/domain/test/fixtures/weather-decoder/README.md)
alone. The domain workspace also includes them in `npm test` and CI verification.
Pinned local examples and reviewed expected values require no network or browser.

`npm run test:info:advisories` runs the [advisory ingestion policy](../../src/layers/weather-awc/README.md#advisory-ingestion-policy),
captured source/geometry regressions, HTTP publication, health and restart recovery
checks without browser or PWA lifecycle/rendering tests. These also run in
`npm test` and CI. Use this focused set while changing advisory server behavior.

`npm run test:browser` runs the Playwright suite in `test/e2e/`, including offline
launch, saved-edition ownership, source recovery, responsive layout, routes, plates,
TAF, terrain, GPS, AHRS, recordings and full reset. Its server builds into a temporary
directory and supplies synthetic FAA/PDF/DEM/weather data without an external feed.
Native weather samples are prepared once through the real info server; resets
restore a pristine copy of that cache. Startup allows four minutes for preparation;
ordinary browser assertions retain their shorter timeouts.
It uses port 4197 by default (`ZLAYER_TEST_PORT` overrides it) and does not replace `dist/`.

For focused PWA or chart-catalog checks, set `ZLAYER_TEST_SKIP_WEATHER=1` to skip
native weather preparation. Report/forecast endpoints return 503 in this mode;
the airport-station reference fixture remains available. Do not use it for weather
coverage or full verification.

```bash
npx playwright install chromium
npm run test:browser
```

On Linux, `npx playwright install --with-deps chromium` also installs required system
libraries. Alternatively, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to a working Chrome
or Chromium executable. That override can use a different version from CI; reproduce
CI browser failures with Playwright's installed browser before changing assertions.
GitHub Actions runs `npm run verify` and `npm run test:smoke` as separate jobs on
pushes and pull requests, covering the same checks as local `verify:standard`.
The smoke command selects Chromium tests tagged `@smoke` for first-visit
acknowledgment, map/WebGL recovery, GPS rendering, AHRS calibration and permission
denial, cold offline startup with saved routes and PDFs, app updates across
windows, and regional download recovery after brief or prolonged storage-lock contention.
It uses the same production-build server and assertions as the complete suite,
with native weather preparation disabled because these scenarios do not use it.
Prepared-weather coverage stays in the full browser suite. Adding a smoke case
that needs those endpoints requires enabling weather in the smoke configuration.
Each automatic job has a ten-minute limit; a newer run cancels an older run for
the same event and ref. Playwright stops the smoke suite after eight minutes,
leaving time to retain and upload failure traces. CI rejects focused `test.only`
cases so they cannot silently reduce coverage. The Chromium job installs only
the headless shell used by these tests.

Browser tests must wait for the UI lifecycle they depend on: service-worker
control alone does not mean startup has released the workspace controls, and
closing a plate returns focus only after its slide finishes. The two-window
update smoke test allows extra time for concurrent software-rendered maps and
waits for workspace readiness before interacting with restored Settings.
The graphics smoke test also waits for its expected pixels after WebGL restoration:
the context/idle notifications can precede a readable restored drawing buffer.
Its bounded wait retains the exact color and route-pixel assertions.
Compare related element bounds in one browser evaluation: a forecast progress row
can disappear between separate reads and make a valid layout appear to overlap.

Storage-recovery tests must leave the running app before deleting browsing
metadata. Except for the [public About URLs](../features/product-discovery.md),
the installed worker serves the app shell for navigation requests, including
asset paths such as `/icon.svg`. Bypass that navigation only for the
cleanup document, verify its content type, and restore interception before
testing offline launch; otherwise a new app instance can repopulate the records.

For focused work, `npm run test:browser` runs the full Chromium regressions
independently. `npm run test:graphics` covers graphics,
terrain, GPS rendering and plate fullscreen/pinch cases in Chromium, Firefox,
WebKit and 2× WebKit; see [graphics setup](../verification/graphics-compatibility.md#run-the-checks)
for dependencies and Linux Firefox's display requirement. Both complete suites
remain part of full local CI. Device performance and memory benchmarks run locally;
installed-device verification remains separate release work. The
[hosting routing regression and live deployment probes](deployment.md#pre-cutover-verification)
also run separately with the target hosting configuration; `verify:full` does not
replace them.

To run several focused suites without paying for the production fixture build and
native weather preparation each time, use `npm run test:browser:session --` and
separate Playwright argument groups with `--next`. The session runner owns a fresh
server, resets its shared fixtures before each group, runs groups sequentially,
and closes the server on completion or interruption. It fails if the fixture port
is already occupied; it never attaches to a pre-existing server. For example:

```bash
npm run test:browser:session -- test/e2e/responsive.spec.ts --grep 'recommendations and settings' \
  --next --config=playwright.graphics.config.ts --project=webkit \
  test/e2e/plate-fullscreen.spec.ts --grep 'fullscreen keeps the loaded plate'
```

For focused advisory or synthetic-grid UI tests, set `ZLAYER_TEST_WEATHER_WARMUP=0`
to omit unrelated native forecast, prog and radar preparation. The real weather
service and per-test fixtures remain enabled. Do not use this option for native
weather, prog, radar or full-suite verification. `ZLAYER_TEST_SKIP_WEATHER=1`
instead disables report/forecast weather endpoints and is only suitable for
non-weather tests. The independent airport-station reference fixture remains
available so NavData discovery can run without native weather preparation.

On Linux without `DISPLAY`, pass `--headed` in an affected group to have the runner
use Xvfb for that group. The standard single-suite commands still prepare their own
fixture server. The graphics matrix runs explicit density/input scenarios once per
engine; WebKit's 2× project skips `@explicit-density` cases already exercised by
its regular WebKit project. Other cases continue at both densities.

For a complete hosted run, select **Actions → Verify → Run workflow**, choose
the branch and leave **full** enabled (the default), or run:

```bash
gh workflow run verify.yml --ref main -f full=true
```

This runs the full Chromium suite (90-minute job limit), plus graphics jobs for
Linux Firefox, WebKit and 2× WebKit, and macOS 2× WebKit (15-minute limits).
Playwright's corresponding suite limits are 85 and 12 minutes, allowing failure
artifacts to finish before GitHub stops a job.
Disable **full** to run only the ordinary verification and smoke checks manually.
Full hosted and local runs are explicit, with local full verification required
before releases. All test coverage remains available; excluding a suite from the
standard gate does not resolve its failures or replace focused checks when its
behavior changes.

Interactive browser fixtures, served by Vite but excluded from ordinary builds:

- `/test/browser/weather-progs.html`: actual MapLibre isobars, labels, fronts and pressure centers
  from prepared WPC snapshots, forecast selection and style recovery.
- `/test/browser/fixes.html`: real MapLibre placement, zoom/category/altitude controls,
  and selected fixes with background fixes off. Click rendered fixes too: tile-query
  properties must round-trip to the priority layer without worker errors.
- `/test/browser/plates.html`: hosted KHWD approach, individual and named-destination
  FAA fallbacks, cached reopening with PDF requests disabled, and lazy-panel recovery.
  Each path must render a PDF.js canvas. The side panel leaves the map interactive;
  its edge tab or Escape stows it without losing the page, zoom, or scroll position.
  Airport details and the PDF are independent windows, with one instance of each.
  Each side has at most one unstowed panel. Switching binder tabs retains each
  panel’s own dimensions and contents; both tabs follow the active panel’s edge.
  Stowing the active panel leaves all panels on that side stowed. Closing or
  changing the airport keeps the PDF loaded.
  Full screen traps focus, Escape returns to the side panel, and Close restores focus to the opener or its stowed panel’s tab.
  Both layouts fit phone/tablet sizes without a dimmed or blurred map backdrop.
  Airport buttons cover diagram-before-CS ordering, VFR-only airports and Alaska/Pacific books.
- `/test/browser/routes.html`: real route interaction checks.
- `/test/browser/route-map.html`: route labels, feature selection and map rendering.
- `/test/browser/selection-order.html`: overlapping selected symbols, click order,
  weather reattachment and ownship priority, exercised by `selection-order.spec.ts`.
- `/test/browser/terrain.html`: route-corridor contours, altitude controls and terrain lifecycle.
- `/test/browser/ownship.html`: GPS motion, projection, freshness and map controls.
- `/test/browser/ahrs-geometry.html`: attitude-display geometry and clipping.
- `/test/browser/ahrs-drums.html`: rolling instrument digits and rollover transitions.
- `/test/browser/graphics.html`: pixel/alpha checks and worker-transfer benchmarks.

Run publisher commands from the `faa-downloader` root. `npm run build:nav` rebuilds
current navigation, preferred/TEC routes, SID/STAR topology and packaged history;
local dated rebuilds use the source options in [contracts](../data/contracts.md).
Build missing supplement metadata with
`npm run build:supplements -- --effective-date=YYYY-MM-DD`; publish
`cs/catalog.json` alongside `cs/cs-*.pdf`. Existing PDFs alone do not provide airport/page
lookup. A missing supplement index must not hide working procedures.

The routes, terrain and ownship fixtures also participate in the production-build
Playwright suite. Interactive fixture checks alone do not replace that suite.
Follow [offline release checks](../features/offline-storage.md#release-checks),
[responsive checks](../features/shared-ui.md) and [deployment readiness](deployment.md)
before claiming a device or deployment is ready.

### Local AWC forecast grids

Leave `VITE_ZLAYERS_AWC_GRID_URL` blank to use the shared prepared forecasts through
Vite's `/info-server/api/weather/` proxy. Backend development is an explicit opt-in described
under [data and proxies](#data-and-proxies).
The [grid guide](../../src/layers/weather-awc/grids/README.md) describes numeric meanings,
worker budgets, source identity and offline behavior.

## Periodic repository cleanup

Do this after a completed feature or refactor batch, and revisit the whole
repository before a release when several batches have accumulated. Include
untracked notes and new tests in the review; do not remove unrelated local work.

1. Inventory docs and test files. Give each retained doc a purpose and owner:
   current contract, design rationale, unfinished proposal, unique evidence or
   fixture provenance/license. Follow the [documentation rules](../README.md#keeping-the-docs-useful)
   when merging duplicates, removing completed worklists or updating links.
   Trace candidate unused exports through application entries, workers, dynamic
   imports, tools and tests before removing them. TypeScript's unused-local checks
   do not catch unused exports. Keep package contracts and compatibility readers
   whose consumers or saved data live outside the current application graph.
2. Compare candidate tests using the [coverage rules below](#maintaining-test-coverage).
   Record the surviving scenario for any removed assertion in the change description.
   Share repeated setup when it represents the same operation; keep meaningful
   assertions visible in the tests and preserve fixture isolation and engine coverage.
3. Recheck local file/section links and source comments referencing moved docs.
   Retain measured comparisons with their original source, method and limitations;
   keep routine audit inventories and run logs in ignored `tmp/`.
4. Run affected suites and repository checks. Test counts help detect accidental
   loss but do not prove equivalent coverage. The [standard precommit gate](#verification)
   still applies before committing.

## Maintaining test coverage

Choose the boundary that owns the behavior:

| Suite | Primary responsibility |
| --- | --- |
| `packages/contracts/test/` | Accepted and rejected external data shapes, including legacy compatibility |
| `packages/domain/test/` | Pure calculations, geometry, routing and formatting |
| `test/*.test.ts` | App/service behavior, deterministic timing, source identity, cancellation and lifecycle races |
| `test/e2e/*.spec.ts` | Built-app integration, real workers/renderers, persistence, focus, layout and pointer/touch events |
| Graphics projects | The selected browser specs across engines and pixel densities; selection lives in [the graphics config](../../playwright.graphics.config.ts) |

Before removing a test, identify the surviving test and compare its inputs,
failure trigger, assertions and execution environment. Move any unique assertion
into the survivor when it belongs to the same scenario. Keep independent failure
paths separate; a larger happy-path test does not replace cancellation, retry,
offline or stale-completion coverage. File age and test count are not evidence of
redundancy. Graphics specs already run in the complete Chromium suite; full
verification adds only the other graphics projects.

For example, regional clipping pixels belong in `graphics.spec.ts`; offline app
restoration remains in `offline.spec.ts`. Route-copy formats use the real clipboard
in `route-menu.spec.ts` and touch/focus-loss checks in `route-menu-touch.spec.ts`.
Changing a user-agent string alone does not exercise native touch or another
browser engine. Preserve platform cases that assert a platform-specific branch.
Run shared behavior once after exercising each entry or detection path. Choose
responsive cases around the owning layout breakpoints and constrained dimensions;
keep safe-area, keyboard, native-touch and real-engine cases when they exercise
different behavior. For spacing and readability, compare rendered bounds and
occlusion instead of relying on text presence or saved screenshots alone.

Test names must describe what the assertions prove. Require expected samples
before iterating over pixels or features, observe listener removal directly when
testing cleanup, and wait for the relevant rendered/accepted state. Use controlled
time for deadlines and fresh events for event-driven filters; polling alone does
not advance those filters. Keep historical validation counts dated rather than
updating them to imply that an unrun suite passes after cleanup.
