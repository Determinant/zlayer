# Workspace startup

[Documentation](../README.md) / Architecture

The branded loading screen stays above a fully mounted workspace while its
initial work completes. The map retains its real size while covered, so WebGL,
MapLibre workers, sources, and initial tiles can initialize before interaction.
Controls remain inert, and restored dialogs and full-screen plates initialize
behind the loading screen.

Normal entry waits for:

- The catalog and saved workspace context.
- Visible NavData collections, airway data when IFR fixes are visible, and a
  restored route's resolver. Regional reads used only by NOTAM previews or
  PIREPs do not contribute to NavData readiness or warnings.
- A saved on-map approach's PDF rendering and geographic placement, or a recoverable restore error.
- Chart cache preparation when charts are selected, and initial terrain and
  obstruction work when those layers are enabled.
- MapLibre's idle signal after the initial required inputs. Loading a style alone
  does not establish rendering readiness. MapLibre documents the [idle event](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/#idle)
  as occurring after camera movement, tile loading, and transitions have settled.
- At least 900 ms of startup visibility, preferably including a final 300 ms stretch
  without a frame gap longer than 50 ms. Once required work is ready, this extra
  settling wait is capped at 1.5 seconds so slow or throttled frames cannot keep
  an otherwise usable workspace disabled. Pending required work retains its own gate.

The workspace can start from a committed regional snapshot when browsing catalogs
or feed discovery are unavailable. Saved metadata restoration finishes before a
feed error can replace the workspace with the recovery screen. The snapshot keeps
its original source identities, Settings remains usable, and feed failures appear
as notices alongside the saved edition. Background file checks can report missing
downloads without revoking the surviving saved workspace.

Once the map and required data settle, the splash freezes its completed steps.
A redraw cannot rewind progress. A long frame restarts the responsive-frame
check without extending its 1.5-second deadline. The deadline also runs if
animation callbacks stop. Completion and unmount cancel both checks.

## What loads after opening

When the splash closes, enabled map overlays start requesting METARs and AWC
products. An open airport card starts its METAR, TAF and runway weather requests.
Choosing **Open workspace** starts the same work early. Report cards and the
Weather toolbox show loading, offline, freshness and error states. PIREP issues
reflect the reports still unresolved after client recovery.

Two weather inputs also support navigation. The
[station catalog](../../src/layers/navdata/README.md#international-airport-weather-stations)
also supplies airport references for search and route resolution. A restored
route with an aircraft can request [winds](../../src/layers/routes/winds.md)
through the planning API before map weather starts. Neither wind samples nor
GPS fixes or AHRS readings gate entry.

## Progress and recovery

The [splash](../features/shared-ui.md#startup-status) starts with indeterminate
progress during context restoration, then counts finished steps. A selected
chart stays **Rendering…** after cache preparation until the first settled map.
The list shows at most eight ordinary rows and shrinks in shorter windows. It
uses the shared keyboard-scrollable panel, with progress and recovery controls
outside the list. Short landscape screens use a smaller brand mark and tighter
spacing to keep the recovery button in view.

Readiness accepts terminal partial/error data states. After fifteen seconds,
**Open workspace** lets the user enter while outstanding work continues; before a workspace exists,
**Reload** is available instead. Map construction or module failures expose the
existing recovery UI immediately. Once entered, loading never covers the workspace
again during normal map navigation, layer changes, or data refreshes.
An on-map approach and a restored reader of the same book share one PDF.js
document and worker. The [plates guide](../../src/layers/plates/README.md#iaps-on-the-map)
describes that lifetime; startup does not start a second parser or wait for worker
teardown after the map image is ready.

`workspace/startup.ts` derives the named steps and readiness from workspace and
feature snapshots without starting work or changing state.
`shell/use-startup.ts` owns the completed initial-step snapshot, one-time readiness
latch and frame settling.
`shell/startup-screen.tsx` owns the loading screen and restored-dialog stacking.
`workspace/map/runtime.ts` reports idle transitions independently of its existing
style-ready/error callbacks.
Terminal map-source errors request a final repaint so an offline tile failure
can settle the idle signal even when the source finished after the last frame.
Supported basemap requests settle immediately on a known-offline cache miss and
have an eight-second network/body deadline otherwise. Saved-chart readiness uses
the installed controlling worker independently of pending app updates or shell
repair, while retaining the reset barrier. See
[offline launch](../features/offline-storage.md#shell-and-source-failures).

`test/e2e/startup.spec.ts` exercises indeterminate workspace discovery, named plugin
progress, disabled plugins, delayed map code/data/tiles, main-thread startup work,
request failures, deferred METAR/TAF and AWC requests, progress in the Weather
toolbox, the fifteen-second escape, restored modal ordering, WebGL failure, and
failed lazy imports in the configured Chromium suite. These startup specs are not
part of the configured WebKit graphics matrix. `test/startup-release.test.ts`
deterministically covers sustained slow frames, suspended animation callbacks,
pending required work, redraws during finishing, minimum visibility and cleanup
of the release deadline.
Tests inspect phone, landscape and desktop layouts and verify that the map has
nonzero dimensions while covered. `test/e2e/chart-startup.spec.ts` also holds chart
archives after cache preparation to verify that startup waits for rendering.
