# Workspace persistence and restoration

[Documentation](../README.md) / Architecture

The workspace restores user choices before the map and panels become interactive.
Feature owners validate their records and rebuild derived data through the normal
loaders. Saved choices identify what to reopen. The app still has to check
downloads, resolve routes and render the view; sensor sessions have their own
lifecycles.

## Coverage

| Area | Restored state | Owner / storage |
| --- | --- | --- |
| Map camera | Center (including wrapped longitude), zoom, bearing, pitch | `shell/use-map-view.ts`; `zlayers-map-view-v1` |
| Map orientation | North-up / track-up preference; current GPS track is reacquired | `workspace/map/navigation-control.ts`; UI `map-track-up` |
| Appearance | Explicit Light / Dark choice; default Dark; synchronized across windows | `core/theme/preference.ts`; UI `appearance`, version 1 |
| Position source | Device GPS (default) or X-Plane on localhost. Each window reads the choice at startup and acquires fresh fixes. | `core/gps/service.ts`, UI `position-source`, version 1 |
| Layer choices | Chart base and overlay; airports, VFR waypoints, navaids and fixes; fix detail/airspace; METAR, GPS, terrain and obstructions; terrain route/viewport coverage and selected altitude | `workspace/use-map-preferences.ts` with feature-owned decoders; each plugin’s `preferences` record, version 2 |
| Plugin activation | Disabled built-in identities; prerequisites/dependents resolved by the host | `core/layers/use-plugins.ts`; UI `plugins-unloaded` |
| Glide Planner | Main coverage switch, independent airport and off-field coverage switches, glide ratio and start altitude in feet MSL | `layers/glide/preferences.ts`; plugin `preferences`, version 2 |
| Terrain toolbox | Last clearance altitude while elevation coloring is selected | `layers/terrain/controls.tsx`; UI `terrain-last-altitude` |
| Route | Ordered entry IDs, text, feature pins and approach attachments; route summary expansion | `layers/routes/use-draft.ts`; `zlayer-plugin:routes:draft`, record version 2; UI `route-summary-open` |
| Route stash | Named structured route snapshots, stable save IDs and list order; loading replaces the active draft | `layers/routes/stash.ts`; `zlayer-plugin:routes:stash`, record version 1 |
| Recommendations | Open state, aircraft filter, selection scoped to airport pair/data edition/filter, expanded conditions and row limits | `layers/routes`; UI `recommendation-*` / `recommendations-open` |
| Edge panels | Selected left toolbox or stowed state; selected right panel or stowed state | `shell/map-edge-tools.tsx` / `workspace/use-selection.ts`; UI `edge-tool` / `side-panel` |
| Feature details | Feature snapshot and edition identity, selected route entry, Info/Plates/NOTAM tab, navaid identification overlay | `workspace/use-selection.ts` / `workspace/feature-details-panel.tsx`; UI `selected-feature`, `selected-route-entry`, `feature-tab:*`, `identification-open` |
| NOTAM snapshots | Validated bounded airport/navaid snapshots with separate query namespaces and original source times; optional offline fallback, separate from PDF saves | `layers/notams`; `zlayer-plugin:notams:query-snapshots`, schema 1 per snapshot, 2 MiB record cap; legacy `airport-snapshots` remains readable |
| Plate reader | Selected document/approach/edition; original target; actual reader page, zoom, rotation, scroll and fullscreen preference | `layers/plates`; UI `plate-selection`, `plate-view:*` |
| On-map IAP | Exact document URL, optional integrity metadata, edition and original approach target, independently of the reader | `layers/plates/layer.ts`; UI `plate-on-map` |
| Shell | Layers, Settings and its General/Offline/Plugins/Notifications tab, region query/filter/storage details, About and welcome acknowledgement | `shell`; corresponding UI records, including `settings-tab` |
| AHRS presentation | Toolbox selection, fullscreen, upright/flat mount preference | `layers/ahrs/controls.tsx`; UI `ahrs-fullscreen`, `ahrs-mount` |
| Offline inventory and editions | Browsing cycle selection, saved regions and their committed data editions, document caches, recordings | Dedicated IndexedDB/Cache Storage owners; see [offline storage](../features/offline-storage.md) |

