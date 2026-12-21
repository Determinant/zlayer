# Airport plates and offline documents

[Documentation](../../../docs/README.md) / Plugins / plates

The [core plugin bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication)
exposes the public `open` command, `opened` notification and applicable map context actions.
The workspace observes `opened` to select the reader panel. Data-only catalog readers
remain usable independently of the viewer plugin’s enablement.
`data.ts` owns `procedureSelection`, used by the airport list and route pickers
to carry the same document target and edition metadata into the viewer.
The saved selection retains only the airport ID and procedure ID, name and kind
alongside that target and edition. Older selections with extra catalog fields
remain readable. Restoration checks the document source, dates, supplied digest
and page bounds.

Airport lookup rejects conflicting ICAO or FAA codes. Agreement on both
outranks a partial match when one code is missing. Only features without
typed codes use legacy procedure aliases. Equal best matches leave the
affected plates unavailable and show a warning. Chart Supplements use the
published FAA ID, falling back to a distinct legacy ident only when that ID
is absent. The online and saved readers retain all pages for that airport.

The airport picker, exact-page PDF.js viewer, whole-file document cache and regional
downloads are implemented. [Offline storage](../../../docs/features/offline-storage.md) defines the current
download, quota, integrity and readiness contract. Route-corridor selection and atomic
cycle migration below remain planned.

Caching an opened plate covers that document only. Mark a region ready for
offline use only after verifying every required file.

