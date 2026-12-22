# Documentation

[Open ZLayer](https://zlayer.fly/) · [Features and getting started](https://zlayer.fly/about/)

Each built-in plugin keeps its behavior, algorithms and validation guides beside
its implementation in `src/layers/<plugin>/`, starting with `README.md`. This index
links those [plugin guides](#plugin-guides) alongside shared application contracts,
project direction and history under `docs/`.

Start with the principles, then read the guide for the part you are changing.
Architecture, data and feature guides describe current contracts unless a section
explicitly says **planned**. The roadmap tracks implementation status and future work;
product proposals describe intended experience. Dated verification records apply
only to the source, build and environment recorded.

## Start here

1. [Project overview and quick start](../README.md): run the app and understand its scope.
2. [Direction and principles](product/direction.md) and
   [engineering guide](development/engineering.md): preserve the design philosophy
   and recovery invariants before changing behavior.
3. [Local development](development/local-development.md): configure data sources,
   understand compatibility constraints and choose verification commands.
4. [Architecture](architecture/overview.md), then
   [layer plugins](architecture/layer-plugins.md): follow runtime ownership and
   find the source modules responsible for a change.

AI contributors also have a short repository entry point in [AGENTS.md](../AGENTS.md).
The same engineering and feature contracts apply to human and AI contributors.

## Find the guide for your task

| Task | Read first | Follow through |
| --- | --- | --- |
| Add or change a workspace feature | [Plugin authoring](architecture/layer-plugins.md#adding-a-product) and the [feature guides](#features-and-interface) | [Workspace restoration](architecture/workspace-persistence.md), [shared UI controls](features/shared-ui.md#shared-controls), [layout and typography](features/shared-ui.md) |
| Change shared controls, dialogs or layout | [Shared UI and layout](features/shared-ui.md) | [Panel lifecycle](architecture/layer-plugins.md#stowable-panels), [installed-app Back navigation](features/pwa-back-navigation.md) |
| Change a feed, schema or data loader | [Data contracts](data/contracts.md), [chart feed](data/chart-feed.md) | [Source access policies](data/sources.md), [resource identity and recovery](development/engineering.md#recovery-and-source-identity) |
| Change routing or procedure geometry | [Routes](../src/layers/routes/README.md), [approach geometry](../src/layers/routes/approach-geometry.md) | [SID/STAR source limits](../src/layers/routes/terminal-procedures.md), [coverage and unresolved cases](../src/layers/routes/approach-coverage.md) |
| Investigate an info server alert | [Check the service](../tools/info-server/README.md#check-the-service) | [TFRs](../tools/info-server/maintenance.md#tfr-alerts), [NOTAMs](../tools/info-server/maintenance.md#notam-alerts), [weather](../tools/info-server/maintenance.md#weather-failures) |
| Debug offline data, stale state or restoration | [Offline storage](features/offline-storage.md), [workspace persistence](architecture/workspace-persistence.md) | [Committed-snapshot rationale](adr/0005-offline-snapshot-authority.md), [PWA updates](features/pwa-updates.md) |
| Investigate rendering, memory or device failures | [Graphics compatibility](verification/graphics-compatibility.md), [memory and resources](verification/memory-resources.md) | [Responsive checks](features/shared-ui.md), [retained evidence](evidence/README.md) |
| Verify or release a change | [Verification commands](development/local-development.md#verification) | [Deployment contract and remaining release gates](development/deployment.md) |
| Clean up after a feature or refactor batch | [Periodic repository cleanup](development/local-development.md#periodic-repository-cleanup) | [Documentation ownership](#keeping-the-docs-useful), [evidence retention](evidence/README.md#retention-rules) |
| Add, consolidate or remove tests | [Maintaining test coverage](development/local-development.md#maintaining-test-coverage) | [Graphics/browser matrix](verification/graphics-compatibility.md), the owning [plugin guide](#plugin-guides) |

## Product and direction

- [Direction and principles](product/direction.md): the enduring design choices.
- [Product brief](product/brief.md): user needs, experience principles, scope,
  non-goals and performance budgets; includes planned capabilities.
- [Roadmap](product/roadmap.md): implemented baseline, remaining work and acceptance criteria.
- [Appearance and colors](features/shared-ui.md#appearance-and-colors): implemented light/dark derivation and settings.
- [Color-system plan](product/color-system-plan.md): original redesign proposal and remaining migration/audit work.

## Development

- [Engineering guide](development/engineering.md): simplicity, ownership and recovery rules.
- [Local development](development/local-development.md): setup, proxies, configuration and tests.
- [Deployment](development/deployment.md): static-host contract, release gates and rollout checks.
- [Docker hosting and staged migration](development/deployment.md#docker-hosting-and-staged-migration): Caddy, pre-cutover HTTPS checks, data continuity and renewal handoff.
- [Info server](../tools/info-server/README.md) covers local setup, data sources and refresh times. See [weather routes and storage](../tools/info-server/weather.md), [diagnostics and tests](../tools/info-server/maintenance.md) and [backend deployment](../tools/info-server/deployment.md).

## Architecture and design

- [Overview](architecture/overview.md): publisher/client boundaries, runtime, rendering and chart I/O.
- [Layer plugins](architecture/layer-plugins.md): authoring, registration, lifecycle, optional integrations and map/panel contributions.
- [Workspace persistence and restoration](architecture/workspace-persistence.md): saved records, ownership and deliberate session-only state.
- [Workspace startup](architecture/workspace-startup.md): loading screen and usable-workspace readiness.

## Data and publisher contracts

- [Source register](data/sources.md): provenance, access policies and adapter readiness.
- [FAA chart feed](data/chart-feed.md): publication layout, identity, caching and compatibility.
- [Client data contracts](data/contracts.md): schemas, runtime validation and persistence formats.

## Features and interface

### Plugin guides

Every plugin's `README.md` is its entry point. Longer design notes and validation
guides stay in that same folder or its implementation subfolders.

| Plugin | Guide and supporting docs |
| --- | --- |
| Charts | [Selection, rendering and MBTiles](../src/layers/charts/README.md) · [Rendering benchmark](../src/layers/charts/benchmark.md) |
| NavData | [Catalogs, procedures, search and details](../src/layers/navdata/README.md) · [Airport priorities](../src/layers/navdata/airport-priorities.md) · [Fix display](../src/layers/navdata/fix-display.md) |
| METAR/TAF | [Reports, nearby stations and freshness](../src/layers/metar-taf/README.md) · [24-hour history](../src/layers/metar-taf/README.md#station-history) |
| AWC Weather | [Advisories and forecast timeline](../src/layers/weather-awc/README.md) · [PIREPs/AIREPs](../src/layers/weather-awc/pireps/README.md) · [Progs and pressure](../src/layers/weather-awc/progs/README.md) · [Radar](../src/layers/weather-awc/radar/README.md) · [Forecast grids](../src/layers/weather-awc/grids/README.md) · [Winds and temperatures](../src/layers/weather-awc/grids/winds.md) · [Source limits](../src/layers/weather-awc/grids/README.md#source-meaning-and-limits) |
| Plates | [Airport plates, document viewer and georeferenced overlays](../src/layers/plates/README.md) |
| NOTAMs | [Airport, navaid and plate notices](../src/layers/notams/README.md) · [TFR chart](../src/layers/notams/README.md#persistent-tfr-chart) · [NMS collector](../src/layers/notams/collection.md) · [Source comparison](../src/layers/notams/source-comparison.md) · [Validation](../src/layers/notams/validation.md) |
| Routes | [Editing and recommendations](../src/layers/routes/README.md) · [NavLog altitudes](../src/layers/routes/profile.md) · [Forecast winds](../src/layers/routes/winds.md) · [Airspace](../src/layers/routes/airspace.md) · [Radials, IDs and export](../src/layers/routes/radial-distance-plan.md) · [SID/STAR previews](../src/layers/routes/terminal-procedures.md) · [Approach geometry](../src/layers/routes/approach-geometry.md) · [Approach coverage](../src/layers/routes/approach-coverage.md) |
| Glide Planner | [Airport, ownship and selected-point ranges](../src/layers/glide/README.md) · [Off-field candidates](../src/layers/glide/README.md#off-airport-landing-candidates) |
| Terrain | [Route/viewport elevation, sources and verification](../src/layers/terrain/README.md) |
| Obstructions | [FAA DOF symbols, demand and lifecycle](../src/layers/obstructions/README.md) |
| Ownship | [GPS aircraft and device checks](../src/layers/ownship/README.md) · [Shared core GPS service](architecture/layer-plugins.md#shared-gps-service) |
| AHRS | [Instruments, calibration and estimator](../src/layers/ahrs/README.md) · [Recordings](../src/layers/ahrs/recording.md) · [Validation](../src/layers/ahrs/validation.md) |
| Ruler | [Distance, magnetic bearings and cruise estimates](../src/layers/ruler/README.md) |

### Shared application behavior

- [Public product page, README and search/AI discovery](features/product-discovery.md).
- [Offline storage and regional downloads](features/offline-storage.md).
- [PWA releases and update prompts](features/pwa-updates.md),
  [installed-app Back navigation](features/pwa-back-navigation.md).
- [Shared UI and layout](features/shared-ui.md),
  [typography](features/shared-ui.md#typography),
  [date, time and currency labels](features/date-time-display.md),
  [bundled map glyphs](../public/fonts/README.md).

## Verification and device limits

- [Graphics compatibility](verification/graphics-compatibility.md): rendering requirements and browser matrix.
- [Memory and resources](verification/memory-resources.md): limits, investigations and preprocessing opportunities.
- [October 6 rendering preparation measurements](verification/render-preparation-2026-10-06.md): Terrain, Plates, Glide and AWC Weather burst profiling and implementation decisions.

Plugin-specific validation lives with its plugin, including
[approach coverage](../src/layers/routes/approach-coverage.md) and
[AHRS validation](../src/layers/ahrs/validation.md) and its regression inventory.
These guides distinguish validation requirements from dated results. Current
device and flight checks are listed in [deployment readiness](development/deployment.md).

## Decisions

ADRs preserve why a design was chosen. Later implementation changes belong in the
current guide and should be linked from the affected ADR without erasing the original rationale.

- [0001: Map renderer and basemap direction](adr/0001-map-stack.md)
- [0002: Raster charts and interactive reference data](adr/0002-aeronautical-charts-and-reference-data.md)
- [0003: Product layer runtime](adr/0003-product-layer-runtime.md)
- [0004: Offline packages and procedure documents](adr/0004-offline-packages-and-procedure-documents.md)
- [0005: Committed offline snapshots](adr/0005-offline-snapshot-authority.md)

## Reviews and evidence

- [October 3 plugin profiling](verification/memory-resources.md#scoped-plugin-profiling-2026-10-03): retained Terrain, Glide, weather and AHRS comparisons from the completed review.
- [Evidence](evidence/README.md): retained audits and images, their purpose and retention rules.

Put resolved findings and lasting guidelines in the relevant feature, architecture
or engineering guide. Keep dates, hashes, scope and limitations with the evidence
supporting them. Use the roadmap for current implementation status. Scratch scans
and intermediate downloads belong in ignored `tmp/` or outside the repository.

## Keeping the docs useful

- Give each contract one owning guide. Other pages may keep a short summary with
  a direct section link; keep the detailed rules in the owning guide.
- Keep plugin behavior, algorithms, design notes and validation in
  `src/layers/<plugin>/`; link supporting docs from that plugin's `README.md`.
- Keep shared application behavior in `docs/features/`, host architecture in
  `docs/architecture/`, shared formats and publisher boundaries in `docs/data/`,
  and cross-plugin/browser investigations in `docs/verification/`.
- Keep deployment examples portable. Machine names, origin IPs, cloud accounts,
  SSH targets, installed paths and live rollout records belong in the ignored
  private operations checkout. Public guides own hosting contracts and reusable
  configuration; see the [deployment boundary](development/deployment.md#public-configuration-and-private-operations).
- Keep proposals visibly planned and update the roadmap when implementation status changes.
- Put one-off validation writeups in ignored `tmp/`. Keep executable checks in tests,
  source provenance with fixtures, and concise findings or reproduction steps in
  the owning guide; completed work does not need a separate validation report.
- Remove routine test counts, rerun logs and obsolete status summaries once their
  useful lessons are in current guides or regression cases. Retain measured
  comparisons only with the source, method and limitations needed to interpret
  them; see the [evidence retention rules](evidence/README.md#retention-rules).
- When consolidating, follow [Editing for clarity](#editing-for-clarity) and update
  inbound links and this index.

### Editing for clarity

These docs guide future implementation by people and Codex. A wording change must
preserve the requirements and the evidence behind them.

- Name the component, action and condition. Keep technical terms when they make a
  rule precise; replace slogans and vague abstractions with observable behavior.
- Preserve requirement strength (`must`, `should`, `may`), scope, prerequisites,
  exceptions, units, thresholds, failure cases, rationale and unresolved findings.
  Keep measured results, unverified claims and planned work distinguishable.
- Before removing a repeated point, locate its full statement in the owning guide.
  Move any unique detail there first, then replace the duplicate with a short
  summary and a direct section link. Similar wording about different components,
  sources or lifecycles can describe different rules; check the scope before merging.
- Keep a local warning or exception when readers need it to interpret or carry out
  the surrounding instructions. Entry-point summaries and dated evidence can repeat
  a current rule for context. Retain the evidence's original conditions and result.
- Avoid em dashes in prose. Preserve the meaning of UI labels and source strings;
  when the character itself matters, identify it as `U+2014` or describe the label
  without presenting altered text as an exact quote.
- Review the diff against the original for lost meaning, not just shorter wording.
  Confirm that each removed requirement or finding is still stated at the linked
  destination, and check local file links and heading anchors after moving text.

See the project [license](../README.md#license) for documentation and source terms.