Plugin UI keys use `zlayer-plugin:<plugin-id>:<key>` and `{ version: 1, value }`.
This includes routes, plates, AHRS, terrain's last altitude and NavData's feature
tabs. Host UI records (panels, selection, map orientation, activation and shell) retain
`zlayer-ui:<key>`. Core assigns plugin namespaces and performs record I/O; features
own decoding and migration. The [plugin storage contract](layer-plugins.md#persistent-state)
describes isolation and the compatibility reads from former global keys.

## Renamed plugins

NavData recognizes its former `navigation` ID in the disabled plugin list.
The next activation change writes `navdata`. Preferences and detail tabs read
the current namespace first, then the former namespace, then older global keys.
Validated legacy records migrate on read. The station cache can read its
former slot and writes the current slot on refresh.

## Saving and restoration

- Ordinary UI, active-route and layer changes save synchronously in the action, through
  `core/ui/use-persistent-state.ts`. An immediate reload does not need a React
  effect to commit them. Default/fallback values do not overwrite storage merely
  because a component mounted. A valid legacy route is migrated once to preserve
  its generated entry IDs; legacy chart choices and other validated preferences migrate into their owner’s
  namespace on read. Unknown record versions are ignored. High-frequency plate
  gestures and remembered terrain altitude coalesce optional view-state writes and
  flush on exit; their owning plugin guides define these exceptions. Dynamic
  feature-tab and plate-view records have explicit retention bounds; selections
  and saved drafts are outside those limits.
- Route-stash mutations acquire a Web Lock before reading and writing the shared
  list. Success is shown only after storage accepts the write; contention or
  unavailable coordination leaves saved routes untouched. Open stash dialogs
  refresh on storage events, and edits reject a changed or removed save. The dialog's
  unfinished name/text and open state are session-only. See [route persistence](../../src/layers/routes/README.md#persistence-and-compatibility).
- Manual camera writes, including explicit GPS centering, happen at movement
  completion. Automatic GPS following coalesces writes on a fixed two-second deadline, so continuous flight cannot
  postpone persistence indefinitely. Page hiding and teardown cancel the deadline
  and flush the live camera, including unfinished movements, without rerendering
  the workspace. Reader scroll/zoom writes are debounced and flushed
  on page hiding/unmount, sampling the live scroll position even if the final
  scroll event is still queued. These gesture paths avoid localStorage on every frame.
- Left toolboxes start stowed when no valid saved selection exists. Saved open or
  stowed choices still restore. A stowed panel retains its selection and stays
  stowed after reload. Existing installations without a right-panel record use the prior selection-based
  default. Missing selections cannot leave an active empty right panel.
- Plates and AHRS use the shared `core/ui/panel-surface.tsx` presentation primitive.
  Panel visibility and the feature's saved fullscreen preference remain separate:
  stowing releases native modality without erasing that preference. Presentation
  changes keep the same mounted reader/instruments; the primitive creates no new
  persistence keys and does not clear feature selection when disabled.
- New plate selections retain their exact catalog resource for displayed-page NOTAM
  context. Missing legacy context does not block the PDF or substitute a new edition.
  NOTAM filters, raw disclosures and the reader bar's expansion are session state;
  disabling the provider withdraws demand without changing the PDF view. A saved
  NOTAM tab falls back to Info while unavailable and restores when re-enabled.
- Plugin activation saves at action time without changing feature visibility
  preferences. The existing `plugins-unloaded` key retains disabled identities for
  compatibility. New built-ins default to enabled; stored disabled identities are
  validated and expanded to include dependent plugins before attaching anything.
  Runtime failures leave saved enablement intact. Failed activations and their
  required dependents stay detached. Failed bridge connections instead leave the
  consumer loaded but degraded, preserving its working features and connections.
  Settings offers retry without resetting preferences or restarting healthy plugins;
  degraded consumers retry only their failed connections.
  Connections owned by workspace scopes show a separate workspace notice with a
  targeted retry. Recovery keeps the map and healthy connections alive; ending a
  scope clears its failures. Connection failures and retry state are never saved.
  Disabling retains routes, plate selection/reading state and downloaded artifacts;
  re-enabling restores UI and map attachments without replaying a previous camera fit.
  A disabled plates plugin does not block startup waiting for PDF restoration.
- The on-map IAP is rebuilt from its exact PDF through the verified document
  cache, including offline when available. The original approach target is
  independent of the reader's browsed page. Its PDF is retained against automatic
  cache cleanup while the overlay is selected. Canvas pixels, map source objects,
  menu coordinates and progress/error states are never serialized.
- Restoring an IAP does not fit the map, dismiss another reader, clear the selected
  feature, or change the active panel. Explicit **Show on map** still fits the
  approach. **Hide IAP from map** clears the saved choice. Cancellation prevents a
  late restore from reviving a hidden plate or replacing a newer one, and releases
  its canvas. The restore status banner disappears once the plate is ready.
- [Startup](workspace-startup.md) waits for IAP restoration to finish or fail. Failure keeps
  the selection and shows **Retry IAP** and **Hide IAP from map**. The existing
  slow-start escape remains available. A missing PDF never silently substitutes a
  different approach or data edition.
- Corrupt UI records and unavailable/full storage leave session controls usable.
  The stash preserves unreadable saved records and reports an error instead of
  overwriting them; it cannot confirm a save when persistent storage fails.
  [Full local reset](../features/offline-storage.md#full-local-reset) clears all of these app
  keys and caches. UI persistence does not guarantee against browser eviction.

## Deliberate boundaries

Search text, unfinished route text fields, manual METAR/TAF station choices, the selected Glide map point, context menus, gestures,
loading/errors, notification dismissals, feature-list scroll positions, and pending confirmations are
session state. AHRS calibration, test mode, entered initial heading, live attitude,
GPS fixes and active recording do not resume after reload. Saved recordings have
their own recovery lifecycle.

These records are local to the browser's storage partition, without cloud sync.
Presentation preferences use the last write to each record across windows.
The active route draft stays local to the open editor until an edit. A changed
stored record prompts a choice between loading it and keeping the local draft.
This synchronous check cannot serialize simultaneous writes. The
[Routes persistence guide](../../src/layers/routes/README.md#persistence-and-compatibility)
describes the choices and the separate Web Lock used for Route Stash.
The stash refreshes open lists across windows as described above. Feature records remain
independent, without a transaction across the entire workspace.
Per-feature and per-document presentation records currently remain until full
reset; there is no age-based pruning of those small UI records.

When adding a layer or changing a panel, update this table, validate new fields
independently, preserve explicit false/zero/null choices, and cover reload plus
explicit removal. Tests should also exercise async failure, stale completion,
offline restoration and camera preservation when those lifecycles apply.

`test/e2e/workspace-persistence.spec.ts` and `workspace-restore.spec.ts` cover the
composed workspace in the configured Chromium suite; these specs are not selected
by the WebKit graphics matrix. `test/plate-persistence.test.ts`,
`map-preferences.test.ts`, `map-view.test.ts`, `route-persistence.test.ts` and
`ui-state.test.ts` and `plugin-storage.test.ts` cover validation, migration, action-time writes and cancellation.
