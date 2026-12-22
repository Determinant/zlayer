# NOTAM validation

[NOTAMs](README.md) / Validation

Use the [regression cases](#regression-coverage) and [release matrix](#release-qualification-matrix)
to plan checks. Dated results apply to the source samples and builds described in
each section. [Source questions](README.md#open-source-questions) remain open.

- [Collector reliability](#server-reliability-audit-2026-10-05)
- [Frozen 1,000-airport corpus](#frozen-1000-airport-regression)
- [Presentation audit](#broad-airport-presentation-audit) and [sample](#presentation-coverage-sample-2026-10-05)
- [Local implementation evidence](#local-implementation-evidence-2026-10-04)

## Acceptance criteria

The collector, matcher, detail tabs and plate integration are implemented.
The [staging results](collection.md#staging-evidence-october-4-2026) and
[first production collection](collection.md#production-verification-october-5-2026)
establish initial access. Source qualification and release checks remain open.

| Area | What to verify |
| --- | --- |
| NMS | Authenticate in staging and exercise required endpoints within budget. Keep sanitized D/FDC, lifecycle, schedule, multipart and complete-load fixtures. Resolve continuity and identity questions and measure limits. |
| Collector | Verify full local data, daily reconciliation, three-minute deltas, durable admission, generation checks, shared guards, local reads, health, credentials and proxy setup. Test restart, gap recovery and weather isolation in the shared process. |
| Parser and matcher | Require evidence and exact edition/page context for positive and negative matches. |
| Airport tab | Check registration, tab order, saved preferences, shared controls, D/FDC, raw text, offline and failure states. |
| Plates | Check actual page, row counts, scrolling disclosure, independent PDF lifetime and cleanup on disconnect. |
| Release | Run local checks, review reference hardware and devices, compare sources at matching times and scope, and check deployment readiness. |

## Verification

### Regression coverage

- `test/notams-navaid.test.ts` covers retained NASR station/accountability
  identities, component associations, unmatched-record preservation, navaid
  snapshots from restored server generations, raw source issues, separate query
  namespaces and the real client request paths. `test/notams-delivery.test.ts`
  covers navaid GET/HEAD through the listener without FAA acquisition;
  `test/notams-ui.test.ts` checks the two-tab composition and absent-provider
  behavior. These focused Node checks do not establish browser layout correctness.
- `test/notams-storage.test.ts` exercises actual scoped storage through save,
  client recreation, offline restoration and refresh, including count/byte bounds,
  future source times, clock rollback, rejected updates, denied writes and multiple
  windows merging under a held lock. Legacy airport saves coexist with mixed
  airport/navaid saves; current-cache entries take priority at equal check times
  and the restoration capacity limit. `test/notams-tfr-storage.test.ts` covers TFR
  rollback, reactivation, cross-window regression, read-only restoration and
  cancelled saves. Core record tests cover unavailable locks/reads, queue timeout,
  cancellation and output validation.
- `test/notams-us1000.test.ts` replays every delivered record in the frozen
  October 5 and October 15 1,000-airport commercial/GA captures through the current parser and both React
  reader paths. It checks source integrity, value bindings, evidence and mapped
  content preservation. A separate obstruction inventory checks point coordinates,
  map publication and every reviewed omission. It runs in `npm test`; see the
  [frozen corpus contract](#frozen-1000-airport-regression) for provenance and limits.
- `test/notams-corpus.test.ts` retains 24 complete captured records from 21 airports,
  with independent expectations for field/category assignments, alternatives,
  note actions, qualified closures and conservative fallbacks. It also checks
  source-span, numerical/lexical and rendered-content preservation; deliberate
  content corruption verifies that the audit detects lost clauses and changed facts.
- `test/notams.test.ts` covers conservative flairs, supported schedules and validity,
  procedure identity and ILS/LOC aliases, exact page context, saved/offline state,
  refresh deadlines and cancellation across activations. Captured FDC rendering
  pairs cover collection-to-parser-to-plate matching in both arrival orders,
  unchanged raw text/evidence spans and rejection of conflicting translations.
  Mixed IAP headings cover independent targets and unsupported target review candidates.
- `test/notams-matching.test.ts` pins the cycle 2610 catalog and captured record
  identities, checks complete expected plate sets and rejects wrong scopes/editions.
  It covers hidden sibling misses, partial category coverage, shared catalog
  coverage and source replacements, shared-page section choices, first-part
  boundaries and the airport-list fallback. The offline inventory is
  diagnostic evidence rather than a generated semantic oracle.
- `test/notams-tfr-server.test.ts` covers isolated detail failures, independent
  publication and withdrawals, original retained-detail ages through restart,
  unchanged-index revalidation, legacy unknown ages, complete recovery and durable
  backoff without a request per failed member.
  `test/notams-tfr-scheduling.test.ts` exercises clustered deadlines with slow
  queues, repeated 90-notice rounds and restart, independent index publication,
  interleaved index checks and withdrawals, immediate durable detail publication,
  and failed early rechecks after index shrinkage. HTTP delivery and storage tests cover same-index cache
  invalidation and rejection of older detail evidence across tabs.
  `test/notams-tfr.test.ts` validates partial snapshots and unconfirmed map/detail
  state, including the live detail-age deadline. Browser regressions cover
  stale/offline/failed collapsed plate counts, unmatched-source review, recovery,
  unknown schedules and individual source access for unavailable/unmappable TFRs.
- `test/notams-ui.test.ts` checks rendered Active/Check timing/Upcoming sections,
  effective-start transitions, removal of the Upcoming flair, and plate grouping
  that keeps upcoming matches after current review candidates and prioritizes FDC
  within each applicability group without changing airport order. These are markup
  and timing checks; browser layout remains part of the release matrix.
- `test/notams-priority.test.ts` checks airport priority against supported closures,
  navaid outages, other effects and misleading mentions. The browser priority
  regression covers independent timing sections, newest-issued and stable-ID ties,
  missing issue times, and classification/subject/search filtering.
- `test/notams-presentation.test.ts` covers runway-specific minimums and alternatives,
  flat/wrapped local-format text, exact values and source retention, unsupported
  qualifications, contradictory validity and bounded fallback. UI tests also check
  shared airport/plate rendering and complete raw source disclosure.
- `test/notams-minima.test.ts` covers category-specific altitude/height and visibility,
  circling/sidestep and fix scope, source notation and footnotes, attached exceptions,
  unknown/contradictory syntax, and note edits that must not expose old values as
  operative minima.
- `test/notams-readable-text.test.ts` covers prose casing, English-word navigation
  identifiers, airport names, exact coordinates/reference codes, punctuation and
  unknown tokens. The shared browser case also checks missed-approach prose and
  unchanged raw disclosure in both airport and plate views.
- `test/notams-formats.test.ts` and its 55 captured examples cover the expanded
  commercial/GA corpus formats, document state boundaries, field/value/category
  binding, exact source evidence, permanent FDC equivalence and rejected source
  ambiguities. Deliberately swapped fields, units and scopes must fail the
  independent audit. The browser suite checks compact units, newline scopes,
  conditional RVR, shortened climb stages and raw character escapes at 320/1280 px.
- `test/notams-format-variants.test.ts` retains complete October 15 source records
  for alternate declared-distance headings, plural minima and compact categories,
  omitted obstacle subjects and malformed relative annotations. Independent expected
  values and deliberate category, field, runway and scope mutations check the
  extensions without rewriting the source. Conditional minima and incomplete
  amendment headings remain conservative fallbacks.
- `test/notams-interpretation-variants.test.ts` covers the remaining navigation,
  military subject/effect, complete transport, route-code, equipment-minimums,
  visibility spelling and displaced-threshold context families. It includes
  independently specified meanings and failures for changed source identity,
  interval, code, components, coordinates, qualifications and document scope,
  plus airport-wide and runway-specific RVR sensor status.
- `test/notams-flairs.test.ts` covers distinct amendment summaries, complete-scope
  facility combinations, retained procedure names, specific interpretation causes
  and mapped status preservation independent of badge selection. The mapped audit
  must reject lost status even if an outage badge still exists.
- `test/notams-obstacles.test.ts` covers exact coordinate/height parsing, rejected
  ambiguous positions, FDC points without AGL, timing qualifiers and independent
  reader leases. `test/notams-map.test.ts` covers immediate hiding on stow,
  delayed source acceptance, replacement coalescing, failures and teardown.
- `test/notams-areas.test.ts` covers source circle radii, polygon closure and
  dateline wrapping, station alignment, late reference data, service footprints,
  malformed/ambiguous boundaries, GPS altitude qualifications,
  source preservation and renderer-acknowledged coordinate abbreviation. Browser
  coverage verifies overlays, filter/stow lifetime, restoration after map detachment
  and separate From/Until rows on a narrow screen.
- `test/notams-artcc.test.ts` replays 27 U.S. ARTCC and 27 published FIR scopes, including
  oceanic and island scopes, with pinned navigation references and reviewed
  omissions. It checks geometry, source/readers and the supplied ZOA 6/7169 and
  Bull Fire cases. `test/notams-coordinate-recovery.test.ts` checks corroborated
  hemisphere repair, numeric carries, ambiguous tokens and source-point handling.
  The [fixture contract](../../../test/fixtures/notams-us-artcc/README.md) owns
  capture provenance, geometry counts, reviewed omissions and replay instructions.
- `test/notams-server.test.ts` covers AIXM variants, durable admission, generation
  restoration, bulk-to-delta publication, cancellations, failed replacement recovery,
  equivalent raw representations, checksummed source issues, legacy incomplete-checkpoint
  replay, candidate cleanup, unchanged-delta reuse and weather HTTP isolation. A
  26-hour simulated collection exercises persistent ambiguity, independent airport
  updates, restarts, transport/truncated-response failures and daily reconciliation;
  this is deterministic regression coverage, not a live FAA reliability measurement. The historical
  `test/fixtures/notams-fdc-renderings.json` retains the three October 5 production
  FDC conflict pairs, with no credentials or deployment metadata. Regressions cover
  both arrival orders, supported subject/interval wrappers, real-content rejection,
  saved-failure recovery, restart and subsequent deltas without resetting bulk quota.
  Cancellation-retention cases include an old source revision cancelled recently,
  sparse replay, restart with a pending bulk bridge, and expiry of old inactive records.
- `test/notams-source-comparison.test.ts` covers the October 12 OBBI distribution
  variants, complete-envelope versus record-bound authority, every Q qualifier,
  independent body/translation annotations, retained warnings, AIXM chunk decoding,
  sparse replay and authenticated recovery with unchanged source clocks and quota.
  The [source-comparison contract](source-comparison.md) records its authority and
  supported transformation boundaries.
- `test/notams-representation.test.ts` checks lexical source spans, bounded
  single-layer decoding, envelope states, multi-location/altitude fields,
  independent compact/spaced marker combinations, multipart and FDC envelopes,
  encoding/format combinations, sparse replays, explicit comparison outcomes
  and recovery of the October 9 retained pairs. The October 11 RKTI pair exercises
  compact-marker and qualified surface-code corrections through collection, authenticated restore,
  HTTP diagnostics and readiness, alongside spacing-only recovery with unchanged
  clocks and quota. Changed restrictions and unknown
  representations remain unresolved. The military and N81 pairs also participate
  in XML replay and restart regressions.
- `test/notams-fdc-continuations.test.ts` qualifies the N81 and DBN continuations
  against current local/ICAO evidence, retains N81's cancelled predecessor
  solely as transport evidence, and exercises the SRE/N94 and MEB/TIX families.
  It checks arrival order, bounded wrappers, raw source preservation, sparse
  replay, PWA source selection, changed instructions/values, incomplete or stale
  witnesses, malformed boundaries and truncated source issues.
- `test/notams-reconciliation.test.ts` also replays the retained corpus conflicts
  and the October 6 source pairs in
  [`notams-source-renderings-2026-10-06.json`](../../../test/fixtures/notams-source-renderings-2026-10-06.json).
  Those pairs retain omitted/partial schedules and body line wrapping, including
  SJC 10/027. Regressions check both arrival orders, sparse replays, shared native
  evidence, genuine schedule/content disagreements and recovery across XML deltas
  and restarts without changing source boundaries or request admission.
  [`notams-cancellation-2026-10-06.json`](../../../test/fixtures/notams-cancellation-2026-10-06.json)
  retains CZYZ G3595/26 with a cancellation later than its unchanged source revision.
  The same replay checks cover its restoration and exclusion from active notices;
  cancellation cases also cover fractional timestamp ordering and newer revisions.
- `test/notams-collection.test.ts` covers unfamiliar representations, lifecycle
  ambiguity, order/duplicate independence, bounded evidence overflow, scope unions,
  sparse-version constraints, daily reconciliation and wire completeness guards.
  They also cover two-day cancellation retention through bulk absence, later
  cancellation evidence in either arrival order and the exact expiry boundary.
- `test/notams-admission.test.ts` covers concurrent reservations/backoff, rapid
  failed-auth restarts, interrupted dispatch, slow writes, stale completion receipts,
  normal request spacing/token reuse, legacy admission migration, numeric and
  HTTP-date backoff, checksummed budget/checkpoint corruption, failed writes,
  content-route restrictions, strict UTF-8 and standalone collector shutdown.
- `test/notams-delivery.test.ts` covers 10,000 canonical-query reads sharing one
  serialization, 1,000 concurrent gzip consumers sharing one encoding, status-aware
  invalidation, count/byte eviction, oversized evidence, lossless JSON, strict
  queries, real slow HTTP readers and health availability under local overload.
  Cold airport reads and 1,000 repeated scheduler ticks cannot add FAA calls.
- `test/e2e/notams.spec.ts` covers source conflicts in airport/plate views, raw
  versions, offline retention and unaffected-airport coverage, plus airport
  filters/raw disclosure, optional providers,
  shared requests, actual-page changes and catalog recovery without PDF reacquisition,
  the single staging notice, offline/stowed demand, narrow scrolling/collapse,
  semantic flair colors and contrast in both themes. Departure cases check separate
  runway alternatives, readable-label search and unchanged raw text at 320/393 px;
  shared airport/plate cases cover structured blocks with expanded text spacing.
  Approach cases also verify distinct note actions, exact raw text, and identical
  minima typography in the airport card and plate reader.
  A real MapLibre case checks temporary obstacle symbols, filter changes, stow,
  plate collapse/page changes, map remount and plugin disable/re-enable while
  ordinary DOF symbols remain independent.

### Server reliability audit, 2026-10-05

This records the implementation audit and its subsequent focused validation;
it does not qualify long-term source availability or a complete daily live cycle.
The older collector repeatedly rejected the captured equal-revision FDC
renderings. The 79,090-record checkpoint
still had `incompleteReason: revision-conflict` and an unchanged source watermark;
the status label reflected a real collection stall. The central background/local
read architecture remains appropriate, but making one source disagreement reject
every independent update was an incorrect failure boundary.

The redesign accounts for unresolved IDs explicitly and continues independent
updates. The wider audit also corrected concurrent admission writes, token attempts
across restart, loss of backoff on response-cancellation failure, dispatch delays
around durable writes, unauthenticated checkpoint metadata, older-full-snapshot
erosion of newer observations, UTF-8/member byte limits, standalone shutdown and
unbounded repeated response construction/compression. The
[collection contract](collection.md#collection-and-delivery) lists the limits
that stop processing when the collector cannot verify a response.

Evidence from the audited tree:

- An offline replay of all 79,090 captured production records reconciled all three
  captured FDC pairs, retained an unfamiliar issue alongside an independent update,
  and verified version-2 publication, restart and unchanged admission history.
- The deterministic 26-hour simulation covered 520 scheduled rounds, restarts,
  persistent per-record uncertainty, transport/truncated-response failures and a
  daily full reconciliation. It checked monotonic watermarks and request spacing.
- At captured production record volume, 2,000 real local HTTP requests with 32
  concurrent readers made zero source calls. Measured query/health p95 was 31/14 ms;
  event-loop p99 was 15 ms. Restoration took 644 ms. Peak process RSS was 613 MiB,
  including the replay harness's retained source copy. One scheduled empty-delta
  round then made exactly one token and one data request through fake transport.
  Separate stalled-reader tests verified local 503 admission and reachable health.

The built worker was checked with fake bootstrap/delta transport; API/artifact
readiness was checked separately with NMS disabled. Deployment acceptance
requires advancing complete checkpoints, complete airport content coverage, and
restart recovery that preserves source timestamps and the NMS admission journal
without extra source requests. The graphical TFR snapshot and its separate
admission state must also survive handoff and restart. Release identity, activation
timing and host-specific rollout results belong in private operations.

The October 5 browser run predates later fixture repairs and does not establish
current pass/fail status; use the [verification commands](../../../docs/development/local-development.md#verification).
Sustained combined native-weather/NMS capacity and a complete live daily
reconciliation remain unqualified by this audit. The validation environment used
an 8 GiB memory limit; the
checked-in systemd unit defaults to 4 GiB, so that observation does not qualify
the default capacity. The separate graphical
TFR adapter has independent durable admission and validation. Its additional
targeted server tests cover exclusive ownership, backoff through rapid restarts,
partial-detail recovery, admission corruption and shutdown; those results are
separate from the NMS-specific evidence above.

Continue inspecting advancing `checkedAt`/`watermark` through daily reconciliation
and subsequent restarts. Monitor source age beyond six
minutes, incomplete collection continuity, unresolved/unscoped counts, failure
codes and `nextAttemptAt`; process liveness alone is not NOTAM readiness. Do not
try to repair stale status by resetting source time, deleting quotas, or adding a
second collector.

### Frozen 1,000-airport regression

`test/fixtures/notams-us1000/` retains the October 5, 2026 commercial/GA capture
(October 6, 01:30:54–01:34:52 UTC): 1,000 airport snapshots and all 19,469 delivered
records, including DOMESTIC, FDC, INTL and MIL classifications. The JSON manifest
records the original capture endpoint/time, airport identities and counts, and a
SHA-256 digest of the uncompressed payload. `snapshots.jsonl.gz` stores one complete
snapshot per line in manifest order, compressed to about 3 MB. It preserves every
source field and translation, empty-airport snapshots, feed/coverage status, and
the 12 source conflicts with their 24 variants. Conflicts remain separate from
the delivered records; they are not promoted to resolved notices for the audit.

`test/fixtures/notams-us1000-2026-10-15/` retains a second complete capture of that
same airport cohort from October 15, 17:04:52–17:06:28 UTC: all 19,369 records,
including FAA-only airport identities and empty snapshots, from one ready source
generation with complete collection/content coverage and no source issues. Its
separate manifest and compressed payload preserve source hashes and capture times.
The shared replay runs both dates. The October 15 replay additionally requires a
recognized subject for every record and a complete typed navigation interpretation
or explicit ILS-category restriction for every NAV record. Its remaining heading
warnings must identify an actual missing source amendment; facility-dependency
warnings must retain the parsed navigation fields. These assertions do not turn
missing chart equipment/fix dependencies into resolved applicability or claim that
every prose clause has a numeric interpretation. The October 5 obstruction inventory
below remains tied to its original source; the second capture does not rewrite it.

The sample combines operational public-use land airports in the 50 states and DC
using FAA FY2025 Terminal Area Forecast activity and October 1, 2026 NASR identities.
Selection uses the best rank across total operations, GA operations, and itinerant
GA plus air taxi, with deterministic activity/identifier tie breaks; display order
uses total operations. This retains the earlier 500 GA airports and includes major
commercial airports such as SFO, LAX and DEN. Activity is a coverage proxy, not an
official FAA popularity ranking. Published FAA/ICAO pairs are retained, including
airports without an ICAO identifier. The original ranking CSV and capture reports
remain local audit artifacts; the test only needs the frozen snapshots and manifest.

Run just this corpus with:

```sh
npm run test:notams:corpus
```

The ordinary `npm test` glob also includes it, so `npm run verify` and the automatic
CI verification job run it without a separate opt-in. It performs no downloads,
FAA calls or browser launches and does not read `tmp/`. Records are audited one
airport at a time with the capture's fixed review clock. Assertions cover fixture
integrity and exact cohort/counts, schema validity, unchanged source snapshots,
source spans and flair evidence, numeric/word preservation, independent structured
value bindings, and both ordinary and mapped React readers. Failures identify the
airport, record ID, revision and failing audit.

The obstruction replay independently inventories all 4,976 `OBST` notices:
4,957 publish point markers, four publish areas and 15 remain text-only. Thirteen
of those have ambiguous or uncorroborated coordinates; two only point to another
notice. It also inventories 47 other explicit obstruction-coordinate reports:
45 depict, while two crane descriptions remain inside an open missed-approach
instruction scope. The test independently decodes every accepted point's exact
source span and checks map output, including 37 notices with exact 60-second
carries. `obstructions.json` pins counts and every omitted ID/revision with its
reviewed reason. `obstruction-references.json` pins the necessary navigation
subset, retaining all alias candidates and the full published source hashes.
No fixture source records were rewritten to repair coordinates. The pinned
[omission inventory](../../../test/fixtures/notams-us1000/obstructions.json) owns
individual IDs and reasons; punctuation alone cannot close instruction scope.

These are broad preservation and supported-format coverage, not an assertion that every notice has a
complete structured interpretation. Unsupported wording may correctly remain
prose, and the reader replay preserves its captured source conflicts. The separate
`test/notams-reconciliation.test.ts` exercises the exact retained conflict pairs
through collection in both arrival orders, duplicate replay and authenticated
restart, checking raw evidence, source times, valid cancellations and unchanged
admission. It follows those repaired records through XML delta replay, empty
updates, backoff, airport response caching and another restart. It also verifies
that changed core content and truncated evidence stay unresolved and an incomplete
collection cannot become complete merely by repairing records. The focused corpus/formats/semantic
tests retain independent expected meanings and deliberately corrupted examples;
keep those tests when extending this replay. Do not replace them with generated
parser-output snapshots or weaken an audit to make unfamiliar wording pass.

The cycle 2610 [baseline inventory](validation/2026-10-05-matching-audit.json) and
[follow-up inventory](validation/2026-10-05-matching-fixes.json) retain source hashes,
per-heading outcomes and remaining catalog discrepancies. A content-preservation
pass does not establish complete plate associations.
The fixture also retains the complete byte-identical published cycle 2610 catalog
in `plate-catalog-2610.json.gz` (about 1.4 MB), with its uncompressed hash/size and
source URL in the manifest. Keeping airports outside the cohort preserves exact
shared-page section context. `test/notams-matching.test.ts` checks independent
captured match sets, scope/identity negatives, amendment conflicts and shared pages.
`tools/audit-notam-matching.ts` replays catalog-entry matching offline and inventories
every recognized heading, including misses hidden by a matching sibling. Its
successful exit means the inventory completed, not that every match is correct.
Reproduce the inventory without network access:

```sh
node --import=tsx tools/audit-notam-matching.ts test/fixtures/notams-us1000 test/fixtures/notams-us1000/plate-catalog-2610.json.gz /tmp/notam-matching.json
```

The follow-up inventory retains 19 unassociated headings in 16 notices, including
three notices with a matching sibling. Missing titles, SA authorization differences,
unknown amendments and dependency gaps remain explicit; no catalog metadata is
inferred from a PDF inspected during a review.

`tools/pack-notam-corpus.ts` packages an existing sequential capture offline:

```sh
node --import=tsx tools/pack-notam-corpus.ts CAPTURE_DIRECTORY NEW_FIXTURE_DIRECTORY
```

The input contains `manifest.json`, `capture.json` (capture times, review clock,
endpoint, and each airport's FAA/ICAO identity, record/issue counts and original
`snapshotSha256`) and `snapshots/<faaId>.json`. The packer validates every original
hash, schema, identity and count, copies all source content without parsing or
filtering, and refuses to overwrite an existing destination. For an intentional
refresh, review a new capture and its source issues, package a separate candidate,
then review the manifest/cohort and focused semantic cases before replacing the
fixture and its explicit test counts. Tests never recapture or update expectations.
To inspect the retained data, use `gzip -dc test/fixtures/notams-us1000/snapshots.jsonl.gz`.

### Broad airport presentation audit

The [structural inventory](validation/2026-10-05-structural-audit.json) and
[semantic inventory](validation/2026-10-05-semantic-audit.json) cover all of the
FAA's top 100 airports by CY2025 passenger boardings, plus eight GA airports.
The dated [airport manifest](../../../test/fixtures/notams-airports-2026-10-05.json)
retains ranking provenance and explicit FAA/ICAO pairs. Recheck rankings and airport
identities when changing the sample; do not infer every ICAO identifier with `K`.

Run from the repository root, choosing a new capture directory:

```sh
node --import=tsx tools/capture-notams.ts test/fixtures/notams-airports-2026-10-05.json /tmp/notam-capture
node --import=tsx --import=./test/helpers/assets.ts tools/audit-notams.ts /tmp/notam-capture /tmp/notam-audit.json
node --import=tsx --import=./test/helpers/assets.ts tools/audit-notam-generations.ts /tmp/notam-generations.json /tmp/notam-capture /tmp/notam-next-capture
node --import=tsx --import=./test/helpers/assets.ts --test --test-isolation=none test/notams-corpus.test.ts
```

Capture reads the prepared info-server API with at most three concurrent requests;
it neither acquires FAA data nor forces refreshes. It refuses to replace an earlier
capture. Audit validates the snapshots, counts every retained classification,
checks source spans/values/words and shared React rendering, and emits per-airport
coverage, feed health, failures and a frequency-ranked fallback inventory. Recognized
display aliases are explicit in the audit. `notam-value-audit.ts` independently
checks structured label/value/category bindings, approach and runway scope,
aircraft branches, ordered climb stages and declared distances. Mapped-entry audits
check retained operational text as well as the actual React rendering with raw
disclosures excluded. Mutation tests prove that swapped associations and deleted
qualifiers fail even when the numerical multiset is unchanged. Captured golden
cases separately cover obstacle outages, source prefixes, facility effects,
conditional instructions and ambiguous fallback families.

These checks still do not prove route applicability or completeness of FAA
collection. The generation command rejects stale/degraded/mixed captures,
different airport cohorts, content failures and repeated source generations. It
requires at least two fresh, complete, distinct generations and reports newly seen
record versions separately. A new capture timestamp alone is not temporal coverage. The October 5 semantic
captures contained the same degraded generation and added no record versions;
that retained evidence does not complete this temporal qualification.
Keep unsupported clauses visible; never supply missing altitude types, gradient
units, RNP labels or ambiguous radio-altitude/multipart meaning to improve counts.

### Presentation coverage sample, 2026-10-05

At 18:25 UTC, cached production airport queries using both FAA and ICAO selectors
returned 4,331 retained records: 1,880 domestic, 575 FDC, 1,851 international and
25 military. The 40 airports were KATL, KDFW, KDEN, KORD, KLAX, KJFK, KSFO, KSEA,
KLAS, KMCO, KMIA, KCLT, KPHX, KIAH, KBOS, KEWR, KMSP, KDTW, KPHL, KLGA, KBWI,
KDCA, KIAD, KSLC, KSAN, KTPA, KPDX, KSTL, KBNA, KAUS, PANC, PHNL, KSJC, KOAK,
KSMF, KSCK, KTEB, KHPN, KAPA and KCVH. Reads used the shared cache and did not
initiate FAA acquisition. International notices can represent the same underlying
notice as domestic/FDC records; these counts are not independent operational events.

The FDC set included 365 IAP, 134 SID, 44 ODP and 15 STAR notices. Reviewing
recurring numeric-normalized clause patterns exposed missing MDA/DA-height pairs,
category-specific visibility, note actions, whitespace before amendment ellipses,
and conditional/footnoted minima. These forms informed invented regression fixtures
and were compared with [FAA's published NOTAM examples](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/appendix_a.html).

After the changes, replay produced 420 structured minima/visibility blocks across
235 FDC IAP notices and 160 labeled instruction blocks across the FDC set. All
4,331 records replayed without source-object mutations; all 835 emitted minima
blocks across classifications preserved the source numeric sequence. This checks
values and formatting, not operational applicability or universal grammar coverage.
Remaining fallback examples include omitted altitude labels, `DA/RVR/HAT` triplets,
radio-altitude shorthand, reversed height notation, misspelled visibility labels,
joined clauses without delimiters and ambiguous continuations after note edits.
Those retain the complete source wording in the main view. General domestic notices
still rely on scoped flairs and source paragraphs; the new numeric model is for
procedure amendments, not an arbitrary NOTAM decoder.

A subsequent casing replay against the same sample changed ordinary prose in 3,558
records. Case-insensitive whole-string comparisons retained every word, number,
punctuation mark and space in all 4,331 bodies; records remained unmodified and the
835 structured-minima numeric checks still passed. This casing evidence is separate
from structural coverage: unrecognized abbreviations and tokens remain uppercase.

Focused Node and Chromium checks cover these derivations and both themes/hosts;
this sample does not complete full verification or installed-device qualification.

### Local implementation evidence, 2026-10-04

Replaying the saved KSJC staging airport response derived specific tags for all
30 D/FDC records. These observed source forms informed the grammar and synthetic
fixtures; the replay did not establish operational completeness. Browser checks
used invented notices and a synthetic three-page PDF, without FAA acquisition.
See the [staging full-load and delta results](collection.md#staging-evidence-october-4-2026).
These samples do not qualify shared deployment capacity or complete the
broader release matrix below.

### Release qualification matrix

Parser/matcher fixtures must cover D/FDC, unknown fields/keywords, whitespace, multiple
procedures, runway suffixes, RNAV Y/Z and GPS/RNP, ILS/LOC combined titles,
SID/STAR revisions/transitions/continuations, amendment mismatches, broad scopes,
pointers, multipart gaps, scoped `NA`/`U/S`/`CLSD`, exceptions, and failed parsing
that retains readable/raw text. Include incidental runway/procedure mentions as
negative cases, plus supported/unsupported schedules and UTC boundaries.

Collector tests must cover token expiry/renewal failure, 200-with-errors, redirect/path
forms, expired content, malformed/truncated/oversized compressed/XML responses,
empty/overlapping deltas, out-of-order revisions, duplicate IDs, cancellations/
replacements, clock skew, persisted quota, corrupt checkpoints, partial writes,
concurrent readers, and outages beyond lookback. Rebase/checklist comparisons
require established completeness and permitted request cadence.

Full-dataset tests must cover previously unqueried airports, every delivered
classification, upcoming notices, cancellations missing from an earlier faulty
generation, older bulk snapshots, changes during reconciliation and incomplete
bulk loads. Prove that a reconciled full sync repairs drift without regressing
newer records; that partial loads/capacity failures retain the preceding dataset;
and that full pulls, deltas, failures and restart share the same durable budget.
Query-cache eviction and generation changes must preserve local coverage and
invalidate obsolete empty results without source calls.

Server integration tests use fake NMS transport, clocks and temporary state. Prove
that many airport/health reads and disconnected clients cause no FAA requests;
that disabled/misconfigured NMS, failed OAuth, corrupt state and parsing failure
leave weather routes available; and that restart, overlapping refresh calls,
shutdown, credential rotation and release handoff preserve request admission.
Exercise `GET`/`HEAD`, strict routing, safe errors, no-baseline versus complete
empty results, generation-pinned reads, and cold/warm state with the weather
cache independently replaced. Validate proxy paths and the built worker layout.
Cover FAA-only, ICAO-only and paired selectors, non-`K` aliases, catalog-ID rejection,
duplicate records across selectors, conflicting airport context and complete zero
results for valid airports without notices. Query input never creates alias mappings.
Run a combined bootstrap/forecast workload within the deployed CPU/memory limits
to qualify sustained production capacity; normal unit passes do not establish it.

Browser regressions must cover timing-section order and counts, effective-time
transitions, filtering across sections, theme contrast and wrapping, third-tab
keyboard order, airports without plates, saved-tab compatibility, disabled providers,
simultaneous airport contexts, raw
disclosures, filters, stale/empty/error states, denied storage, reconnect and late
results. Plate regressions cover paging across airports, continuations, ambiguous
context, saved old editions, fullscreen, rotation, short/narrow viewports, enlarged
text, touch scroll, focus, and unchanged PDF acquisition/worker/view state.
The NOTAM browser fixture loads both bundled B612 weights. Its reading-layout
cases exercise long identifiers and raw translations, loading/error/empty states,
both themes, keyboard disclosure focus and touch sizing, and narrow/short layouts
with expanded text spacing in the airport, plate-row, side-reader and fullscreen
views. These exercise the real shared controls and list renderer.

Use the [shared UI viewport matrix](../../../docs/features/shared-ui.md) and
[local verification commands](../../../docs/development/local-development.md#verification).
Before committing UI changes, run `npm run verify:standard` and affected browser
tests; server-only changes follow the focused scope in
[AGENTS.md](../../../AGENTS.md#verification-and-documentation). Installed-device and
production-feed checks remain separate. A fixture pass or ForeFlight comparison
does not prove operational completeness. Comparisons record airport, exact plate
edition/page, environment, effective time, source-check time and supported scope.
