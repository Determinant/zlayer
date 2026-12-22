# Offline storage and downloads

[Documentation](../README.md) / Features

The gear button opens **Settings**. Its **Offline** tab, immediately after General,
contains offline regions and app storage controls. General retains the FAA data
cycle selection for browsing. New downloads and updates independently check Latest.
Regions are U.S. states and territories.
Every new region selection includes published VFR and IFR low/high charts at every native zoom,
airport/fix/NAVAID/waypoint and airway data, and all applicable plates and Chart
Supplements. There is no charts-only or omit-books option. Complete books can be
large; books shared by several regions are stored only once. Procedures without a
bound-book target (including military HIGH plates) are saved as individual FAA PDFs
through the same narrow proxy and cache used by the viewer. They are required files,
not omitted warnings. An advertised book target with an unresolved page still blocks
the region until the index is corrected.

When the feed publishes `charts/terrain/manifest.json`, new selections also include
terrain DEM zooms 1–13. Regional preparation reads immutable spatial indices and
adds the necessary elevation archives before the quota preflight and file transfers.
The displayed initial size is a minimum until terrain preparation has finished.
Indices and DEMs have published sizes and SHA-256 hashes and share the whole-file
archive cache used by the terrain renderer. Regional verification checks required
index membership as well as retained file receipts. Terrain is independent of FAA
cycles; unchanged archives are shared across regions and cycles.

When `charts/glide/manifest.json` publishes glide-packages schema 1, new selections
also save its prepared landing-area detail and numeric overview archives at every
published zoom. Preparation resolves the region's inventory and dependency pages
before quota preflight. The exact root is retained in the shared catalog snapshot;
local index pages, coverage and provenance join the same verified file cache as
charts/terrain. Overlapping regions share content-addressed files, and removal
protects files needed by active, staged and previous selections. Readiness checks
both dependency membership and retained receipts without network repair. Published
coverage can be partial or unavailable; saving a region does not create missing
candidate coverage. Calculated glide ranges remain transient.

Existing selections retain their original scope until **Update to latest**, which
adds newly supported chart families, including IFR high, only after verification.
Existing snapshots are not silently expanded. Settings
labels downloads that do not include terrain, including selections from feeds where
terrain has not yet been published. Publishing the terrain product does not add bytes
to a previously saved region automatically.

