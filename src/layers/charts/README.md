# Charts

[Documentation](../../../docs/README.md) / Plugins / charts

This plugin owns VFR/IFR chart selection, rendering, MBTiles readers, archive
caching, chart status and its offline-planning/service-worker adapters. It contributes
to the existing workspace map. Chart selection preserves the camera; an absent
chart tile leaves the continuous basemap visible.

Each attachment scopes its readers, recovery listeners and map resources using
core's `LayerScope`. Catalog replacement owns a separate resource scope; teardown
continues through independent disposers if a map cleanup throws, including the
last-reader release. Source identity and whole-file acquisition remain unchanged.

## Chart selection

**Chart base** offers VFR sectionals, IFR low enroute and IFR high enroute when the
catalog publishes those families, plus **Base map only**. Bases are exclusive;
terminal-area and flyway overlays require the sectional base. Selection persists
across reloads and uses the same whole-file readers and cache for both IFR bases.
Only the selected base and eligible overlay request tiles.

The map camera supports zoom levels 3 through 18 and restores that range on
reload. Beyond a chart's native maximum, MapLibre magnifies the highest available
tiles. This enlarges the chart without adding detail or requiring a larger
offline download. Vector overlays continue to render at the current map scale.

New regional downloads include every published supported family at every zoom,
including IFR high. Existing saved regions retain their committed chart scope;
**Update to latest** adds newly supported charts after verification. See
[offline storage](../../../docs/features/offline-storage.md).

## Source entry points

| Entry | Responsibility |
| --- | --- |
| [plugin.tsx](plugin.tsx) | Preferences, controls, status panel and lazy map contribution |
| [index.ts](index.ts), [overlays.ts](overlays.ts) | UI-facing selection definitions and chart-family rules |
| [map.ts](map.ts), [layer.ts](layer.ts) | Map attachment, selection updates and failed-source recovery |
| [mbtiles-protocol.ts](mbtiles-protocol.ts), [package-loader.ts](package-loader.ts), [reader-pool.ts](reader-pool.ts) | Shared chart readers, tile delivery and reader lifetime |
| [worker.ts](worker.ts), [archive-cache.ts](archive-cache.ts) | Compatibility exports of core's verified whole-file cache; acquisition and scheduling live in `core/storage/` |
| [offline.ts](offline.ts) | Chart-file planning used by regional downloads |

## Startup and recovery

Chart family definitions compile once per immutable catalog in a WeakMap.
Visibility still accounts for antimeridian/world copies and preserves ordering.
Legacy footprints that themselves cross the dateline use the same intersection
rule for visibility, package selection, regional composition and offline planning.
Touching an edge alone does not select chart pixels or influence native zoom.

Charts require a service worker. Use HTTPS or a loopback address such as
`http://localhost:4173` for development. If the browser exposes no service
worker API, the notice explains how to open charts instead of offering a retry.

Transient chart-cache startup failures retry automatically after 1, 3, and 10 seconds.
Charts appear on the same page once preparation succeeds; catalog refreshes do not
restart cache preparation. Persistent failures expose **Retry chart cache**, and
reconnection or a new controlling worker starts a fresh attempt.
Returning to the foreground also rechecks worker readiness and retries failed
chart families, including while offline. Healthy families retain their sources.
An installed controlling worker can serve saved charts while an update is pending
or app-shell repair fails; explicit regional downloads still require full shell
preparation. Both paths preserve the local-reset barrier. The
[offline launch contract](../../../docs/features/offline-storage.md#shell-and-source-failures)
describes shell fallback and the requirement for retained application code.

Transient map-tile warnings use the workspace's shared tile recovery lifecycle for
VFR sectionals, IFR low/high and chart overlays, just like other map sources. The
service worker also reports whole-file archive availability after a fresh verified
read, with bounded status history suppressing repeats from resident and reopened
range reads. Its ordered
failure/ready messages identify the complete archive URL, including digest and byte
count, so an unrelated archive or same-cycle replacement cannot clear a pending
request warning. Archive availability alone does not dismiss storage, integrity or
rendering errors. See [Notifications](../../../docs/features/shared-ui.md#notifications).

## Contracts and verification

The [rendering pipeline benchmark](benchmark.md) measures built-app cold/warm
loads, camera movement, package reuse and saved-edition composition. It includes
pixel/locality guards and records measurement limits separately from timings.

`test/e2e/offline-restart.spec.ts` closes and relaunches the browser with the same
disk profile after disconnecting the fixture origin. It checks saved-region
verification, chart pixels without basemap imagery, and range reads from a large
file-backed archive. Desktop and touch cases cover both known-offline status and
an unreachable origin while connectivity is still reported. A retained-shell case
also removes the current cached page and sends the older chart hook's unversioned
readiness message during startup. It verifies chart rendering and regional
verification without advertising the missing active shell as a ready update.
The fixture exercises that legacy protocol with the current UI, not a complete
historical application build. Chromium runs through
the ordinary browser suite; the graphics configuration also includes WebKit.
These engines do not substitute for installed Windows, Android and iOS device
checks, storage pressure, or operating-system termination during a download.

- Preserve the [whole-file I/O invariant](../../../docs/architecture/overview.md#chart-io-invariant).
  Rendering a tile must not become an independent origin fetch for a tile or SQLite page.
- Use the [chart-feed contract](../../../docs/data/chart-feed.md) for archive identity,
  spatial/zoom selection, legacy compatibility and publisher transport rules.
- Follow [offline storage](../../../docs/features/offline-storage.md) for shared files,
  committed editions, verification receipts and regional completeness.
- Keep decoder/worker loading and map lifecycle within the
  [plugin boundaries](../../../docs/architecture/layer-plugins.md#map-contribution-lifecycle).
- Rendering changes need the [graphics checks](../../../docs/verification/graphics-compatibility.md#run-the-checks),
  including transparency and zoom behavior. Reader/pool changes also need the
  [resource limits](../../../docs/verification/memory-resources.md#resource-limits-by-path)
  and [local verification](../../../docs/development/local-development.md#verification).

## Preparation limits

Package downloads remain shared whole-file reads. Decode admission is serialized
before reading a whole package into memory or posting to the reusable SQLite
worker. Thus waiting readers retain no package byte buffer; at most one read/decode
is active. Cancelling a queued package skips both its read and decode; cancelling the active decode terminates that worker, and the next live
package creates a replacement. Unloading aborts pending reads/admission as well.
A package's signal represents the reader pool's shared demand, not one tile reader.
Cancelling an individual tile stops its wait immediately while another tile can
keep the shared archive open or queued.

Legacy underzoom overviews fetch at most 16 source tiles per indexed, ordered
batch and draw them sequentially into one 256-pixel canvas. Cancellation is checked
between queries and bitmaps; no full overview-sized tile array is retained. All
intersecting detail and transparent cutlines are preserved. Very large legacy
sheets can still take substantial total time; published low-zoom tiles remain
preferable to client composition.