The optional [NOTAM plugin](../notams/README.md#plate-notam-bar) contributes an
expandable, scrollable red bar and procedure-row counts. On maps up to 300 px tall,
the airport picker puts the procedure type and NOTAM status on one line when
they fit, with the procedure name on its own line above. Workspace composition
obtains its data API through the bridge; Plates retains PDF lifecycle ownership.
New `ProcedureSelection` values pin the catalog resource. `page-context.ts` resolves
the displayed book page through that exact catalog, URL/hash and page index, carrying
airport FAA/ICAO IDs, procedure/amendment metadata and that airport's catalog entries
for per-reference coverage checks. Each immutable catalog has one lazily built
volume/page index of active procedures, weakly held for its lifetime. Each lookup
still verifies the exact book identity and preserves all shared-page matches.
Approach, departure, arrival, takeoff minimums,
DVA and radar minimums support matching context. A shared minimums page exposes only
airport/section choices explicitly indexed to that physical page. Opening a catalog
entry selects its section; paging elsewhere requires choosing that page's section.
No context is inferred from a nearby page or inherited from the previous airport.
Contexts share the airport's original catalog procedure list so NOTAM coverage is
reused across plate rows and reader updates; the matcher excludes deleted entries.
Missing or ambiguous ordinary targets report matching unavailable. Unresolved PDF
named destinations remain unavailable until an exact page can be established.
Legacy selections still open their PDF; reopening from
the catalog supplies the missing pin. No newer edition is silently substituted.
While the pinned catalog loads, the bar reports loading. A failed fetch exposes
**Retry plate catalog** and retries on reconnect or reader reactivation, without
reopening the PDF. Obsolete loads cannot replace the displayed selection's context.
The NOTAM guide describes parsing, applicability and source freshness. Expanding or
refreshing notices leaves the reader, PDF worker and view state mounted.

## Contents

- [Publisher-owned indexing](#publisher-owned-indexing)
- [One viewer, every source](#one-viewer-every-source)
- [IAPs on the map](#iaps-on-the-map)
- [Document identity and reuse](#document-identity-and-reuse)
- [Planned route packages and cycle migration](#planned-route-packages-and-cycle-migration)
- [Verification](#verification)
- [References](#references)

## Publisher-owned indexing

`faa-regs` owns FAA d-TPP discovery/normalization and publishes a hashed
`tpp/catalog.<sha256>.json` and `tpp/manifest.json` under a dated chart directory.
ZLayer resolves the active catalog through the manifest,
which retains:

- cycle/effective interval, volume, state/city and FAA/ICAO airport identifiers;
- original chart code, sequence, procedure ID, name and PDF filename;
- amendment, user-action/change-notice fields and source URL;
- normalized grouping, bound-volume section/printed page, and validated zero-based
  PDF page index where available;
- airport-specific named destinations in shared minimums documents.

Unknown chart codes stay visible as Other. Named destinations are separate from the
download URL: fragments select a location, not a different file or checksum. For example,
`sw2to.pdf#nameddest=(PAO)` targets Palo Alto within a shared takeoff-minimums PDF.

`npm run build:procedures` in `faa-regs` catalogs every current FAA record and indexes
the original combined volumes available locally; `build:charts` includes that stage.
It does not download one PDF per airport. Each record retains the individual FAA link
as well as its available book target. Advertised targets must resolve during publishing;
the client never guesses page indexes from printed numbers or extracted text.

Chart Supplements use independent `cs/catalog.json` metadata generated from FAA d-CS
XML and original books. Their 56-day edition can span two TPP cycles. Books alone do
not supply airport/page lookup; publish the index too. Mid-cycle TPP changes can
point at the current `CN` volume while unchanged procedures use an earlier regional
book. Target volume IDs, not the airport's regional volume ID, determine which PDF
the viewer and offline planner use.

## One viewer, every source

The airport **Plates** tab groups procedures by type. Airport diagrams come first,
followed by Chart Supplement entries; supplements also appear at VFR-only airports.
TPP and supplement metadata load independently so one failed source does not hide the other.
Results remain tied to the selected airport and exact catalog resources; changing
editions hides the previous results immediately, before replacement requests finish.
Continuations such as `ANAHEIM TWO, CONT.1` share one list row with the first
chart when their procedure UID matches and every page is consecutive in the same
indexed volume. The row shows the page count and opens at the first page; the
reader's page control reaches the remaining pages. An individual-only continuation,
missing page or mismatched UID stays visible as its own row.

A row opens a slide-in dialog immediately. While PDF.js and the document load,
the reader shows a skeleton. When download progress is available, a bar replaces
the skeleton and spans the reading area between its margins. The status appears
centered above the bar.

`use-pdf-viewer.ts` owns the document lease, target-page resolution and serialized
page rendering. `viewer.tsx` owns reader gestures, saved view state and map placement
actions.

- File acquisition uses core's [shared transfer framework](../../../docs/architecture/layer-plugins.md#file-downloads),
  including exclusive scheduling, bounded disk writes and failed-file cleanup.
  Plates owns PDF validation and progress presentation; it has no separate transfer queue.
- Hosted books open at their validated page index.
- Individual FAA fallbacks use the same viewer, through a narrow FAA-only proxy.
- Shared minima open at the named destination or validated page.
- Only the current page renders; closing/changing documents cancels obsolete rendering.
  Document-load, target-resolution and page-render failures release the PDF.js loading
  task and worker; cleanup rejections do not create an unhandled promise rejection.
  Removing the display canvas on close, replacement or render failure zeroes its
  dimensions immediately, releasing its backing store independently of DOM garbage
  collection. Stowing keeps the mounted reader and bitmap available for reopening.
- A newly opened plate fills the available reading width at 100% zoom and starts
  at the top; taller pages scroll vertically. The width fit follows panel resizing,
  fullscreen and rotation. A stable scrollbar gutter keeps vertical overflow from
  repeatedly changing the fitted width. Height-only layout changes reuse the rendered
  bitmap while the reading area remains visible; width, page, rotation, zoom and
  pixel-density changes still render at the required resolution. Saved zoom and scroll position take precedence when
  reopening a plate.
- Reading controls inherit core's B612 button type and line height, with 14px
  values and 11px secondary labels using the shared muted color. They stay on one
  line with 44px targets. In narrow
  readers, the **Page** button opens previous/next navigation and **Open original**;
  Escape, Back or tapping outside dismisses the picker. The side reader's offline
  status remains visible below the controls. The percentage is a **Reset plate view** button:
  it restores 100% width fit, the original orientation and the top of the current
  page, keeping the selected page and fullscreen mode.
- Two-finger pinch and trackpad gestures change viewer zoom from 50–400%, anchored
  at the gesture within native scroll bounds (a page that fits cannot scroll past
  its edges). The current bitmap previews the movement; PDF.js redraws after
  release. Ctrl/Meta-wheel uses the same anchored bitmap preview; a burst ends
  after 150 ms without a zoom change. Ordinary wheel scrolling stays native, and
  modified wheel events suppress browser zoom inside the loaded viewer.
  Compact zoom controls leave room for **Rotate 90° clockwise**, which
  turns the page in quarter turns and refits it at the selected zoom, starting at
  the top of the rotated page. The PDF's original orientation is preserved as the
  starting point. Selection, page, zoom, rotation, fullscreen and scroll position restore locally.
  Per-plate view settings retain the 160 most recently written field records across
  documents and editions (five fields per fully saved view). Older optional view
  settings are pruned, including legacy duplicates; selected and mapped plates
  are separate records and are never evicted by this view-state limit.
  See [workspace persistence](../../../docs/data/contracts.md#workspace-persistence) and
  [gesture checks](../../../docs/features/shared-ui.md#plate-modal-regression-checks).
- The side reader is non-modal, so the map stays usable. Its core-owned
  `PanelSurface` enters native modal presentation only in fullscreen, handling
  initial focus, keyboard containment and Escape. The existing edge-panel host
  supplies stowing, slide transitions and tab focus; explicit close restores the
  opener or its airport tab.
- The header's **Enter full screen** control expands the viewer to the browser
  viewport, with a compact title and touch-sized reading controls. Page, zoom and rotation
  stay selected, and the fitted page resizes when the device rotates. **Exit full
  screen** or Escape restores the panel; **Close plate** dismisses either mode.
  This works inside the app without requiring the browser's Fullscreen API.
  On maps at most 300px tall, the side reader uses the full map height. When the
  reader itself is at most 400px tall, a compact header and footer leave room for
  the PDF even when the map is taller and the panel has vertical insets. Short
  readers at least 400px wide place cache status beside the reading controls,
  preserving PDF space when returning from fullscreen in phone landscape.
- Side-panel, stowed and fullscreen presentations retain the same mounted reader
  and canvas. Stowing keeps page, zoom, rotation and scroll, and a pending download can finish
  without reopening the panel. The first Escape/PWA Back leaves fullscreen; the
  next stows the side panel. Explicit close clears the selection; disabling the
  plugin releases the reader while keeping saved selection and reading state.
- Source link and effective interval are available in the standard panel and hidden
  in full screen to leave more room for the plate. “Open original” is explicit;
  the app never substitutes the browser's PDF renderer for its own viewer.

ZLayer presents the authoritative page, not an interpretation of minimums or operational
advice. Unselected books are not eagerly loaded on map startup; a restored reader
or on-map plate can load its exact saved book. Every airport using a book shares its
content-addressed URL; the selected page is independent of that cache key. Pacific
procedures and supplements pointing at the same book likewise share one stored file.
Mutable Chart Supplement metadata coalesces concurrent reads, then revalidates on
later opens and main-catalog refreshes. A cached offline fallback or failed legacy
snapshot preservation is retried on the next read. Committed region snapshots keep
their exact targets and books until an explicit verified update activates.

FAA PDF fallback needs same-origin/CORS-readable delivery. Vite provides
`/faa-procedures/<cycle>/<filename>.PDF` locally; production needs the equivalent
restricted proxy. Military HIGH procedures can be individual-only even with all TPP
books hosted, so the proxy is not merely a temporary missing-upload workaround.
See [deployment readiness](../../../docs/development/deployment.md).

## IAPs on the map

Open an approach from an airport's **Plates** tab and select the **Show on map**
map icon in the header, immediately left of the full-screen button.
The viewer closes and the map fits the plate at the workspace's intended bearing,
including the held bearing while browsing or waiting for GPS track. The fit pauses
GPS following until Follow or Center aircraft. The georeferenced plate remains
part of the map and rotates with it. Only one IAP can be shown: a new
selection replaces the previous overlay once its geographic data and image are
ready. Opening or closing the normal PDF viewer leaves the current overlay alone.

Right-click or long-press inside the plate to open the shared map menu. Applicable
weather inspection and nearby navigation entries appear alongside its actions.
**Show plate panel**
opens that overlay's exact plate and edition in the reader, restoring its saved
reading state while keeping the overlay and map view. **Hide IAP from map** removes
the overlay. Opening or dismissing the menu leaves the plate in place;
Escape, moving the map or clicking outside closes the menu. Once the plate is ready, no status
banner covers the map. Panning, pinching and gestures outside the plate retain
their normal map behavior. The overlay restores after
reload from its exact saved PDF/approach target, including offline when the PDF
is cached. Restoration preserves the saved camera and other panels; explicit
hiding clears the saved overlay. A failed restore offers Retry/Hide and retains
the selection. Cancelled work cannot replace a later selection or revive a hidden
overlay; an already-started shared download may still finish caching. See the
[saved workspace inventory](../../../docs/architecture/workspace-persistence.md).

Placement comes from the selected PDF page's embedded geographic viewport,
control points and projection, including the FAA's Lambert Conformal Conic data.
The plate retains its printed content; geographic alignment applies to the
plan view, not the profile, minima or inset diagrams. The client does not infer
placement from the airport location. Missing, ambiguous, unsupported or
inconsistent metadata leaves the normal viewer available and preserves any
existing overlay.

PDF.js extracts only the selected page for the lazily loaded metadata reader.
The raster is reprojected to Web Mercator with a mesh, with at most 4,194,304
pixels (16 MiB of RGBA data) per canvas and 3,072 pixels per side. The temporary
PDF render canvas is released after reprojection. Replacing or removing an
overlay releases its canvas and map source. The same verified PDF cache supports
offline reuse; a selected overlay retains its document against automatic cleanup.

The 24 × 24 reprojection mesh runs in batches with a soft 4 ms budget, yielding
through an event-loop task so input and cancellation can run. Each pair of
triangles completes together; only the completed canvas is published. Cancellation
releases both preparation canvases. This bounds mesh submission bursts, not PDF.js
rendering or deferred GPU work. See the [preparation measurements](../../../docs/verification/render-preparation-2026-10-06.md).

The reader and map restoration share one live PDF.js document and worker for the
same URL, SHA-256 and byte length, even when displaying different pages. Sharing
only the cached Blob is insufficient: PDF.js allocates a book-sized backing buffer
for each range-backed document. Closing either consumer releases only its own
reference; the last consumer retires the parser and destroys its owned worker.
New parser creation waits for all retiring tasks to settle; cancelled waiting opens
never create workers. Each task receives an explicitly owned public `PDFWorker`,
which is destroyed even if PDF.js task cleanup rejects. If worker termination
itself fails, parser admission fails closed. An unsettled teardown continues to
block replacement allocation while callers retain cancellation; active readers of
other books are unaffected. No private PDF.js worker internals are used.
Publishing a completed map image
does not wait for worker teardown. Session failures remain observable after the
document opens: pending PDF reads stop with the original error, the reader leaves
its busy state, and map restoration exposes Retry/Hide. Closing one consumer still
leaves the other consumer's reads active. PDF.js 6.3.289
provides the fixed page-extraction implementation; the earlier 5.4.624 release
fails on null references in real FAA pages.

`test/plate-georeference.test.ts`, `test/plate-map.test.ts` and
`test/e2e/plate-map.spec.ts` cover placement validation, single-overlay lifecycle,
stale work, reopening the reader and explicit removal from the right-click/long-press
menu, panning, unsupported pages and offline reuse. `test/e2e/plate-menu.spec.ts`
covers keyboard navigation and dismissal focus. The existing plate rendering,
fullscreen and pinch tests cover the PDF.js upgrade.

## Document identity and reuse

Hosted books are keyed by published SHA-256 and size; individual FAA URLs include
the procedure export version. An individual fallback saves only that PDF, with actual
length and a locally computed integrity receipt, which is not a publisher checksum.

New downloads are fully verified before PDF.js receives them. Reuse checks the stored
PDF's type, header and length and uses a matching integrity receipt; missing or
mismatched receipts require hashing again. Concurrent opens share the download;
live readers and map restoration also share their PDF.js document through
`pdf-document.ts`, without transferring a reader-owned buffer.
If the browser reports `NotReadableError`, the reader shows **Local PDF unreadable** and
offers **Retry plate**. Keep the entire button visible above the footer at
320 × 568. **Retry IAP** reopens the saved approach after a failed map restore.
Both actions check the saved book first.
An already-started whole-file download may finish caching after its viewer closes.
Invalid responses are rejected; verified downloads replace them without deleting
a concurrent repair. Cache-age bookkeeping never delays opening a document.
Cache-write failure still permits online viewing,
but never an “Available offline” claim. Expired documents retain their actual interval.

Regional saves reuse these same files and always include applicable TPP/CS books and
required individual plates. They do not create duplicate document blobs. An advertised
but unresolved book page blocks completeness; an intentionally individual-only record
is handled through its FAA PDF. See [offline storage](../../../docs/features/offline-storage.md) for verification,
shared-file removal and device testing.

When published for the saved edition, the region also retains coded approach routes,
entries and fixes. A new route can be planned offline: attach an approach to an airport,
choose a published entry or VTF, switch approaches, and draw the selected route without
opening that approach online first. Existing regions need **Update to latest** to acquire
approach data added after their download. See [anchored approaches](../routes/README.md#anchored-approaches).

## Planned route packages and cycle migration

A future **Save route offline** action should inventory departure, destination,
alternates and a configurable corridor: chart coverage/zooms, reference/search data
and applicable procedures. Optional weather snapshots must retain their real times
and ordinary stale/expiration behavior. This is selective, not a nationwide preload.

Regional saves already capture immutable local catalog/reference identities and
activate a staged update only after verification, retaining the previous selection
on failure. **Update to latest** now applies that lifecycle across cycles for a saved region.
Future route packages and automatic cycle migration should reuse it,
recording route/coverage identity and schema compatibility alongside product intervals
and artifact identities. Reuse shared files instead of copying cache namespaces.
See [ADR 0005](../../../docs/adr/0005-offline-snapshot-authority.md) for the remaining publisher and
storage-record proposals.

Route drafts and exact feature pins already survive restart. Settings can remove
unsaved chart/PDF files, and automatic cleanup protects saved and active data.
Shareable route URLs, corridor selection and automatic cycle migration remain future work.
Cached launch must stay interactive throughout background refresh and migration.

## Verification

A successful online open must reopen offline through PDF.js, including approach,
named-minimums and supplement pages. Test cancellation, corrupt bytes, denied storage,
source failures and keyboard focus. Complete regional saves must also survive restart
and browser eviction checks; see [release checks](../../../docs/features/offline-storage.md#release-checks).
The repeated-open/close browser regression checks six cycles of real PDF worker
creation/termination and verifies that each detached display canvas has zero
dimensions. Stow regressions verify that deliberate live-reader reuse remains intact.

## References

- [FAA d-TPP catalog](https://www.faa.gov/air_traffic/flight_info/aeronav/productcatalog/DigitalProducts/dtpp/)
- [FAA d-TPP XML definitions](https://aeronav.faa.gov/d-tpp/Metafile_XML_Definitions.pdf)
- [PDF.js viewer parameters](https://github.com/mozilla/pdf.js/wiki/Viewer-options)
- [PDF.js named-destination API](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib-PDFDocumentProxy.html)

Map installation errors retain the prepared canvas and show **Retry IAP** /
**Hide IAP from map**. Retry installs that same image without reloading the PDF.
Only a successfully installed source and layer become inspectable; partial
resources are independently released. Recovery of an already fitted image does
not repeat the camera action. Replacement releases the previous canvas, so an
installation failure shows the error control until retry or hide.