New downloads include published [Class B/C/D and special use airspace](../../src/layers/routes/airspace.md#source-and-lifecycle)
for NavLog Profile. A route inside the saved coverage can show those boundaries
on its first offline use. Use **Update to latest** to add them to an older region.
The region pins the airspace manifest independently of the FAA chart cycle.
Overlapping regions share identical files. Older windows can read the existing
chart archive records and preserve the airspace labels on the files. The current
client checks for a superseded selection under the download lock before resuming
and rejects an update that would drop saved airspace. TFRs use the NOTAM
plugin's separate snapshot and refresh schedule.

Regional saves include the optional national preferred/TEC, SID/STAR, approach and historical
route references when published. Each export is shared once per identity in the same
reference cache used by routing. **Update to latest** adds newly available references
to an existing selection without re-fetching verified charts or books. Older feeds
remain usable with missing route data shown as unavailable.
For navigation manifest schema 3, IFR fixes and VFR waypoints share one verified
`fixes` export. The saved catalog pins that export for both views while retaining
their separate filters and counts.

History stays gzip-compressed in storage; decoding, validation and airport-pair
indexing run in a worker. Offline checks validate the stored response, not worker
memory. See [routes and recommendations](../../src/layers/routes/README.md#recommendations) for UI behavior
and [contracts](../data/contracts.md) for reference identities.

Sizes include the published chart/book bytes. Individual-only FAA PDFs have no
published size or checksum: the UI labels their sizes as pending, records their actual
length and a local SHA-256 receipt when cached, and includes those bytes in saved totals.
That receipt records the completed verification; it is not a publisher-supplied checksum.
The quota preflight covers known sizes only; any additional write failure leaves the
selection incomplete and retryable. Shared navigation and
catalog metadata add space once; **App storage** shows the browser's actual origin
usage/quota estimate. Overlapping selections' displayed sizes are not additive.
While book indexes are loading or unavailable, the UI does not present a chart-only
subtotal as the full selection's size, and downloading that selection is disabled.

## Contents

- [Geographic regions](#geographic-regions)
- [Storage contract](#storage-contract)
- [Offline launch and scope](#offline-launch-and-scope)
- [Automatic online-cache expiry](#automatic-online-cache-expiry)
- [Release checks](#release-checks)

## Geographic regions

`src/offline/regions.ts` contains the 50 states, DC and five inhabited U.S.
territories, independently of FAA chart-sheet names. Only regions intersecting
published source-chart coverage are offered. Their conservative chart rectangles
come from the [Census 2024 States 500K layer](https://tigerweb.geo.census.gov/arcgis/rest/services/Generalized_ACS2024/State_County/MapServer/7):
query all features with `outFields=NAME,STUSAB`, `outSR=4326`, `f=geojson`; take
coordinate extrema and round west/south down and east/north up to 0.01 degree.
For Alaska, calculate separate extrema for negative and positive longitudes before
rounding. MP/VI names are shortened to match FAA supplement state names. These are
download envelopes used only to select archive files.

`region-boundaries.json` supplies the shared display-ownership masks. It is derived
from the same Census layer using `node tools/build-region-boundaries.mjs`: simplify
all states together with mapshaper 0.7.61, Douglas-Peucker, 100 metre interval,
`keep-shapes`, and TopoJSON quantization of 36,000,001 steps (at most roughly one
metre per longitude step). Shared borders retain shared topology. TopoJSON stores
shared, delta-encoded arcs once; only requested states are decoded and projected.
The source GeoJSON SHA-256 is
`f6ae66df079499025e3b752ca04e5d0b1a7c1a01b90cce34aff8ec75f2b7135a`.
These generalized boundaries select editions; they are not navigational boundaries.
They are bundled with the app shell and require no additional service when offline.
Point selection, chart clipping and viewport badges use the same Mercator geometry,
including holes, islands and both sides of the date line. Legacy unnamed selections
continue to use their saved rectangular coverage.

Partitioning first checks whether any candidate region boundary could enter the
viewport/tile rectangle. It checks every ring, including holes and islands, with
conservative edge bounds. If no boundary can touch the rectangle, one point test
determines uniform ownership: assign all remaining coverage to that saved region,
or skip it entirely. Higher-priority regions' claims and holes remain intact. Possible
crossings, edge touches and degenerate rectangles use the exact polygon
intersection/difference path. Testing only rectangle corners would be incorrect
for enclosed holes, islands or concave borders. This fast path shares the existing
32-entry partition cache and projected masks; it adds no retained spatial index,
worker or simplified geometry. See the [chart benchmark](../../src/layers/charts/benchmark.md)
for performance measurements and pixel/ownership checks.

The planner selects every intersecting spatial/zoom archive, across all chart
families, directly from the existing manifest. Rectangles and archive grids include
some neighboring coverage. No MBTiles rebuild, republish, or second file layout is
needed. Books are selected by TPP/CS state membership and national NASR airport
identifiers (Pacific TPPs use `XX`). NASR airport membership uses the same geographic
mask as displayed charts; catalog state membership additionally includes books whose
airports are absent from NASR.
The airport index is not clipped to published chart footprints for this purpose.

Legacy chart-footprint selections remain resumable/removable. New state selections
have distinct IDs but reuse the same immutable file URLs and cache namespaces.
Resume uses the saved full plan when fresh book indexes are loading or invalid;
it must never replace a saved book list with a temporary chart-only estimate.

## Storage contract

### Stored files

Cache Storage holds small complete MBTiles/PDF files, metadata, viewed basemap
resources, and the application shell. New large files stream into origin-private
file storage; Cache Storage holds their small receipts. SHA-256 and length are
verified before a chart or book is published as available; unverified disk files
are never exposed by a receipt. Region downloads use exactly the same content-addressed
book/chart URLs and cycle/export-versioned individual PDF URLs as the map/viewer.
Previously viewed individual PDFs receive a local integrity receipt on reuse without
another download. Never introduce persistent per-tile entries, remote SQLite
page fetching, or duplicate offline copies of whole files.

Large transfers await 64 KiB writes and require writable local file storage.
The fallback retains at most 8 MiB; lack of storage must fail cleanly instead of
accumulating an entire book in RAM. Receipts resolve only to existing files of the
recorded size. Receipts live in separate cache namespaces so older open pages
cannot invalidate them; legacy complete entries remain readable. Concurrent
publishers reuse matching verified files. Receipt reads share a URL lock so a stalled
read cannot block a replacement verification read after pausing. Publishing and
removal hold that lock exclusively to keep receipt/file handoffs atomic.
Removal makes an entry unavailable
immediately, while backing files stay readable for existing viewers until their
file handles are released. Full reset stops readers before deleting all files.
Interrupted uncommitted files are cleaned up; files orphaned by process termination
become eligible for cleanup after a day, with live readers and writers protected. See the
[KVGT iPhone download constraint](../verification/memory-resources.md#iphone-download-constraint-kvgt-2026-09-21)
for browser support, allocation bounds and physical-device validation.

### Catalogs and verification

IndexedDB holds discovered catalogs, immutable saved catalog snapshots, cache
access times, and small region selection records. Each completed selection names a
shared snapshot by its content digest; two regions from the same build do not
duplicate the catalog. The effective date alone does not identify a publisher build.

The same database also stores AHRS recording metadata and bounded JSON Lines
chunks under `ahrs-recording:` and `ahrs-samples:`. They are owned by the AHRS
toolbox, remain available for offline download after reload, and are removed by
the full local-data reset. Recording metadata and each chunk commit atomically.
See [AHRS recordings](../../src/layers/ahrs/recording.md) for format and retention limits.

Saving selection intent precedes transfer. Opening the Offline tab checks the actual
cache entries and their verification receipts; a stored percentage is not proof
that the browser retained the bytes. Reference documents must also pass their
ordinary loaders' schema, cycle and manifest-count guards. Selection records retain
those expectations, so a structurally valid but truncated reference file cannot
produce a “Saved” claim. This check is cache-only; identical reference expectations
are validated once per verification pass, and a later check revalidates them.
If a region's storage check throws, Settings keeps that region visible with a retry
action and continues checking the other selections. A check does not imply that
the selected FAA cycle is current.

Storage estimates and verification do not gate the entire Offline settings page.
The page exposes their checking status while keeping download/removal controls
disabled during verification; it does not infer completion from stored progress.
Regional planning starts on the first Offline visit. Chart-only plans are reused
when plate indexes arrive, and book planning yields between regions so national
index scans do not form one long React render. New downloads stay disabled until
their complete plan is ready. These changes avoid known UI blocking paths; device
storage latency and the cost of checking a large saved inventory still vary.

Chart reads validate their cached content before use. PDF reads check the response type,
PDF header and actual length, and reuse the saved SHA-256 receipt when it matches
the requested book identity and stored length. This avoids rescanning a whole book
on every opening, including after an app restart. New downloads and entries without
matching receipt metadata still require full hashing. Legacy URL migrations reuse
a receipt only when it matches the current book identity and actual length. A reused receipt
trusts the previously verified stored bytes; it does not detect arbitrary
same-length content changes under an unchanged receipt.

TPP metadata must match the export timestamp in its `v` URL parameter. New saves
and **Update to latest** capture `jsonSha256`, the SHA-256 digest of each validated
parsed JSON export: navigation, airways, preferred routes, SID/STAR and approach routes,
historical routes and TPP metadata. Preparation persists these identities in both
the staged catalog and reference expectations before transferring files or activating.
Saved cache URLs include the digest, allowing builds at the same publisher URL to
coexist; product memory caches also include identity. Every saved read and repair
validates the digest as well as schema, cycle and counts. Compressed history stays
compressed in storage and is captured in its existing worker.
Snapshot capture parses and hashes one acquired response, then pins those exact
bytes. It does not reopen and rehash a mutable cache URL to make the snapshot copy.
Later cache checks still validate the saved JSON contents, schema and expected
digest; an in-memory result cannot prove that a persistent copy survived eviction.

Older records without a digest use surviving cached references only; eviction
requires **Update to latest**. A historical digest cannot be reconstructed from
dates and counts. The publisher must retain immutable exports for exact repair to
succeed; a digest query parameter detects replacement content but cannot recover
an export the publisher no longer serves.

Cache-only inspection never deletes a file. Reference JSON replaces invalid entries
only after a new response validates; it never deletes a URL based on an older
inspection that could race another window's repair. Reference access bookkeeping
does not delay reads. Optional cache opening, cached validation and publication
have cancellable ten-second waits; a stalled cache permits network fallback, and
an optional write cannot indefinitely withhold validated network data. Cancelling
cached JSON consumption also cancels its body stream. Network-only
refreshes skip cached-body inspection. Explicit reference saves still require
successful persistence, including pinning the same validated response.
Other file acquisition may remove confirmed invalid content, but temporary
read/decoding-resource failures keep the stored copy.
All Blob hashing uses the shared verifier: 1 MiB chunks with at most two concurrent verifications
per page/worker, avoiding a second book-sized ArrayBuffer. A locally bundled
WebAssembly SHA-256 implementation accelerates these checks, with a portable
JavaScript fallback when WebAssembly cannot initialize. Concurrent or repeated
verification of the same immutable Blob shares its digest through weak references;
failed reads are retryable and each caller still checks its own expected identity.
Chart, PDF and legacy obstruction gzip caches share the same receipt validation.
Receipts are trusted only from Cache Storage, never from network response headers.
Obstructions now persist a versioned, filtered numeric index instead of the gzip;
each read verifies its checksum and source identity. Legacy gzip entries migrate
only after the replacement is saved. The [obstruction storage contract](../../src/layers/obstructions/README.md#source-and-lifecycle)
owns the format, validation and recovery rules.

Region records also retain their applicable Chart Supplement airport/page targets
and book identities. Refreshing the national index cannot redirect a saved airport
to an undownloaded replacement book. Existing selections capture these targets from
the matching cached index before it is refreshed; unavailable or mismatched legacy
metadata remains unverified until **Update to latest** supplies a complete plan.

### Transfers and removal

StorageManager supplies usage/quota estimates and requests persistence after an
explicit save action. A refusal is visible and does not disable best-effort caching.

Web Locks serialize download/removal operations across windows. Foreground operations
wait up to two seconds to acquire the lock so brief metadata preservation or automatic
cleanup can finish. Longer contention reports that offline storage is busy and
requires a retry; an expired request cannot start later. Once admitted, an operation
keeps the lock until its work finishes. Removal requires
a fully readable inventory under that lock; an unreadable record blocks file deletion
and selection removal because it may own shared files. Charts transfer
with bounded concurrency, and large PDF books transfer one at a time. Pause stops
new scheduling after active whole-file transfers finish. Preparation and verification
can be paused without waiting for a pending reference check; cancelled checks cannot
update or activate a resumed selection. The initial **Checking files** phase finds
reusable files before transfer. After transfer, **Final check** reports the number
of file receipts checked, then confirms reference data and commits the selection.
It checks offline availability without downloading files or hashing their bytes again.
A failed final check reports an actionable error instead of silently showing Paused.
Pausing skips the remaining check. Retry skips verified files;
an interrupted file restarts as a whole file. Switching Settings tabs or closing
Settings does not cancel work.
Temporary network failures, transfer timeouts and transient HTTP errors retry the
affected file after 1, 2 and 4 seconds before showing Retry. Each attempt rechecks
the saved receipt, and Pause cancels the wait. Storage, permission and integrity
errors are reported without automatic retries. Header-only receipt checks cancel their
unused response bodies so large regions do not accumulate open file streams.
Chart reads reopen an unreadable cached file once, then try to replace it with a
verified network copy; a failed repair preserves the existing cached entry.

Removing a region deletes its exclusive chart/book files and its selection record.
Files used by another saved selection, shared navigation, and the shell are retained.
An open map can fetch a removed file again if it still needs it. On-demand files not
associated with a saved selection receive the online-cache retention policy below.

An update retains the previous selection until the replacement passes verification
and its record commits. Cleanup preserves both selections' files during an incomplete
update; airport Chart Supplements use saved page targets only when their matching
books are present. The files remain shared Cache Storage objects. No second PDF copy
is introduced by the small metadata snapshots. Completed updates release the previous
selection's protection; unreferenced files can then expire or be removed explicitly.

Active/staged selection, durable availability and transfer progress are separate
concepts in the client. Existing `snapshotId`, `completedAt` and `previous` records
remain compatible; progress/error fields are never written into new selection records.
If all files arrived but activation was interrupted, the selection stays resumable
until its commit succeeds. Resume reuses those files and completes activation.

### Persistence ownership

The source separates generic Cache Storage/IndexedDB helpers in `core/storage/`
from region lifecycle in `offline/`. Plugin file acquisitions use the shared
[core transfer contract](../architecture/layer-plugins.md#file-downloads), including
streaming, scheduling and failed-file cleanup. Format validation stays with each
plugin. `offline/bundle-repository.ts` exposes
`restoreSavedBundleMetadata` for startup and a separate availability check. The
restore name includes eligible legacy adoption: committed records need no writes or
dependency reads, while older records must prove their original edition before adoption.
URL-only plan restoration, legacy bundle matching/commit, and supplement preservation
live in `offline/compatibility/`, reachable only through their persistence entry points.
Adoption keeps the existing download lock and compares the current record before
writing, so another window's update is preserved. Cache namespaces, record formats
and retention rules remain compatible with existing saves.

Explicit chart saves restore a missing cache entry from a worker's already verified
Blob when one is available. IndexedDB reconnects after an unexpected connection close.
Failed FAA-cycle switches keep the working workspace and cycle controls visible.

Small files remain complete Cache Storage entries. Large files live in OPFS with
small Cache Storage receipts, avoiding WebKit's whole-body buffering. Both paths
share the same file-cache API and content identity. OPFS does not grant additional
quota, bypass eviction, or make background downloads reliable. IndexedDB contains
selection/catalog metadata, not a second copy of those file bytes.

Older URL-only selections recover reference expectations from same-cycle cached
catalogs with matching URLs. If those expectations cannot be recovered, the selection
stays incomplete/resumable and its chart/PDF bytes are kept. Reload feeds and use
**Update to latest** to adopt the current complete plan; already verified files are reused.

### Platform limits

Target modern desktop/Android Chrome and Safari/iOS 18+ (including installed Home
Screen PWAs). The viewer and PDF worker both use PDF.js's bundled compatibility build;
see [Mozilla's browser support notes](https://github.com/mozilla/pdf.js/wiki/Frequently-Asked-Questions#which-browsersenvironments-are-supported).
On iOS, install first and download inside that installed app. Home Screen web apps
have storage separate from Safari tabs and are exempt from Safari's inactivity cleanup
([WebKit's tracking-prevention policy](https://webkit.org/tracking-prevention/#home-screen-web-application-domain-exempt-from-itp)).
On Android, downloads work in Chrome; installing ZLayer from Chrome's menu is optional
and can help Chrome grant persistent storage
([Chrome's persistence criteria](https://web.dev/articles/persistent-storage#chrome_and_other_chromium-based_browsers)). On all platforms,
keep ZLayer in the foreground while downloading; reopen it and select **Resume**
after suspension or termination.
No Background Fetch/Background Sync dependency is assumed. Test actual devices before
release: desktop mobile emulation does not test WebKit, memory pressure, or iOS eviction.

Persistence is a retention request, not reserved disk space. Quotas are estimates and
can exceed free device space. Quota/write failures leave the job incomplete and
retryable; no “Saved” claim is made for files that only reached memory. Browser/user
site-data deletion can still erase everything. Storage is scoped to the app's origin:
downloads on localhost or another hostname do not migrate to `zlayer.fly`.

References: [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/),
[PWA offline data](https://web.dev/learn/pwa/offline-data), and
[browser storage limits](https://web.dev/articles/storage-for-the-web).

## Offline launch and scope

### Shell and source failures

The production build embeds a content-versioned shell inventory into `sw.js`, including
the shell's Settings code, lazy map and PDF viewer chunks, workers, WASM, fonts and icons. Installation
validates the page's release, precaches the assets atomically, then saves the page
as the completion marker. Recovery validates that marker before reporting
readiness; navigation alone never creates it. An incomplete update does not
replace a working shell. Older shells are retained while multiple app windows
are open. A sole window identifies its entry module so the worker can retain that
release and the installed release, then remove obsolete shells without breaking
pending lazy imports.
Chart/PDF storage namespaces do not change with shell releases.

Startup first uses the browser's existing service-worker registration, without
waiting for a network registration or an in-progress update. Reading saved charts
requires an acknowledgement from the worker still controlling the page, independently
of app-shell repair. Regional saves and **Verify saved files** still require a
validated complete application shell because either can repair and recommit a
region. Readiness is checked again on resume rather than treating a previous
page-session success as permanent.

If the active shell's page is unavailable, navigation can use another retained
shell whose page matches its own release. Incomplete installations and mismatched
pages are never fallbacks. That complete retained shell also satisfies full app
preparation, including older clients' unversioned readiness requests used for both
chart reads and downloads. Repair of the active shell proceeds in the background;
concurrent requests share the repair and keep it in the worker event lifetime.
Readiness does not claim that the active shell has been repaired: release inspection
and update activation still require that release's own completion marker.
Neither readiness path bypasses an active local-data reset. After a completed reset,
the current shell must be rebuilt before enabling storage again, even if a retained
shell survives. If no complete shell remains, an online visit is required; saved
chart bytes alone cannot reconstruct application code.

The last validated catalog appears before network revalidation. Cached products remain
usable when another feed, an uncached chart, or a weather request fails. Warnings are
non-blocking. Offline still needs a successful first online installation and saved
data; opening an entirely new area cannot manufacture coverage.

When the browser reports offline, the offline notice covers expected map/chart fetch
failures. Tap or click its body to dismiss it. While online, repeated tile/archive
fetch failures share one notice; dismissing it silences that occurrence until it
clears (including on disconnect). New failures after recovery can warn again.
Dismissed active notices remain in **Settings → Notifications**, including storage,
integrity and renderer errors. See the [notification contract](shared-ui.md#notifications).

Regional saves include published elevation terrain; they do **not** bulk-download
the background basemap or promise current weather.

[Prepared off-airport landing areas](../../src/layers/glide/README.md#delivery-and-validation)
in the packaged feed share the region's verified archive cache and are required for
completeness when the selection includes glide. The legacy polygon-only feed still
uses a separate bounded browsing cache and cannot establish regional availability.
Existing selections without glide keep that scope until **Update to latest**;
Settings labels this omission. Calculated glide ranges remain in memory only.

[AWC Weather](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence)
keeps original source times and cached/unverified labels; Now still expires
interval advisories offline. Weather storage is separate from regional chart
downloads and does not establish current weather or a verified offline forecast.

For forecasts, only successfully retained time/altitude files with a restorable
catalog work offline. Optional save failures leave validated live data usable and report an
incomplete save; failed or cancelled replacements preserve the prior offline
catalog. Preparation is opportunistic, subject to browser eviction and quota,
and does not download every altitude or create a regional weather pack.
The [Forecast downloads setting](../../src/layers/weather-awc/grids/README.md#forecast-download-scope)
controls full-timeline versus selected/adjacent-hour preparation.

The owning guides specify [advisory and catalog persistence](../../src/layers/weather-awc/README.md#acquisition-freshness-and-persistence),
[numeric preparation, recovery and category budgets](../../src/layers/weather-awc/grids/README.md#time-recovery-and-budgets),
[Progs](../../src/layers/weather-awc/progs/README.md), and
[radar/history](../../src/layers/weather-awc/radar/README.md).
Core's [plugin file cache](../architecture/layer-plugins.md#plugin-file-caches)
owns shared acquisition, integrity, retention and publication mechanics.
Full local reset removes weather slots, file/access namespaces and legacy caches.

Viewed basemap resources use the [temporary cache](#automatic-online-cache-expiry);
missing or expired tiles do not disable saved chart overlays. Weather keeps its
observation times and stale/unavailable labels. Downloads
show their FAA cycle; saved means retained, not current or suitable for navigation.
Map-label identifier glyphs are bundled in the application shell. See
[deployment readiness](../development/deployment.md) for the required data-hosting setup.

Known-offline imagery misses settle without a network request. Other requests to
the supported basemap providers have an eight-second deadline, including response
consumption, so an unreachable connection cannot indefinitely delay map startup.
Imagery failures use a plain-language notice; they do not expose provider URLs or
renderer source IDs. Cached imagery retains its existing one-day expiry.

### Browsing and saved editions

Route drafts and waypoint pins survive restarts. **Latest** is the default FAA cycle
mode: online launches discover the newest supported published edition. An explicitly
selected date stays pinned, including existing saved selections from older releases.
Choose **Latest** again to resume automatic selection. Offline launches use saved
catalogs and the last validated date list, with a notice when the list cannot refresh.
Saved catalogs from older releases are discovered without migration.

A failed or incompatible chart-feed refresh cannot replace valid cached chart
metadata. If only the saved browsing catalog remains, its chart identities stay
usable and the refresh notice names that saved edition. When browsing catalogs and
the cycle list are unavailable, startup can instead use the newest committed
regional snapshot. It retains that snapshot's exact metadata and file identities;
missing files remain gaps and repairable downloads. Settings, navigation and saved
plates remain accessible without successful discovery or a new manifest. Restoring
regional metadata finishes before startup declares the chart feed unavailable.
A later successful refresh resumes browsing while regional edition ownership remains
unchanged. These fallbacks do not claim that uncached areas are available offline.

The global date selects the **browsing edition** and the edition for new downloads.
A change-notice cycle can share the preceding raster files and base PDF books while
using current navigation and procedure metadata. Such cycles have distinct saved
region IDs even when their raster root is identical; existing same-edition IDs stay
unchanged. Saving the new cycle reuses matching file URLs/identities and leaves
older saved regions intact. A failed new save cannot activate or replace the older
region. The next full raster edition uses its own source directory. Deleting old
server files neither upgrades saved regions nor guarantees they can repair an
evicted file; publishers must retain current cross-cycle dependencies and follow
the [published-file retention contract](../data/chart-feed.md#publication-and-transport-rules).

Completed regional selections override it both online and offline. Charts, airport
features, details and badges use the same state-boundary ownership masks. Extra
neighboring bytes acquired by conservative download envelopes do not override the
neighboring state's edition. Overlapping saved coverage (including multiple editions
of one state) prefers the newest saved effective date, then publisher build timestamp
and completion time. Different states can therefore display different
saved dates without introducing date controls on every layer. The map badge lists only
saved editions contributing coverage to the current view and disappears outside saved
regions. Automatically cached browsing data does not count as an explicit save. Airport
details show the edition used for their plates and reference data.

### Navigation, open details and recovery

NavData loads each distinct export independently and returns usable features plus
region/product/edition failures. A pending regional map read leaves that layer
empty even if Routes has already loaded its national copy.
Failed saved regions retain ownership and show a gap;
they never borrow a different edition from browsing or another region. An unavailable
browsing export does not prevent healthy regions from loading. Outside saved regions,
the existing offline fallback may use the newest readable saved national export and
identifies its date in the notice. Composed features carry an explicit source key
through search, weather enrichment and MapLibre serialization; their plates use that
source even outside saved coverage. A retired source is reported as unavailable rather
than silently selecting the browsing edition. Opening a card captures its hydrated
feature and workspace read context together. Later activation changes new selections;
the open card keeps its navigation details, TPP catalog and supplement page targets.
Hydration matches feature ID, source identity and edition. Live weather remains free
to refresh, and the selected catalog/files are retained for routine cache cleanup
until the card closes. Partial compositions are not cached as complete:
reconnect, inventory repair and subsequent searches retry missing sources while
reusing successful source requests. Inventory changes propagate within and between tabs;
returning focus alone does not reload saved regions or navigation layers.
Map notices are contextual to visible regions;
search reports partial results without discarding healthy matches.

### Routing and restoration

Routing uses the newest saved national reference export as one coherent graph; it does
not splice airway graphs across regions. The map identifies that route-data edition.
The workspace carries browsing, regional and routing sources explicitly. Selection
identity includes both the shared catalog and the region's file/reference dependencies,
so a same-catalog supplement update refreshes readers. Availability is independent of
that identity. Startup opens committed selection metadata before background health
checks; legacy adoption still requires complete verification before claiming ownership.
Workspace metadata refresh and background health checking each run one pass at a
time, with notifications coalesced into the newest follow-up. Metadata publishes
promptly even if an obsolete health read is slow. Admitted file-read batches settle
before the next health pass starts; cancellation stops subsequent file/reference/
terrain work, including on unmount. Startup never waits for the entire saved-file
inventory to establish committed edition ownership.
Restoration returns healthy bundles and per-record issues separately. A failed legacy
cache read or unreadable record cannot discard another region's committed metadata.
Failed refreshes retain previously known ownership; a successful inventory read that
shows removal releases it. Availability errors also stay attached to the affected region.

### Updates and repair

Activation occurs only after complete verification. Staging or failing an update keeps
the previous snapshot authoritative. Later browser eviction does not change an activated
edition: missing files produce a repair notice and readers retain their exact dated
identities. Legacy selections are adopted only when their files and reference versions
match recoverable catalog metadata; otherwise their bytes remain available for repair.

Switching the browsing date does not update, remove, or cancel saved regional downloads.
Settings shows one row per publisher and region. **Download** and **Update to latest**
revalidate the cycle index and product manifests, choose the latest effective cycle
(09:01 UTC), and include current same-cycle corrections. A stale discovery list or
failed product metadata check leaves the saved selection unchanged and reports the
failure. These actions do not use the browsing date selector.

**Verify saved files**, Resume and Retry retain the exact saved/staged plan, including
its reference identities and books. Verification repairs missing files when their
exact identities remain available; it never silently adopts replacement content.
**Check saved files** only checks local readiness. **Check for updates** refreshes
discovery without changing any saved selection. One shared refresh loads discovery
and book indexes for the list and Update action. Unchanged modern metadata retains
prepared plans; background refresh of the browsing catalog does not start another
download-discovery request. Metadata preservation uses the same bounded lock wait
as download/removal operations, so brief cleanup does not fail a refresh and a long
transfer still produces a retry message. Hidden
Settings does not prepare region plans or scan the saved inventory; reopening
checks current storage again.

An inventory pass shares checks of identical files and national references across
regions. Quota estimation reuses the operation's initial file inspection, including
checking newly added terrain files. Transfers still recheck storage, and activation
always performs a fresh final inspection; cached readiness never survives into it.
If another window changes the inventory during a check, restoration repeats against
the new inventory before finishing. A failed restoration check stops admitting reads
and waits for its outstanding reads to settle before checking the next region, so
failures cannot accumulate background scans beyond the concurrency limit.

The existing dated record format remains readable by older app versions. A cross-cycle
update stages a separate record; a same-record update retains its `previous` selection.
`region-repository.ts` owns staging and activation. Once every dependency verifies,
one IndexedDB transaction activates the new snapshot and retires earlier records for
that publisher/region. Until that commit succeeds, old records and their files remain
selected and protected. After restart, Resume continues the staged plan; unreadable inventory blocks
retirement. Publisher identity comes from dated feed URLs; unknown legacy layouts stay
separate rather than being guessed. An older update cannot retire a newer saved cycle.

File/cache keys retain full dated URLs and content identities. Navigation and TPP
notices can advance while rasters and base books keep their own earlier publication
dates; unchanged dependencies reuse existing bytes. Activation deletes no files.
Unused old bytes become temporary cache, subject to normal reader protection and expiry.
**Remove** removes all saved and staged editions for that publisher/region while
preserving files referenced by other regions or publishers.
Settings can remove unsaved chart/PDF copies while keeping every saved region's files
and files retained by open airport/plate views.

Routine expiry and explicit temporary cleanup also reclaim unreferenced immutable
catalog snapshots under the region lock. Every active, staged and previous plan
retains its snapshot; unreadable ownership blocks cleanup. Legacy records defer
snapshot reclamation until adoption, including while older app windows remain open.
New migration writes create the snapshot and its owner under that same lock.
Open views retain their loaded catalog directly and do not depend on a retired
snapshot record remaining in IndexedDB.

Disk orphan sweeps run at most once per storage context per day; failed sweeps
remain retryable. They hold exclusive locks on idle candidate files, skip active
readers/writers, and inventory receipts once across all candidates. Only remaining
orphans require a legacy-key pass, without opening legacy PDF bodies. A publisher
owns a shared file lease before publication, so it cannot race reclamation. Cleanup
never acquires URL locks while holding those file locks. Normal replacement/removal
still reclaims unused bytes immediately; files held by readers retry serially once
per minute using targeted URL lookups. Clock rollback resets cleanup/access
throttles and gives future access receipts a fresh grace period.
Region removal and temporary-file cleanup use the shared core confirmation dialog.
The region prompt identifies its name and explains that all its saved/staged editions
are removed. Cancel receives initial focus;
Cancel or Escape returns to Settings without deleting files. Removal starts only
after choosing **Remove**, with progress and errors shown in Settings.
Route-corridor downloads and automatic cycle migration remain separate future work.

### Full local reset

Settings → **General → Advanced** is collapsed each time Settings opens. Type `DELETE` to enable
**Delete all local data**. This removes every ZLayer cache (including old app shells),
the offline database (including region/catalog records and AHRS recordings), weather,
route draft, saved map view, panel state, first-visit acknowledgement and
preferences. It unregisters the app's service worker. Browser permissions and the
installed home-screen icon remain browser-managed.

An upgrade's [reset advisory](pwa-updates.md#reset-advisory) can offer **Reset now**
directly, with the deletion consequences in the dialog and no additional typing.
Both entry points use this same reset process. The completion screen uses the
shared B612 typography, themed card and primary **Open ZLayer** action; opening
the app again requires a connection and new offline downloads.

The reset first navigates open workspaces to an isolated reset screen. Workspace
locks, reset-screen acknowledgements and service-worker write tracking prevent
background downloads or page persistence from recreating deleted data. Resident
chart blobs are discarded too, so reviving the worker cannot restore old bytes. A durable
marker keeps the workspace stopped if deletion fails; the reset can be retried.
Another window that cannot stop safely blocks deletion and must be closed. Reset
works offline, but reopening the app and restoring offline coverage requires a
connection and new downloads. Other applications' named storage is left alone.

## Automatic online-cache expiry

The 14-day rule is ZLayer's temporary browsing-cache policy, not a browser storage
limit or an expiration date for region downloads. It runs regardless of whether
persistent storage has been granted. Browser persistence protects against browser
eviction; it does not disable ZLayer's own cleanup, add disk space, or prevent the
user from deleting site data. Settings explains protection in terms of keeping
downloads available offline, with device setup guidance before the request. Pending,
granted, declined and unsupported requests have distinct messages; downloads remain
available without protection. Once protection is granted, the introductory warning
and request button are replaced by confirmation and a reminder about manual deletion.
iPhone/iPad guidance stays visible because Safari and Home Screen downloads are
separate. Temporary-file cleanup and capacity details are expandable; the cleanup
explanation identifies which files are kept and when an internet connection is needed.

After a successful online catalog refresh, an opportunistic sweep runs at most once
per day. FAA charts, PDFs and reference JSON that have been unused for **14 days** can
expire when no selection or open view references them. Existing entries without access
timestamps receive a full initial grace period. Viewing data refreshes its access time;
checking download completeness does not.

The sweep protects all saved dates, paused downloads, staged updates and previous
snapshots retained for rollback. It also protects the browsing catalogs in open tabs
and PDFs open in a viewer. Live Web Locks track those views and release automatically
if a tab crashes. Cleanup shares the regional-download lock, defers during transfers
or offline operation, and fails closed if retention records cannot be read. It leaves
the shell, weather and viewed basemap caches to their own retention policies.

Viewed basemap resources use the separate `zlayers-basemap-v1` temporary cache
and bodyless `:metadata` receipts, so retention inventory never reads tile bodies.
They expire **24 hours after acquisition**, with at most **512 entries**, **64 MiB
of payload**, and **2 MiB per resource**; browser metadata adds overhead. New writes
remove expired entries and the oldest acquisitions needed to stay within those
limits. Clock rollback makes future-dated entries expire. Only readable bounded
responses are cached; opaque or oversized responses remain available from the
network. Optional publication runs after the response becomes available for rendering.
At most four responses may be read/published for caching at once; additional
responses remain usable without queuing copies or delaying rendering.
Basemap tiles are never included in regional downloads or completeness checks.
**Remove temporary map files** clears this cache along with unsaved charts and
plates. Activation and explicit temporary cleanup also remove old basemap entries
from the shared data cache, preserving FAA reference documents.

## Release checks

Use a production build, not Vite's development module graph. Serve over HTTPS (localhost
is permitted for testing). Serve `.js` **and `.mjs`** as JavaScript, `.wasm` as
`application/wasm`, and manifests as `application/manifest+json`. Chart-host CORS must
permit readable GET/HEAD responses. Do not rewrite missing asset requests to HTML.
Revalidate `index.html` and `sw.js`; hashed assets may be served as immutable. Publish
the complete asset set before exposing a new shell, and retain previous hashed assets
for clients finishing an update.

1. In a clean profile, load once, open Settings, and save a small region with books.
   Do not open the PDF viewer before going offline: its first lazy load must work too.
2. Disable network, close/reopen or reload the app, then search an airport in that region.
   Pan/zoom saved VFR and IFR coverage, edit a route, and render a plate and CS page.
   Check that uncached areas warn without breaking search, route editing or saved charts.
3. Interrupt a different download, reload, then retry online. Previously verified files
   must not transfer again. Check pause/resume, failed HTTP responses, quota refusal,
   and another-window lock contention. Include pause/reopen while a stalled cache
   read holds a per-file lock, then verify Resume recovers when the read settles.
   Deleting a saved file must remove “Saved” after
   **Check saved files** and resume must replace only missing data.
4. Save overlapping regions and remove one: the remaining selection must still work.
   Refresh a Chart Supplement within the same FAA cycle without downloading its new
   book. The saved airport must keep opening its previous PDF/page offline. Fail an
   explicit update, restart offline, and verify that the previous book remains usable;
   retry online and verify the new book after another offline restart.
5. Install a new shell release with an older tab open. Both tabs must retain lazy
   viewer access. Check desktop and narrow-screen layout and keyboard dialog dismissal.
6. Repeat cold launch without Internet access on installed Windows, iPhone/iPad and
   Android apps. Include airplane mode, Wi-Fi without Internet access, a large
   mainland book, process termination, and low-storage handling. Do not treat a
   desktop headless pass as device certification. Repeat the reported KVGT download
   past 177 MiB, render the chart, and reopen it offline; record device/iOS version
   and overlapping map, terrain, plate and AHRS activity.
7. In a disposable test profile, save a region, route and AHRS recording, then reset
   with another app window open and the network disabled. Both windows must stop;
   app storage and worker registrations must clear. Inject a deletion failure and
   verify retry completes without reopening the workspace. Reconnect, reopen the app
   and confirm a fresh installation can cache its shell for another offline launch.

Automated tests cover queue recovery, durable completion, overlapping-file removal,
PDF concurrency, content identities and region/book planning. The desktop Chrome
smoke test additionally exercises the built shell, native Cache Storage/IndexedDB,
saved navigation, map imagery and PDF.js without a reachable origin.

Run the committed synthetic-data regression with `npm run test:browser` after
`npx playwright install chromium`. It builds into a temporary directory and needs
no real FAA feed or external service. On systems using an existing Chrome install,
set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to that executable. The suite is also run
by `.github/workflows/verify.yml`; traces are retained for failures.
