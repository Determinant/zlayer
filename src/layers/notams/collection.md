# NOTAM collection and delivery

[NOTAMs](README.md) / NMS collector

The info server collects NMS data once for all clients. Opening a new airport
runs a local query. A complete collection can still contain unresolved records
that limit coverage at a particular airport.

- **Source** · [NMS contract](#nms-source-contract), [staging evidence](#staging-evidence-october-4-2026), [production verification](#production-verification-october-5-2026), [request budgets](#endpoints-and-request-budgets)
- **Collector** · [Recovery](#startup-and-recovery), [sync](#sync-policy), [source disagreements](source-comparison.md), [unresolved records](#unresolved-source-records), [issue impact](#issue-impact-over-time), [storage](#storage-and-query-indexes)
- **Queries** · [Airport](#airport-query-contract), [navaid](#navaid-query-contract), [region](#regional-query-contract)
- **Operations** · [Server modules](#module-and-lifecycle-boundaries), [credentials](#configuration-and-credentials), [deployment](#http-proxy-and-deployment-changes), [validation](validation.md)

## NMS source contract

The original staging onboarding package was reviewed on 2026-10-04. The subsequent
production package contains the same OpenAPI specification and FAQ content, with
production credentials and connection examples. Use the dated specification and
FAQ as the source contract, resolving the discrepancies below during qualification.

| Supplied material in local `nms/` | Evidence and limitations |
| --- | --- |
| `Gmail - Onboarding onto NMS-API - INC0033186.pdf` | September 25, 2026 staging onboarding; validate before requesting production next steps |
| `Gmail - Follow-up Email.pdf` | Separate workbook password delivery; no product/data contract |
| `ZLayer.xlsx` | Read in memory with the supplied password; contains Key and Secret; values excluded from documentation/fixtures |
| `FAQ NMS-API.pdf` | Authentication, token expiry, content authorization, environment caveats, and request limits, especially page 5 |
| `nms-api.yaml` | OpenAPI 1.0.18, revised February 12, 2026; endpoint/schema baseline |
| `nms-api_curl_examples.txt` | Connection examples; direct signed-URL wording predates the content-proxy contract |
| `NMS-API-Pre-Prod-soapui-project_sample.xml` | REST configuration despite the SoapUI name; older parameter descriptions and embedded authentication material |
| `nms_api_initial_load_example.json` | Historical signed GCS URL response; not a reusable URL or NOTAM payload |
| `nms-api_sample_initial_load.xml` | SOAP/AIXM domestic lighting and ARTCC UAS examples; two members despite a collection count of 21,468, so not a complete-load fixture |
| `nms-api_checklist_example.json` | Active inventory IDs, classifications, locations, accountability and update times; no bodies |

Keep private onboarding artifacts separate from tracked documentation, public
assets, and sanitized fixtures. Their continued presence is not needed to understand
this guide. Do not copy credentials, tokens, passwords, or signed URLs into logs,
builds, source examples, or browsers. No authenticated requests were made during
the initial documentation review; the subsequent implementation exercise is
recorded below. Vite denies `nms/` and `.cache/` as development assets.

### Staging evidence, October 4, 2026

One all-class initial load and budgeted global deltas were exercised against the
supplied staging host, using the collector's durable journal. No production
requests or deployment were performed. Private source captures and credentials
were excluded from tracked files; regression fixtures use invented content.

- OAuth returns decimal-string `expires_in` and `BearerToken`; the adapter also
  accepts numeric expiry and `Bearer`. Renewals use the actual expiry.
- The gzip bulk declared and delivered **74,831** members: 20,854 DOM, 4,676 FDC,
  43,907 INTL and 5,394 MIL. Its timestamp was `2026-10-04T22:48:04.879Z`.
  The compressed file was 44,814,701 bytes. Complete normalization took about
  nine seconds on this development host; normalized records occupied about 93 MB.
- Some `lastUpdated` timestamps have nine fractional digits. Ordering retains
  their original precision. Some messages contain an additional annotation-only
  EventTimeSlice; exactly one NOTAM-bearing slice is required. ICAO translations
  use `formattedText` with XHTML, preserved as inert text with line breaks.
  A year-0001 placeholder becomes unknown time. Some source bodies exceed 64 KiB;
  the bounded text limit is 256 KiB per body/translation.
- Global deltas include original source IDs with `FNSE:canceled` timestamps.
  These become tombstones. Type C is a separate cancellation notice and never
  identifies the cancelled source ID by itself. Type R remains an active
  replacement; the old notice's cancellation arrives on its own source ID.
  Structured referred series/number/year and raw translations are retained.
  Some legacy bulk records omit type; absent `canceled` retains their source state.
  Unknown change types or invalid cancellation timestamps fail the update.
- A 29-member delta included 15 original-ID cancellations, seven active records
  and seven cancellation messages. A later collector round restored the candidate,
  bridged from its source timestamp, and published 72,306 retained records after
  old cancellation-message/tombstone pruning. Local MIA, SAC and SNA reads worked.
  The complete exercise reached about 507 MiB RSS with qualification buffers
  still retained. This is evidence of a working path, not a shared-weather
  capacity or production-completeness qualification.
- FDC SID headings often list several `… DEPARTURE...` lines without amendments.
  Some FDC records carry EST only in the original text's validity suffix; the
  adapter requires it to identify the same structured end time before applying
  the estimated qualifier.

### Production verification, October 5, 2026

Production credentials and environment selection enabled the existing collector
without server-code changes. Authentication, an all-class initial load and its
subsequent budgeted delta succeeded, publishing a production generation with
`ready` state and complete continuity. The public API checker passed production
airport reads and the existing weather products after restart. Staging state and
its request-budget journal were preserved separately.

This records the initial production rollout, not ongoing freshness, broader
applicability or sustained capacity qualification. Host configuration, release
identity and rollout results remain in private operations. UI status always follows
the returned snapshot rather than assuming this rollout makes later data current.

### Authentication and environments

Staging data uses `https://api-staging.cgifederal-aim.com/nmsapi`; production is
listed as `https://api-nms.aim.faa.gov/nmsapi`. Authenticate at the chosen host's
`/v1/auth/token`, without `/nmsapi`, using OAuth2 client credentials and
`grant_type=client_credentials`. Provision credentials in server configuration.
The example lifetime is 1,799 seconds; honor actual `expires_in`, coalesce renewal,
and bound retries after 401. Invalid credentials differ from an expired token.

Staging can contain test-generated notices. Include environment in dataset/cache/
checkpoint identity; staging data must never appear as production. Retain normal
TLS verification; examples weakening certificate checks are not adapter policy.

### Endpoints and request budgets

| Endpoint under `/nmsapi` | Planning contract |
| --- | --- |
| `GET /v1/notams/il` | All active classifications in compressed SOAP-wrapped AIXM; one complete bootstrap/rebase |
| `GET /v1/notams/il/{classification}` | Same AIXM format for one classification; does not select GeoJSON |
| `GET /v1/notams` | Required `nmsResponseFormat: AIXM` or `GEOJSON`; filters combine with AND; no-parameter request is invalid |
| `GET /v1/notams?classification=…` | A sole classification filter returns full-classification content through a temporary URL; other filters return data directly |
| `GET /v1/notams?lastUpdatedDate=…` | Created, updated and cancelled notices, including inactive records; YAML limits lookback to 24 hours |
| `GET /v1/notams?nmsId=…` | One active/inactive notice for diagnosis or repair within budget |
| `GET /v1/notams/checklist` | Active inventory, optionally filtered by location/accountability/classification; reconciliation cadence needs qualification |
| `GET /v1/locationseries` | YAML specifies active mappings without a date; dated deltas include N/U/D statuses, with five-day lookback |
| `GET /v1/content/{token}` | Authenticated binary proxy; temporary references expire after five minutes |

The FAQ specifies pre-production limits of one request per second, approximately
two per second for content, and at most one delta pull every three minutes.
Production allows one data pull every three minutes and at most one bulk pull per
24 hours using initial-load or full-classification retrieval. More frequent use
needs FAA approval. These are shared credential limits across replicas, restarts,
retries, and administrative tools, not per-browser allowances.

Do not assume separate DOMESTIC/FDC bulk calls have separate daily quotas.
One all-classification AIXM load and subsequent AIXM deltas share the same
normalizer. Retain all current records across classifications. The browser
receives JSON and applies the [display rules](README.md#scope-and-ownership) locally. GeoJSON remains an option once its benefits and bulk budget are
established. `DOMESTIC,FDC` is not a documented classification value.

Location accepts domestic/ICAO IDs. Accountability identifies the issuing office,
not the airport. Effective start/end filters must be paired; geospatial requests
require latitude/longitude/radius together, with radius limited to 100 NM. Do not
add active-location filters to the global delta until their interaction with
cancelled records is proven.

### Conflicting and incomplete examples

- SoapUI describes a 72-hour NOTAM delta window; YAML specifies 24 hours. Plan for
  24 until confirmed otherwise. SoapUI's location-series default is a one-hour
  window, whereas YAML specifies active initial load without a date.
- Older JSON/cURL/SoapUI use direct signed GCS URLs. Newer YAML/FAQ use an
  authenticated content proxy. Examples vary between `/v1/content/…` and
  `/nmsapi/v1/content/…`; resolve documented forms against the configured host
  without duplicating or dropping `/nmsapi`.
- Records may use `DOM` while request/checklist classification is `DOMESTIC`.
  Payload IDs may start `NMS_ID_` while query IDs are 16 digits. Preserve originals
  and normalize only demonstrated equivalents.
- The schematic GeoJSON example pairs `type: N` with a NOTAMR translation, has
  string-valued fields, and includes an incomplete polygon. It does not establish
  replacement semantics or valid geometry.
- A `feature` query filter does not guarantee a structured keyword or a d-TPP
  procedure identifier in each returned record. Text parsing/catalog matching
  are still needed.
- The examples do not qualify FDC amendments, lifecycle chains, multipart
  completeness, all schedules, or airport-association coverage.

## Collection and delivery

Maintain a complete local copy of the current NOTAM dataset available through our
NMS credentials. Retain normalized records and complete raw translations for all
locations and classifications delivered by the feed, including published upcoming
notices. The first PWA query for an airport is served locally just like a repeated
query. Collection runs independently of which airports users view or how many
queries they make.

All supported PWA queries use this dataset. Collection continuity means every
identifiable record in each accepted response is accounted for at the published
source boundary, either as resolved data or an explicit source issue. It does not
mean all source versions agree. Airport content coverage additionally requires
no relevant unresolved source records. Operational applicability follows the
narrower [product scope](README.md#scope-and-ownership).

### Startup and recovery

Collector startup and recovery use one pending restore per service. Transient
writer-lock/storage failures retry after three minutes; an uncertain admission
write or lost lock drains before releasing ownership and rereading durable state.
No recovery path recreates a missing/corrupt provisioned journal or resets an
FAA allowance. Shutdown closes admission before waiting for restoration and work.
`nextAttemptAt` remains visible while initialization is unavailable. Focused
lock-contention, storage repair, uncertain-write and shutdown regressions are in
`test/info-collector-recovery.test.ts`.

### Sync policy

| Work | Implemented cadence and behavior |
| --- | --- |
| Initial full sync | One all-classification initial load when no usable baseline exists and the durable bulk budget permits |
| Incremental sync | Target one global delta every three minutes; include created, updated and cancelled records, with overlap |
| Scheduled full reconciliation | Target one all-classification full sync per rolling 24 hours, never sooner than 24 hours after the preceding bulk attempt; rebuild and reconcile even when deltas appear healthy |
| Recovery replay | Replay from a verified complete previous checkpoint within the delta window, using the ordinary delta allowance; publish only after complete validation |
| Recovery full sync | Use the same bulk allowance after lost continuity or invalid state; no separate emergency quota or restart allowance |
| Browser query | Local indexed read only, including new airports and query-result cache misses |

Full syncs and deltas use the same collector and shared data-pull admission.
A scheduled full pull takes an allowed request slot; it does not run beside a
delta in violation of the three-minute limit. Fetch referenced content within its
lifetime using the qualified content-endpoint allowance. Backoff and failed
attempts can postpone either schedule. Do not run catch-up bursts after downtime
or interpret a new calendar day as a reset of the rolling bulk limit. Checklists
remain an optional additional check after their request accounting is qualified.

#### Request admission and restart safety

Request admission is independent of HTTP demand and the weather queue. All NMS
requests, including OAuth and referenced content, start at least one second after
the preceding response headers or transport failure. Data pulls share a
three-minute cooldown; bulk pulls additionally require 24 hours. Token attempts
have their own three-minute cooldown, including failed authentication and process
restarts; successful tokens are reused until 30 seconds before expiry. There are
no immediate authentication retries, per-airport FAA queries or parallel class
pulls. Thus normal collection permits at most 480 data starts in a rolling day,
one of which may be a bulk request, plus its one content fetch and token renewals.
Actual cadence is slightly slower because the 30-second scheduler and response
time can postpone the next eligible request.
The short spacing wait rechecks its wall-clock deadline after waking. An early
timer wake must wait the remaining interval, not abandon the content fetch after
the daily bulk request has already consumed its allowance.

Before dispatch, the journal reserves through a bounded 120-second dispatch
window plus the applicable cooldown. The client refuses to send after that
window or without the writer lock. On response headers or transport failure, a
serialized durable completion replaces that provisional margin with the normal
cooldown from completion; 429/503 `Retry-After` (seconds or HTTP date) is persisted
in the same write. An interrupted attempt retains the full conservative margin.
An uncertain journal write disables further admission from memory. Wall-clock
rollback cannot bypass a recorded deadline; production hosts must maintain a
correct synchronized clock. Excess scheduler ticks never accumulate work.

1. Restore a verified generation containing environment/source identity,
   schema/adapter version, records, watermark and source check, plus the independent
   quota journal. Restart or generation rollback must not reset the bulk allowance.
2. Bootstrap when no usable baseline exists and budget permits. Download content
   within its lifetime; stream decompression and namespace-aware XML parsing.
   Enforce compressed/expanded-byte, record, depth and per-record limits, and
   disable external XML entities.
3. Establish the baseline's actual timestamp and bridge its changes through the
   present. Retrieval time is not snapshot time. Do not declare completeness if
   the gap cannot be closed within the supported lookback.
4. Pull deltas at most every three minutes, with a conservative overlapping lower
   bound for timestamp precision/repeated delivery. Merge idempotently by source
   ID and qualified revision/update metadata.
   Compare the NMS source timestamp through nanoseconds. AIXM sequence and
   correction counters remain provenance, never equal-time tie-breaks:
   their TimeSlice semantics do not establish a general NOTAM revision order.
   Equivalent operational content retains distinct observed counter pairs in
   `sourceCounters`; counter differences alone do not imply conflicting content.
   See [NMS revision ordering](source-comparison.md#nms-revision-ordering) and the
   [field-specific conflict priorities](source-comparison.md#conflict-resolution-priority).
   The raw record digest includes original spellings; it is not a semantic revision
   number. Equal source ordering does not establish byte-identical FAA renderings.
   Every record field has an explicit comparison rule or owning stage in
   `structured-fields.ts`. Location-list order and equivalent supported UTC
   spellings do not create conflicts; membership, exact instants through
   nanoseconds and validity semantics remain significant. Comparison retains an
   original source representation. See the [processing stages and field rules](source-comparison.md#processing-stages)
   for evidence requirements and rejection boundaries.

   Reconciliation establishes notice identity before applying lifecycle evidence.
   At equal ordering, the same source ID and the same `cancelled` or `cancellation`
   lifecycle are an idempotent inactive observation: use the earlier record as the
   base unless a later cancellation timestamp extends retention. Preserve witnessed
   year omissions; NOTAMC messages also retain raw translations, a primary header
   and supplied references so later sparse observations cannot erase identity
   constraints. Supplied headers must agree even when structured years are empty.
   Presentation differences do not break continuity, and
   neither choice advances source revision ordering or collection freshness.
   These records are excluded from the active airport index; their text may shrink to a terse
   cancellation rendering without affecting active coverage. A cancellation
   message is distinct from an original-ID tombstone. Their references never
   remove another source ID. An original-ID `canceled` timestamp at or after the
   source update instant, including fractional precision, establishes cancellation
   over a rendering that omits that field. Cancellation is an independent event
   and need not advance `lastUpdated`; requiring timestamp equality would leave
   confirmed cancellations unresolved. Source ID, classification, notice
   number/series/year and change type must agree through the shared
   [identity evidence rules](source-comparison.md#numbering-year-omissions).
   These rules also constrain duplicate inactive records. Absence of the optional field
   cannot resurrect this tombstone. Missing, invalid or older cancellation
   evidence and active/NOTAMC disagreements remain unresolved. Newer source
   revisions follow the usual ordering. Envelope, source-ID,
   record-bound and lifecycle validation always precede reconciliation.

   A missing structured change type can compose with a missing numbering year
   through the [identity omission policy](source-comparison.md#change-type-omissions).
   Only a supplied `N` backed by complete notice evidence qualifies; the result
   retains both source type spellings. Explicit type/reference/header conflicts,
   replacement/cancellation type omissions and incomplete proof stay unresolved.
   Authenticated restore uses the same rule without advancing source clocks or
   admission history.

   Active records retain stricter content checks. At equal ordering, the
   demonstrated `NMS_ID_` alias and equivalent
   update-time fractional-zero spellings do not make a conflict. Decimal notice
   and referred numbers compare without leading zero padding; composite identifiers
   remain exact. Translations are optional representations grouped by type, not
   an ordered list of required fields. Shared types compare after whitespace
   normalization and removal of the observed literal `<pre>` wrapper. A complete
   shared native notice can establish the record independently of its auxiliary
   ICAO renderings: each DOMESTIC/FDC record must retain exactly one distinct
   `LOCAL_FORMAT` text, both texts must agree, and its identity, complete body,
   interval and end qualifier must account for both records. Domestic evidence
   additionally checks the issuing office, location and local notice number;
   its body may include the separately supplied matching schedule. FDC evidence
   uses the qualified forms below. Other core fields still have to agree.
   Captured source pairs demonstrate different ICAO Q codes/radii, omitted
   subject words, headers and conversion artifacts for that same native notice.
   Retain those original ICAO renderings without treating them as distinct native
   revisions or claiming that their individual fields are equivalent.

   Without that complete native witness, recognized ICAO NOTAMN layouts retain
   the stricter comparison: paired domestic/international header
   numbers may differ across those two formats; different numbers, series or years
   within one format are conflicts. Missing Q-line traffic/purpose/scope values may be
   supplemented. Supplied values must agree unless the separate purpose-upgrade
   proof below applies. FIR, altitude, coordinates and the complete A)-onward
   content remain exact in this comparison. The separate
   [airport FICON rule](source-comparison.md#airport-ficon-with-different-firs)
   can verify a domestic surface report while retaining both Q FIRs without
   adding either to regional queries. Selection-code differences need the
   separately qualified surface-closure proof below. Unrecognized layouts and
   replacement/cancellation references receive no such relaxation. Arbitrary
   markup, case and punctuation are not discarded. Missing types do not withdraw
   previously supplied translations. Retain earlier raw spellings and append new
   types or qualified auxiliary ICAO variants within the existing record limits.
   Every retained core/native variant constrains later comparisons; without a
   native witness an empty ICAO qualifier cannot override a populated value.
   Alternate renderings can also differ in issue time;
   retain the earliest supplied issue time without changing update ordering,
   effective times or freshness. Hash the combined normalized record. Never carry
   old translations into a newer revision. An E)-only body and a full ICAO body
   reconcile only when both records retain the identical complete ICAO translation
   and its E)-onward content matches the short body. Retain the short body and the
   complete raw translation, including any F)/G) suffix. Missing structured referred
   metadata may be supplemented; two supplied references must agree. References
   never identify another source ID for deletion.

   The identical-translation E)-body proof also accepts a rendering with C)
   omitted, retaining that absence explicitly. It proves only the short/full
   body relationship; such an incomplete envelope cannot establish general
   notice or multipart equivalence, or supply a missing effective end.

   The [source-comparison contract](source-comparison.md) owns the official-document
   references, field authority, transformation rules and conformance matrix.
   `representation.ts` owns lossless lexical views and local/ICAO field states;
   `notice-evidence.ts` owns complete-body and record-binding evidence;
   `notice-comparison.ts` owns equivalence, with Q-code/purpose policy in
   `notice-qualification.ts`. Complete
   whole/multipart ICAO envelopes account for every retained translation and the
   entire primary body, including qualified full-body repetitions and F)/G) limits.
   Compact markers and one entity layer are handled without rewriting source text.

   Shared evidence uses `notice-encoding.ts` to prove a single UTF-8/Latin-1 body
   discrepancy against a retained clean primary body and complete bound ICAO
   notices. Sparse replay and metadata checks reuse that evidence; every raw
   translation survives. Its [comparison contract](source-comparison.md#witnessed-utf-8-body-encoding)
   defines the supported character/envelope scope and rejection boundaries.

   Equal complete envelopes can establish representation equality even when they
   share inconsistent structured metadata; that does not resolve the inconsistency.
   Correcting a selection code needs the stronger record-bound proof. The
   [October 11 RKTI variants](../../../test/fixtures/notams-rkti-2026-10-11.json)
   qualify under the documented OPADD surface-closure subset, retaining both codes.
   The same qualification policy covers FAA-coded aerodrome/apron closures,
   OPADD QXXXX replacement and supplied `M → B → BO → NBO` purpose upgrades.
   All unaffected fields must agree. Initially conflicting pairs are retried
   against admitted evidence until no further observation can merge. Each
   successful pass removes pending work; remaining disagreements stay explicit.
   Confirming renderings can complete chains of proofs without making digest
   order authority.
   The [October 12 OBBI variants](../../../test/fixtures/notams-obbi-2026-10-12.json)
   qualify as foreign distribution annotations, retaining both original renderings
   and the supplied structured/header years. Exact terminal USNOF disclaimers are
   distinguished from significant operational text and quality warnings. Changed
   fields, incomplete evidence and unsupported annotations remain unresolved.
   Authenticated restore re-evaluates retained issues without acquisition,
   changing source clocks or replenishing quota.

   The [October 9 retained variants](../../../test/fixtures/notams-representations-2026-10-09.json)
   exercise the same multi-location military notice with literal/escaped
   apostrophes at LOR, HEY and SXS. Complete ICAO evidence resolves those variants.
   The captured N81 FDC pair has a collapsed ODP continuation rendering: repeated
   closing text and airport headings interrupt otherwise identical sentences.
   Its predecessor FDC 4/9817 was cancelled at the new 6/8608 issue time. The
   predecessor explicitly marks three parts at exactly those interruptions;
   removing its transport markers and repeated subject labels reproduces the
   collapsed body. This history explains the representation family; an older
   notice or another source ID never supplies authority for reconciliation.
   [Retained continuation examples](../../../test/fixtures/notams-fdc-continuations-2026-10-09.json)
   also cover SRE/N94 and stale or malformed auxiliary conversions at MEB/TIX.
   In the [December 19 DBN pair](../../../test/fixtures/notams-odp-2026-12-19.json),
   one rendering repeats the airport heading alone at three sentence breaks.
   The cancelled predecessor shows the same part boundaries. Only the two
   current renderings and their translations participate in comparison.

   `source-text.ts` qualifies that family only for active, single-airport FDC
   NOTAMN ODP records with no separate schedule. A complete current local notice
   must bind the source number, year, location, subject, actual interval and end
   qualifier. It must start with the airport/city/state heading and takeoff
   procedure title. The reference must have no internal heading repeats or
   closing footers. Its ending determines which continuation form can match.

   Two bounded forward token cursors compare every local rendering with that
   complete body. If the reference ends with `ALL OTHER DATA REMAINS AS PUBLISHED.`,
   each interruption must repeat that footer and this notice's exact airport
   heading. Without a footer, the heading must include both airport and city
   commas, and can repeat only immediately after a period.
   Each interruption falls after the complete title and between
   nonempty content segments. At most 31 interruptions are accepted. Empty segments,
   different headings, additional instructions, missing words, changed numbers
   or punctuation all fail.

   At least one field-only ICAO conversion must corroborate the whole native
   body, airport and interval. Every supplied conversion must agree. The
   heading-only form also accepts the observed seven-component Q spelling
   `<FIR>/undefined/NBO/A/000/999/<coordinates and radius>` for this comparison
   alone. It preserves the placeholder and checks A) through E) without inferring
   a code, traffic type or ICAO notice identity. Differing Q fields, other
   malformed qualifiers, missing C), schedules, F)/G) limits and stale or
   conflicting conversions cannot establish this proof.

   Each record's raw text must bind to a complete local rendering.
   The selected body is an original, complete
   source string; all raw translations survive merging and sparse replay.
   The PWA uses this same evidence to select a complete native rendering when
   subject recovery is needed. This does not assemble unsupported numbered local
   parts, remove arbitrary repeated sentences or infer content absent from the
   current record. Health and revision/lifecycle ordering retain their usual rules.

   FNSE ICAO associations are also optional evidence: a missing list can be
   supplemented from the same revision, while two populated lists must name the
   same set. No domestic-to-ICAO alias is invented.

   Schedule representation is decoded separately from source revision ordering
   and notice-specific reconciliation. `schedule.ts` owns one shared semantic
   projection for collection and client validity: absent, understood weekly
   days with an optional clock/solar window, or opaque source text. Opaque is not absent;
   missing hours are not all-day availability. Understood schedules compare day
   sets and endpoints, so weekday lists/ranges, daily aliases and agreeing
   machine/readable wrappers do not require per-notice exceptions. Both halves
   of `Daily:HHMM-HHMM~DLY HHMM-HHMM` or
   `Wednesday:HHMM-HHMM~WED HHMM-HHMM` must independently decode and agree on
   days and hours. All seven full weekday names use the same rule. Conflicting
   halves, invalid clocks, solar offsets and multiple windows remain opaque;
   neither half is preferred or discarded. `SR` and `SS` endpoints compare as
   symbols, including a window with one clock endpoint. They never imply computed
   sunrise/sunset times: client validity still reports **Check Schedule** for
   these windows. Equal opaque source text can remain
   a resolved record while validity explicitly reports **Check Schedule**.
   The projection is derived, never persisted in place of raw source fields.

   Equivalent meanings retain an original schedule spelling. Supplementing an
   omission is a separate policy requiring a complete native witness, not merely
   two individually parseable fields. Domestic schedule metadata may omit the
   schedule or its hours while both records retain the same complete native
   notice and body. Reconcile those omissions only against one terminal schedule
   in that shared body: every supplied weekday and endpoint must agree. A complete
   ICAO D field can also witness the omission for an active NOTAMN: every retained
   ICAO rendering must bind to the record's identity, location and B/C interval,
   account for its whole body and agree on all notice content. No classification
   label alone establishes that proof. Every supplied structured schedule must
   fit that same D field; unsupported or contradictory renderings prevent repair.
   Supported evidence is a weekday list/range or `DLY`/`DAILY` with one clock/solar
   window; overnight clocks and an end of `2400` are allowed. Comparison support
   does not establish whether a solar window is active. Weekday ranges and their
   expanded lists identify the same days. Multiple windows, exceptions, unknown
   expressions, different days/hours and missing or mismatched native evidence
   remain unresolved. Keep the fuller original schedule field, including its raw
   spelling, so sparse replays cannot erase known hours. Never synthesize a field
   from prose or let a partial field overrule a complete one.
   Missing hours without a witness are unproven, rather than a demonstrated
   contradiction; different supplied days or comparable endpoints are contradictory.

   Whitespace-only body differences also reconcile through an identical complete
   native notice. Retain the first original body; do not discard changed words,
   punctuation, case, units or digits. These representation repairs change neither
   source revision ordering nor collection freshness. Verified saved issues are
   reconsidered on restore using all retained variants, preserving incomplete
   collection checkpoints, genuine conflicts, overflow evidence and quota history.

   The October 8 Portland source pair exposed the previous coupling of string
   rewriting and comparison: collection and validity had different schedule
   grammars, and a weekday wrapper became a false revision conflict. Its captured
   variants now participate in the ordinary reconciliation, XML replay and
   authenticated restart tests. Shared schedule tests exercise all weekdays,
   representation equivalence, UTC boundaries, contradictory wrappers and sparse
   replays; extending syntax must preserve these contracts in both consumers.
   The [October 13 captured 9G8/OTBH pairs](../../../test/fixtures/notams-schedule-2026-10-13.json)
   extend that coverage to a solar wrapper/omission and a military ICAO D-field
   witness. Both arrival orders, sparse replay, a contradictory third variant and
   authenticated restore use the ordinary reconciliation path.

   Derived end kinds are compared after combining
   compatible optional evidence: a matching retained `EST` suffix can qualify
   a representation whose missing translation caused a fixed-end default.
   Different end instants, conflicting suffixes and unknown/permanent ends are
   not converted into estimated ends by this reconciliation.

   FDC bodies may include or omit a keyword from the complete FAA §1-2-1
   vocabulary and the trailing validity interval. `subjects.ts` owns that shared
   vocabulary, including `CHART`, `DATA`, `DVA`, `AIRSPACE` and `SECURITY`.
   The [local-envelope grammar](source-comparison.md#faa-local-envelope-grammar)
   recognizes state prefixes for ROUTE/AIRSPACE and an optional `(U)` qualifier;
   these remain required content even when the keyword is omitted. Attached
   header punctuation remains literal evidence. Spaces around the terminal
   interval hyphen are accepted by both the envelope and estimated-end readers.
   Reconcile those forms only through an identical complete `LOCAL_FORMAT`
   translation retained by both records, after
   whitespace normalization. Its FDC number/year, airport, interval and end qualifier
   must match each record; both bodies must equal a supported form of that exact
   translation. Preserve the first raw body and all compatible translations. An
   optional ICAO rendering may carry older dates and cannot substitute for this
   local evidence. A `PERM` wrapper additionally requires a permanent structured
   end, literal `PERM` effective end and no normalized expiry. Changed restrictions,
   conditions, identities or dates still
   conflict. An optional `EST` suffix on the compact structured end is equivalent
   only when both records have the same known estimated end instant; fixed,
   permanent and unknown ends do not receive that tolerance. Original end spellings
   remain retained, and reconciliation never advances source time by itself.
   Numbered local multipart envelopes still require an NMS assembly contract;
   the supplied API documents and the different OPADD ICAO profile cannot
   establish it. Their raw contents remain retained, without a guessed merge.

   All other notice fields, including lifecycle and effective-time qualifiers,
   remain exact. An unrecognized difference becomes an explicit source issue for
   that ID; it does not reject independent IDs or stop collection. Equivalence
   rules improve the usable interpretation, but are not a prerequisite for
   collecting the next valid response. See [unresolved records](#unresolved-source-records).
   The current overlap is ten minutes, accommodating timestamp precision and
   delivery lag while remaining inside the 24-hour query window. It is not proof
   of an upper bound on FAA delivery latency.
5. Advance the collection watermark only after the entire response is structurally
   validated and every ID is durably accounted for as resolved data or an issue.
   Use a qualified source boundary or conservative request-start boundary, not
   response completion or the newest record. An empty delta follows the same rule.
6. Apply replacement/cancellation events using verified source semantics. Retain
   tombstones long enough to prevent resurrection from overlap, including the
   bridge after a full snapshot omits the cancelled ID. Absence in a delta
   or a shared display number is not cancellation evidence.
7. Commit resolved records, source issues, indexes, watermark and source-check time
   as one atomic generation.
   Continue serving the preceding generation while preparing. HTTP 200 alone is
   insufficient: check envelope `status`, `errors`, format and full consumption.
8. Perform scheduled full reconciliation even when continuity appears healthy.
   Build a candidate from the complete bulk load, bridge its deltas through at
   least the published generation's watermark, and then atomically replace the
   live generation. Retain the preceding generation while downloading/validating;
   an older bulk timestamp must not regress already published updates.
9. Compare source IDs/revisions across the complete generations. A notice absent
   from a verified, equivalently scoped full snapshot can leave the current set
   only after the snapshot boundary and intervening changes are reconciled. A
   partial bulk load, filtered result or missing delta entry never proves removal.
   Preserve bounded tombstones/history separately from the current set. A still-present
   equal-revision conflict survives a full load containing only one of its versions.
   Absence can resolve an issue only when the actual full snapshot is at least as
   recent as the preceding collection watermark, and its bridge succeeds. Conflicts
   never cause per-ID request bursts or reset the ordinary collection schedule.

#### Recovery after a gap

If the required delta lower bound, including overlap, exceeds the 24-hour lookback,
or the live baseline/continuity cannot be verified, retain the last usable generation
as stale/incomplete and rebase when permitted. A failed replacement alone leaves
the verified live generation usable; continue its deltas when budget permits.
When a replacement bridge fails and the live generation remains eligible for deltas,
discard that candidate and resume the live feed at the next allowed attempt. A
bootstrap candidate without a usable live baseline remains available for bridge
retry within the lookback window. Transport/envelope replacement failures do not
change the live checkpoint. Identifiable malformed members use the explicit
partial-publication policy below.

Before invalidating a complete checkpoint, retain its exact verified prefix as the
previous generation. A rejected envelope has not changed its records or watermark. Recovery
can replay every delta from that authenticated prefix when its boundary plus
overlap is still inside the source window. It can also recover an older invalidated
checkpoint from a separately verified complete previous generation. Publish and
clear the failure only after the entire replay validates; never set an incomplete
checkpoint complete merely because code changed or the server restarted. Missing,
corrupt, incomplete or expired recovery prefixes require the next permitted bulk
load. Replays consume the normal global delta allowance.

Bridge validation uses the candidate's own remaining ingestion gaps: a complete
replacement that resolved a live gap must not inherit it again. A failed bootstrap
or recovery bridge retains its gaps privately with the candidate; it cannot publish
an initial baseline. Empty retries and restart preserve those gaps. After the replay
window expires, keep the evidence for the next full load without dispatching an
out-of-window delta. Only a qualifying full replacement can then resolve it.

A due full reconciliation takes priority over replay or an old candidate bridge.
A failing replay must not hold the feed incomplete until its lookback expires
when a fresh baseline is already permitted. Keep a usable candidate until the
replacement bulk validates and is durably saved. If the bulk attempt fails, its
daily allowance remains consumed and the next budgeted round can retry the retained
candidate; neither retry nor restart resets quotas. A successful bulk remains a
candidate until its complete delta bridge validates.

Persist the original collection-gap reason in the checkpoint through recovery waits
and restarts. Legacy checkpoints invalidated by `revision-conflict` or
`unsupported-lifecycle` still require a verified replay before advancing. Their
records are not made complete merely by upgrading the implementation. During that
replay, unresolved IDs enter the new issue collection and independent updates can
commit normally. Missing or expired prefixes still require a budgeted full load.
Honor 429/503 backoff and `Retry-After`; retries consume budget.

### Malformed source members

XML scalar fields have one unambiguous value. Identical repeated values may
collapse; conflicting duplicates, conflicting cancellation aliases, unsupported
nested scalar content and conflicting simple/formatted translations are rejected.
The parser never selects whichever conflicting field happened to appear first.
This structural validation precedes content comparison.

A bounded, well-formed member with a valid NMS ID can fail independently. With a
verified baseline, qualified updates for other IDs still publish, while the
collection remains explicitly incomplete. Neither source-check time nor watermark
advances. All queries retain the incomplete-coverage qualification, and the next
budgeted delta retries from the same verified prefix. An incomplete full snapshot
cannot establish an initial baseline or withdraw absent records. Invalid XML,
missing identity, envelope/count errors, resource-limit failures and local worker
failures reject the whole attempt.

The authenticated version-2 manifest retains up to 32 `pendingMembers`, with
their NMS IDs, rejection reasons, observation times and trustworthy source update
times when available. Overflow rejects the attempt. These are ingestion gaps,
separate from normalized record conflicts; health exposes `notamIngestion` and
`invalid-source-members`. Empty retries, equal/older revisions and restart cannot
erase them. A strictly newer qualified revision clears a known revision; an
unknown source time requires a valid subsequent observation updated after the
last rejection was observed. Observation time is only a conservative recovery
bound, never a fabricated source timestamp. A later complete full snapshot can
also establish withdrawal. Older malformed input cannot discredit a qualified
newer revision already retained or supplied in the same batch.

Partial publications preserve the last complete checkpoint even when only manifest
completeness changes and the record-content hash stays identical. That checkpoint
survives repeated partial updates and gap closure; request-admission history stays
independent. A damaged checkpoint does not acquire replay authority merely from an
error label: the bounded pending-member metadata, original prefix and checksum must validate.
If the prefix leaves the delta lookback window, recovery requires the next
permitted full load. Rejected bytes remain available under the bounded private
[source archive policy](#storage-and-query-indexes).

### Unresolved source records

`collection.ts` separates per-record interpretation from collection continuity.
Within a batch, group records by source ID and retain the newest qualified source
ordering; equal-order variants must all constrain reconciliation. A sparse
representation cannot erase a disagreement between richer representations.

Unfamiliar same-order content, unqualified active/inactive disagreements, unknown lifecycle
values, and representations that cannot fit the bounded merged record become
`NotamSourceIssue` entries. Their conflicting variants are excluded from matching and
map symbols. Preserve their raw bodies/translations and reason. Their presence
does not prevent cancellations, new notices or updates for other IDs from being
committed at the same source boundary. Empty and repeated deltas still advance
collection time; they do not resolve an issue. A newer source revision can replace
it, subject to the same interpretation checks. Daily reconciliation preserves
still-present equal-order disagreements and overflow evidence.

A full snapshot can remove an absent record or issue only when its source time
covers the current collection watermark and is strictly later than that record's
update time. Otherwise retain it through the bridge. This also protects
observations newer than a conservative watermark from an older full snapshot.

Each issue retains up to eight distinct source variants and the union of their
known domestic/ICAO associations. More variants set a durable
`variantsTruncated` flag; the UI identifies the retained versions as non-exhaustive,
and replaying those samples cannot restore confidence. This bounds evidence for
one ID without discarding the ID or treating one sample as authoritative. Only a
newer revision or qualified full-snapshot absence clears overflow. Association
unions retain up to 32 IDs per namespace; missing associations or overflow set
`unscoped`, qualifying every airport query. Known scopes qualify the union of all
versions' airports. Issues never disappear through display filters, expiry of a
single variant, or optional diagnostic failure.

An airport-association disagreement alone need not hide agreed filing-scope
content. `resolveNotamFilingScope` requires a non-truncated, scoped, active
revision-conflict whose primary locations and every non-ICAO field reconcile.
It derives one notice for those primary locations and the intersection of the
ICAO sets, preserving the conflicting sets as `icaoLocationVariants`. Queries
matching that projection receive its trusted content with an explicit unconfirmed
airport-association label. Other association queries retain the original issue.
The source issue and both variants stay in durable storage, and global unresolved
counts remain unchanged; no airport alias is guessed. Captured JOH/JNU 10/015
demonstrates agreed station content with conflicting PJOH/PACV associations.
Publication builds these projections; query reads do no reconciliation or FAA work.

Two qualified cases resolve through the ordinary comparator before that fallback:
a supplied numbering year can supplement a witnessed omission, retaining both
spellings in `sourceYears`; complete local or ICAO notice evidence can establish
complementary station and FIR or explicitly rendered airport lookup scopes,
retaining their union and original sets in `sourceIcaoLocations`. These are source
query memberships, not airport aliases. The conversion binds Q's FIR and A's
station/association roles independently, accepting either numbering format and a
witnessed leading keyword omission without removing any native notice content.
The ICAO identity path binds every retained envelope to the same supplied FIR
in Q and A and the affected station at the start of E, regardless of the
classification label. It preserves bare and explicitly supplied prefixed station
lookups and composes with the existing complete D-field schedule proof. The
[field-specific proof rules](source-comparison.md#field-and-transformation-rules)
require all unaffected fields and every retained rendering to agree. Populated
year contradictions, arbitrary airport disputes and incomplete evidence still
produce source issues. Raw translations survive lexical comparison unchanged;
exceeding the eight-translation bound remains unresolved.
Native identity/content evidence has one shared parser and comparison key;
domestic notice-number padding is independent of its month and of international
series/year syntax. The content comparison supplies the schedule and association
values used by publication, so merge and diagnostics apply the same decision.

### Issue impact over time

Source uncertainty and operational impact are separate. `impact.ts` can classify
a retained revision conflict as **historical** only when its evidence is complete
and scoped, contains at least two active variants at the same source revision,
and every variant agrees on a valid fixed start/end interval. Structured raw times
must match the normalized interval. Every supplied local/ICAO translation must
parse completely and agree on that interval; unknown translations, conflicting
validity, EST/PERM/unknown ends, unsupported lifecycle, unscoped evidence and
truncated variants remain unqualified and blocking. Upcoming conflicts remain
blocking when their content or supported associations are unresolved.

At or after the agreed fixed end, the durable issue and all variants remain.
Scoped schema-1 responses move that raw evidence to optional `historicalIssues`,
separate from current `issues`; historical evidence does not reduce current
`contentCoverage`. The combined record/current-issue/historical-issue limits and
ID uniqueness still apply. Feed `historicalIssues` counts this retained evidence,
`unresolvedRecords` still includes it, and `blockingRecords` excludes it. Legacy
`continuity` remains incomplete while any issue is retained. The derived feed
`historicalMetadataIssues` counts the historical subset whose content reconciles
and whose disputed associations affect no supported query. Those discrepancies
remain informational `association-metadata` notices after expiration. Other
historical issues still emit `historical-source-issues` warnings; older feeds
without the subset count retain that conservative warning. The status page and
artifact probe use the same counts. Collection, freshness, reconciliation and
current content/association failures remain independent readiness gates.

The index derives applicability against the injected clock and tracks its next
start/end transition. A transition or a rollback across its assessment time rebuilds
the derived indexes and summary even when durable arrays are unchanged. Feed
counts change the HTTP cache boundary. Assessment never changes source clocks,
generation bytes, request journals or the retained lifecycle.

Optional issue `observations` records diagnostic `firstSeenAt`, `lastSeenAt` and
the observed bulk/delta source kinds. These describe local collection observations,
not source revision authority or freshness. An existing issue without recorded
history retains a null first observation; restore does not invent observations.
The latest recorded wall time does not regress on clock rollback. Observation
metadata is checksummed with the issue, bounded by the existing variant/ID limits,
and cleared with that issue when a newer qualified revision resolves it. Health
samples include this history, the source revision, applicability/next transition,
failed content proofs, affected queries and the existing recovery event description.

The retained [October 16 NMS variants](../../../test/fixtures/notams-state-2026-10-16.json)
were captured through deployed scoped reads without a new FAA request. DAA
demonstrates an omitted separator before an interval; LSU and VIO demonstrate
usable filing content with disputed supported ICAO/FIR associations. The bounded
`icao-line-break` proof is specified in the
[source-comparison contract](source-comparison.md#field-and-transformation-rules).
The [surface-identifier spelling rule](source-comparison.md#surface-identifier-spelling)
also reconciles bounded `TXL`/`TWY` letter-number spacing, including the captured
EWR `A 12`/`A12` pair. It requires complete bound native notices and agreement
across all retained renderings, preserves originals, and does not join arbitrary
words, dimensions, lists or other identifier types.
[Native field evidence](source-comparison.md#native-field-evidence) separates
missing validity and conversion references from the fields those renderings do
supply. It combines corroborated identity, validity, schedule and complete bodies,
preserving opaque prose and distinguishing omissions, unsupported syntax and
contradictions. The [monitoring-interval rule](source-comparison.md#ficon-monitoring-interval)
recovers the captured CYS `COND NOT MNT` omission across movement-area families;
that interval never supplies notice validity. Original primary bodies or intact
native body spans and all raw translations survive replay and restore.
The [conversion-subject field](source-comparison.md#conversion-subject-field)
also handles a leading surface keyword carried in Q but omitted from legacy E,
including the retained LAR/RKS/ICT `APRON` cases. It requires an intact native
body, a complete unabridged conversion and agreement on the entire remainder.
`notams-state-machine.test.ts` generates arrival orders and batch partitions with
sparse and contradictory observations, then checks lifecycle precedence, rebasing,
historical boundaries, rollback, HTTP caching, restart and unchanged admission.

Collection-level failures remain strict: malformed/truncated envelopes, missing
source identity or ordering, invalid boundaries, download/parse limits, and failed
durable publication cannot advance the collection watermark. The former
`conflict.json` diagnostic is superseded by checksummed issue records. Logs contain
safe failure codes and changes in unresolved-record counts, not source bodies,
credentials or content references.

Follow same-origin allowlisted content routes; never forward credentials to an
arbitrary redirect host. Preserve safe request IDs for diagnosis. An expired
content reference enters budget-aware recovery, not an unbounded download loop.

The server permits at most three content-download attempts against the same
validated reference within the original 120-second download deadline and the
reference's five-minute lifetime. Transport failures, truncated/empty bodies and
transient source responses can retry after durable spacing/backoff. Partial files
are removed before retry. Long `Retry-After`, authentication failures, redirects,
size limits, local storage failures and shutdown stop recovery. Retrying content
never obtains another `/il` reference or renews authentication; the consumed daily
allowance and original snapshot request boundary remain unchanged.

### Storage and query indexes

Index source IDs, qualified location associations and classifications per
generation. The airport tab and plate views share one airport result. PWA clients
download relevant subsets; retaining other records does not enable unqualified
geographic or route applicability queries.

Indexed reads feed a 128-entry, 32 MiB LRU response cache, counting JSON and gzip
bytes together. Canonical queries share serialization and in-flight compression.
The complete feed status is the cache boundary, so generation, check time,
freshness, continuity, errors and retry changes invalidate even cached empty
results. Oversized responses cache an explicit unavailable result, never an empty
success. Dropping a derived response never drops source records or triggers FAA
acquisition. Response construction checks the 16 MiB limit incrementally, including
individual issue variants, before allocating the whole response.

The listener admits at most 16 simultaneous NOTAM deliveries, holding capacity
through compression and socket completion. Excess readers receive a local 503
with a one-second retry hint; NOTAM health bypasses this limit. The existing socket
timeout bounds stalled clients. These bounds protect local delivery resources;
they cannot increase NMS demand. HTTP receives only the collector's read/status
capability, with no refresh or source-request entry point.

Keep durable state outside the disposable weather cache. Partition it by source
environment and schema/adapter identity. One credential-level collector owns
ingestion; a local writer lock prevents duplicate writers on one host, and
deployment must enforce that ownership across hosts. A database is not required.

- **Budget journal:** durably reserve request class, attempt time and next allowed
  time before sending. Failed or interrupted attempts consume their slot. Persist
  this independently of dataset publication, with file/directory synchronization;
  restart, credential rotation and generation rollback cannot reset allowance.
  Version 2 journals authenticate their fields with a SHA-256 checksum; metadata
  reads are bounded to 16 KiB. Legacy version 1 remains readable and retains all
  existing deadlines, conservatively deriving the first token deadline from the
  last attempt. The next mutation writes version 2. All reservation, completion
  and backoff writes serialize and recheck admission after the preceding write.
- **Dataset generations:** commit resolved records, source issues, indexes,
  watermark and source-check time with a checksummed manifest atomically. Pin readers to a generation and retain the
  previous complete generation during construction. Bound retired generations,
  tombstones and spool files without evicting current notices.

Current hard limits are 64 MiB per bulk download, 32 MiB per delta, 512 MiB expanded
XML, 150,000 records, 2 MiB per XML member, depth 80 and 256 MiB per normalized
generation. Airport responses stop at 5,000 records or 16 MiB, returning unavailable
instead of truncating. UTF-8 decoding is strict for envelopes and XML; invalid
bytes cannot silently rewrite source text. Downloads have a 120-second deadline.
One parsing worker handles each round, with a 180-second bulk deadline and a
60-second delta deadline. Timeout reports `parse-timeout`, separately from source
validation failures. A deployment-host replay on October 20 of 100,000 repeated
FAA sample members (400,301,070 expanded bytes) took 72.6 seconds with the previous
worker, exceeding its common 60-second limit. This is a parser capacity sample,
not a complete live-source or combined-load qualification.
Normalization traverses descendants without allocating intermediate result arrays;
the worker buffers output and gzip chunks in 64 KiB blocks while preserving every
record, byte limit and source boundary.

Before parsing a complete bulk download, the collector durably retains one
checksummed source file of at most 64 MiB plus its environment and original request
time. A local timeout, processing failure or interruption leaves it available for
one local replay after restart, without contacting FAA or changing admission.
A rejected source envelope loses its automatic replay checkpoint. Failed replay resumes ordinary live
deltas instead of repeatedly occupying the collector. Replay still validates the
XML snapshot boundary and saves a candidate that must bridge through a budgeted
delta before clearing reconciliation failure. Expired, future, already published
and superseded recovery checkpoints are removed; corrupt bytes are rejected. This optional
checkpoint never replaces a generation or quota journal, and its orphaned presence
cannot provision a new allowance. Raw downloads deleted by older releases cannot
be recovered by this mechanism.

Independently, every completed bulk download is archived **before parsing** under
`<NOTAMS_STATE_DIR>/<environment>/bulk-archive/`. The last seven downloads remain
after successful publication, parser rejection, replay expiry and restart. Retention
is by original request time, not file modification time; it does not expire the
last useful debugging input merely because no subsequent download succeeds.
Each `<requestedAt>-<sha256>.bin` contains the exact downloaded bytes, including
their original compression. Its checksummed `.json` sidecar records environment,
request time, byte length, SHA-256 and the acquisition release's public source URL.
Legacy checkpoints without that release identity record `sourceUrl: null`.
Archive creation uses a hard link on the durable state filesystem, then commits
the sidecar with a directory fsync. Removing the replay checkpoint leaves those
bytes intact. A restart preserves existing acquisition metadata.

Seven payloads of at most 64 MiB bound committed archive storage to 448 MiB;
the existing one-file recovery checkpoint has its separate 64 MiB bound and shares
archived bytes when linked. Rotation can temporarily retain an eighth archive
until the new entry is durable. The collector prunes only its owned archive names,
including interrupted archive temporaries. Failed/truncated network downloads
are not complete archive entries. Archive directories and sidecars remain private;
there is no HTTP route serving raw downloads or credentials. Archive presence is
evidence of prior provisioning and cannot initialize a replacement quota journal.

Failed delta responses have a separate `delta-failures` archive using the same
checksummed sidecar and seven-download/448 MiB bound. They do not evict full-sync
archives or become replay checkpoints. Sidecars identify the delta kind, rejection
reason and acquisition release. Capture failures remain diagnostic and cannot
hide the ingestion failure or grant request admission.

Use [`tools/replay-notam-bulk.ts`](../../../tools/replay-notam-bulk.ts) for offline
parser investigation. It checks the sidecar and raw digest, then writes normalized
NDJSON and a complete/partial/failure report into a **new** output directory.
The same command accepts failed-delta sidecars; partial results list rejected
member IDs and reasons and never claim a complete collection. It uses the
original source/request times even for old archives, contacts no source, and opens
no collector, live generation or quota journal. The bundled server release includes
`replay-notam-bulk.js` for the same operation. This is diagnostic parsing, not a
new source observation or authorization to publish an archived snapshot as current.

```bash
node --import=tsx tools/replay-notam-bulk.ts /private/bulk-archive/REQUEST-SHA.json /tmp/notam-debug-new
```

Keep current, one complete recovery checkpoint and one candidate generation. During
complete collection, the recovery checkpoint retains the previous distinct dataset;
entering partial collection instead preserves the latest complete manifest, even
when it references the same dataset as current.

Retain cancellation messages/tombstones for two days after the later of their source
update and valid cancellation timestamps. Missing cancellation timestamps use the
source update time; active notices do not expire under this rule. A bulk snapshot's
absence cannot shorten this retention, and the bridge applies the same expiry as
ordinary deltas. Retention does not change source revision ordering or quota.
The lock owner removes unreferenced dataset files at startup and after
publication/candidate disposal, including failed
replacement attempts. Cleanup never removes the admission journal. Empty, duplicate
or older-only deltas reuse the immutable record array, dataset file and airport
indexes. Only the small manifest advances source time and watermark. For a
resolved ID with known lifecycle, the retained record already represents
identical incoming revisions. Group the other variants for comparison. Keep
counting repeated observations of unresolved records. Write changed datasets
in bounded buffers.

Version 2 manifests authenticate both ordinary record lines and tagged issue lines
in the same NDJSON dataset, with separate counts and a shared byte/digest identity.
The manifest itself has a separate checksum covering its source times, continuity
and dataset reference; plausible numeric corruption cannot silently advance a
watermark or make an incomplete checkpoint complete.
Version 1 datasets remain readable; the next publication writes version 2 without
resetting source times or the independent quota journal. Rollback requires a
backend that can read version 2 datasets and journals: never roll back dataset or budget files to make
an older binary start. Current, previous and candidate retain the same bounded
lifecycle. Issue evidence is not silently resolved while restoring or upgrading
saved derivations.

On restore, validate the saved dataset's checksum before upgrading derived end kinds
and revisions from its retained source text/translations. Atomically republish its
manifest when an upgrade changes the content; retain source times, continuity and
quota history. The same validity interpretation applies to saved browser snapshots.
This avoids revision conflicts with unchanged source records after a normalizer fix.
Restoration also reconsiders each complete retained issue through the same
collection rules. Only an issue whose entire saved evidence now reconciles becomes
a resolved record. Truncated evidence, unknown lifecycle and genuine disagreements
remain issues. Save the resulting authenticated generation without changing its
collection timestamps or completeness flag; an incomplete collection still needs
its ordinary replay/rebase. The separate request-admission journal is unchanged.
This makes corrected interpretation available for old issues even when their IDs
no longer occur in the delta overlap, without another FAA request or a quota reset.
Capacity accounting includes current, preceding and
replacement generations, raw text, indexes and temporary work. Insufficient
capacity rejects publication; it never justifies a truncated dataset. If admission
cannot be persisted, stop source requests. Corrupt/missing state needs conservative
recovery, not deletion and a new daily allowance. Provisioning, migration and backup
restoration must account for requests already made with the same credentials.

## Airport query contract

Use `GET`/`HEAD /info-server/api/notams/airports?faaId=…&icaoId=…`. Require at least one named
identifier and accept at most one of each. Both fields describe the same published
airport; trim and uppercase values, preserving their namespaces. Reject malformed,
oversized or duplicate parameters. Catalog `id`, map feature ID, generic `ident`
and NOTAM source ID are not airport-query identifiers.

The client owns the airport-to-alias relationship:

- NavData supplies `faaId` and `icaoId` from one published airport feature.
  `airportNotamQuery` trims and uppercases them while retaining the originating
  field's namespace; it is not an alias lookup service.
- Plates supplies those fields from the actual page's `ProcedureAirport`, together
  with pinned catalog identity, as described under
  [displayed page identity](README.md#displayed-page-identity).
- Send both published IDs when available, including non-`K` ICAO codes. Never
  invent an alias, use a display ID as fallback, or combine IDs from different
  airport records. Missing/conflicting context produces matching unavailable.

The server unions exact matches against its qualified domestic-location and
ICAO-location indexes, deduplicating by source identity. Echo the normalized
selectors and each record's association evidence. A caller-supplied pair is not
proof of an alias relationship and never updates a global alias registry. Additional
associations require independently qualified source evidence. This keeps alias
ownership with the published airport data without adding a second navigation-feed
loader to the weather service.

Return versioned records, supported scope, environment, generation, source-check
time and continuity. Zero means no records for the supplied selectors in a verified
complete generation; absence from the NOTAM index does not prove that an airport
is unknown or invalid. The client must have resolved airport identity before
presenting that zero. This is location coverage, not complete route applicability.
If source fields cannot establish coverage for a supplied namespace, label that
query's association coverage incomplete; an unmatched ICAO-only query must not
imply zero airport notices when relevant records may carry only domestic IDs.
If pagination is needed, pin every page to one generation and expose incomplete
counts until all pages arrive.

Disabled collection or no usable baseline returns 503 with a stable reason code
and appropriate retry hint. Verified saved data can return 200 with explicit stale/
incomplete state. Reads, cache misses and user retries never start NMS acquisition.
Response metadata stays in the body, independently of weather-specific headers.

Airport schema 1 adds `issues` and `contentCoverage` together. Resolved `records`
and `issues` have disjoint source IDs. `contentCoverage` is complete only with
complete collection continuity and no relevant issues; association coverage remains
a separate limit. An issue matches either selector across the union of its source
variants, or every query when unscoped. Source issues are shown separately with
raw versions, including on plates, and qualify collapsed counts even when there
are zero matches. They are never interpreted as an active restriction or charted.

Feed status reports `collectionContinuity`, `unresolvedRecords`, `unscopedRecords`
and optional `blockingRecords`. Retain all source variants and counts. Legacy
`continuity` stays incomplete while any issue exists. Older feeds without
`blockingRecords` count all unresolved records as blocking.

With fresh, continuous collection and no other error, the feed is ready when
`blockingRecords` is zero. That count excludes [qualified historical issues](#issue-impact-over-time)
and proved filing-scope discrepancies affecting no supported query. Current or
upcoming content conflicts, disputed supported queries and incomplete evidence
still block readiness. Metadata-only discrepancies appear in `readiness.notices`
and need no operator action or probe allowance. Other historical issues produce
warnings. See [NOTAM alerts](../../../tools/info-server/maintenance.md#notam-alerts)
for the bounded `notamSourceIssues` samples and full-sync checks.

New clients use airport `contentCoverage` together with association coverage and
original source-check age. An unrelated airport can have fresh, complete content
while global feed health reports unresolved records. Offline persistence validates
and retains the same issues. A recent collection timestamp cannot make an affected
airport's content complete.

Expose feed status at `/info-server/api/notams/healthz`: enabled/environment, generation,
continuity, source check, last completed full reconciliation, latest delta boundary,
record counts, safe failure code and next allowed attempt. Keep process health,
freshness and completeness separate; a successful full sync cannot conceal later
failed deltas. Health output excludes credentials and temporary content references.

The shared server health additionally exposes `notamReconciliation`: completed
full-sync age, pending state, durable last attempt/failure and the next allowed
bulk attempt. Fresh deltas do not erase this history. An overdue full sync
blocks aggregate readiness while continuous local reads remain available.
See [NOTAM alerts](../../../tools/info-server/maintenance.md#notam-alerts) for
the warning threshold and diagnostic-file recovery behavior.

## Navaid query contract

Use `GET`/`HEAD /info-server/api/notams/navaids?navaidId=…` with exactly one 2–5 character
alphanumeric station identifier, trimmed and uppercased. Reject duplicate,
malformed and foreign query parameters. `NotamNavaidSnapshot` is schema 1 with
`scope: navaid-location`, the echoed `navaidId`, and the compatibility value
`associationCoverage: incomplete`. Airport and navaid namespaces
remain distinct in guards and cache keys, even when their identifier strings coincide.

The exact station-location lookup is complete within that scope, not a combined
station, airport and procedure search. Relevant/unscoped source issues and
collection gaps still make `contentCoverage` incomplete. The navaid reader uses
content/collection coverage for its status. Current guards accept either
association value, but the server retains `incomplete` because already deployed
schema-1 clients accept only that value.

This endpoint reads the existing global generation's domestic affected-location
index. It does not query accountability, invent ICAO aliases, filter source records
by interpreted facility type, search dependent procedures or contact FAA. It
retains all matching resolved records and relevant/unscoped source issues, with
the same source-check times, continuity, content coverage, bounded response cache,
compression, delivery limits and failure behavior as airport reads. Introducing
the route changes neither source acquisition nor durable server generations.

## Regional query contract

Use `GET`/`HEAD /info-server/api/notams/regions?artccId=…&firId=…` with at least one published
selector. `artccId` is a three-letter US Center identifier beginning with `Z`;
`firId` is an explicit four-letter ICAO identifier. Trim and uppercase them;
reject duplicate, malformed and foreign parameters. `NotamRegionSnapshot` is
schema 1 with `scope: region-location`. Association coverage is complete for an
explicit domestic ARTCC filing location; FIR-only reads remain incomplete because
domestic notices may lack ICAO aliases. Content issues and collection gaps still
qualify the returned content. Neither status establishes flight applicability.
Its cache namespace remains distinct from airport and navaid queries.

Read the existing domestic affected-location index for `artccId` and ICAO index
for `firId`. Union by source identity; retain all classifications, source text,
regional and unscoped source issues. Do not infer FIR aliases or match
accountability. Regional reads use the same response limits, freshness, continuity,
compression and bounded caches as airport reads, and never contact FAA. This
establishes filing-location membership only, not geographic or route applicability,
national notice coverage, or coverage of adjacent regions. The airport's regional
association does not establish which other centers a flight will traverse.

## Info server integration

Use `createInfoServer`, `info:serve`, `info:build` and `zlayer-info.service` for the
shared listener on port 8787. The [server guide](../../../tools/info-server/README.md)
describes common operations; this section defines the wiring for the collection
and query contracts above. No additional workspace or service framework is needed.

### Module and lifecycle boundaries

`createNotamService` runs alongside the weather updaters. Its API includes
`restore`, `refresh`, `readAirport`, `readNavaid`, `readRegion`, `status` and
`close`. Keep transport, clock and cancellation injectable through typed
options. Only `main.ts` should load environment settings and credential files.

| Module | Responsibility |
| --- | --- |
| `tools/info-server/notams/service.ts` | Single ingestion owner, admission, bootstrap/delta/recovery state, query indexes and lifecycle |
| `tools/info-server/notams/collection.ts` | Per-ID resolution, bounded source issues, and full-reconciliation evidence |
| `tools/info-server/notams/identity.ts` | Precise revision ordering, shared notice identity/year evidence and source-ID cancellation predicate |
| `tools/info-server/notams/cancellation-identity.ts` | Cancellation envelope/reference evidence and qualified primary-body roles, including quoted notice headers |
| `tools/info-server/notams/association-scopes.ts` | Qualified complementary station and FIR/airport source lookup scopes |
| `tools/info-server/notams/impact.ts` | Pure fixed-interval assessment for retained issues, independent of source resolution |
| `tools/replay-notams.ts` | Isolated baseline/candidate checkpoint replay and reviewed release differences |
| `tools/info-server/notams/revision.ts` | Qualified revision ordering, explicit comparison decisions and lifecycle precedence; no collection scheduling |
| `representation.ts`, `notice-evidence.ts`, `notice-comparison.ts`, `source-text.ts` | Shared bounded envelope parsing, original source spans and complete text-equivalence evidence; no acquisition or UI state |
| `tools/info-server/notams/client.ts` | OAuth renewal, allowlisted NMS requests, bounded downloads and source error classification |
| `tools/info-server/notams/admission.ts` | Durable request reservations, completion/backoff writes, provisioning and legacy quota-journal validation |
| `tools/info-server/notams/store.ts` | Writer-lock ownership, checksummed dataset generations, restore/reconciliation and atomic publication |
| `tools/info-server/notams/lock.ts` | Kernel-backed single-writer lifetime lock |
| `tools/info-server/notams/normalize.ts` | Namespace-aware AIXM/source normalization, identity and lifecycle validation |
| `tools/info-server/notams/http.ts` | Strict local route parsing and snapshot responses |
| `tools/info-server/notams/tfr-service.ts` | Independent graphical TFR acquisition, durable admission, index/detail publication and lifecycle |
| `tools/info-server/notams/tfr-state.ts` | Private snapshot encoding, rollback compatibility and retained XML times |
| `tools/info-server/notams/tfr-scheduling.ts` | Pure detail selection and next-detail deadline planning, sharing request-time bounds with the TFR transport |
| `packages/contracts/src/` | Versioned NOTAM delivery types and guards, following the package's existing layout |

The server normalizes source facts; flairs and plate matching remain plugin
derivations. Keep React/workspace state out of the backend, and secrets/filesystem
paths out of shared delivery types. Split further modules only for distinct work.

`NotamStore` restores its `admission` journal while holding the same writer lock,
before reading or upgrading dataset generations, and drains queued journal writes
before releasing ownership. The source client receives only this admission
component. Dataset recovery cannot grant request allowance; journal schemas,
checksums, provisioning markers and cooldowns remain independent of generations.

Wire lifecycle into `server.ts` as follows:

1. Construct with the shutdown signal and restore local state independently.
   Report NOTAM loading until ready; weather startup never waits for FAA access
   or NMS recovery.
2. Let the existing 30-second update tick call a cheap, nonblocking
   `notams.refresh()`, enforcing the [sync policy](#sync-policy) with one in-flight
   round and no queued catch-up. Preserve `startUpdates: false` for tests.
3. Serve published generations through the [query contract](#airport-query-contract).
   A browser abort cancels its response, not shared ingestion.
4. In idempotent `close()`, stop admission, abort transport/parsing and drain
   bounded durable writes before releasing the lock, within the shutdown deadline.

NMS failures affect only NOTAM readiness. Sanitize errors before the server's
generic logger: safe codes and permitted request IDs only, excluding tokens,
credentials, content URLs and upstream bodies. Recovery stays within the service
rather than restarting the weather process.

### Reuse and resource isolation

Reuse HTTP methods, exact-origin CORS, `no-store`, security headers, compression,
cancellation and bounded worker patterns through small helpers as needed. Keep
weather's `Resource`, `PreparedFamily`, route classification and `WeatherCache`
unchanged in ownership; NOTAM reads never enter `cache.get()`. `UpstreamQueue` is
in-memory admission and cannot replace the durable budget journal. NMS owns its
queue and does not inherit weather's test `spacing` override.

Bulk decompression/XML normalization runs in one cancellable parsing worker;
credentials remain in the parent, which passes private spool paths. The build
emits that worker beside the server bundle. The parent streams normalized records,
merges revisions, builds indexes and publishes generations with asynchronous file
writes. Merge, sorting, hashing and serialization still consume parent event-loop
time. Combined weather/NMS load measurements must qualify that work before
deployment; move generation construction into the worker if latency requires it.
The [parsing bounds](#storage-and-query-indexes) distinguish bulk and delta
deadlines and retain completed downloads for local recovery. Qualify both parsing
headroom and live delivery under combined deployment load.

Measure weather latency and preparation during bootstrap, deltas and NMS failure.
The checked-in systemd unit defaults to a shared budget of four CPUs' worth of
time and 4 GiB across the process and workers; deployments may override it.
Set the [storage/resource limits](#storage-and-query-indexes) within
measured headroom; adding a worker does not add memory capacity.

### Configuration and credentials

`main.ts` loads these server-only settings:

| Setting | Meaning |
| --- | --- |
| `NOTAMS_ENABLED` | Defaults to false; explicit collection enablement |
| `NOTAMS_ENVIRONMENT` | Required when enabled: `staging` or `production`, selecting fixed data/auth hosts |
| `NOTAMS_STATE_DIR` | Dedicated durable directory; local default `.cache/notams`, deployed outside the weather cache |
| `NOTAMS_CLIENT_ID_FILE` | Private file containing the FAA workbook's Key, used as OAuth client ID |
| `NOTAMS_CLIENT_SECRET_FILE` | Private file containing the FAA workbook's Secret |

Use an optional systemd `LoadCredential` drop-in or Docker read-only secret mounts.
Disabled deployments need neither file. Never put secrets in `VITE_*`, checked-in
configuration, command arguments or image layers; access tokens stay in memory.
Invalid enabled configuration reports NOTAM unavailable while weather continues.
Deployment acceptance checks product readiness, not only process health.
The collectors require Linux `flock` (util-linux), including the graphical TFR
collector when NMS is disabled; Docker installs it. A
kernel-owned helper lock is held until collector shutdown, so a process crash
does not leave a stale PID lease. The credential-level single-owner rule also
applies across hosts. Never delete `budget.json` or the provisioning marker to
recover data: missing/corrupt budget state blocks source requests. Corrupt dataset
generations can rebase under the existing budget; a previous readable generation
is retained as incomplete. Source conflicts persist as explicit issues; a legacy
checkpoint invalidated by a conflict still requires a verified recovery bridge.
The local lock protects a state directory, not a credential copied into a second
directory or host. Never start another collector with production credentials and
fresh state. Preserve admission state across migration, failover and rollback.

### HTTP, proxy and deployment changes

The server handles `/api/notams/` before weather's `routeFor` once the public
prefix is removed. It rejects unexpected parameters and ranges, exposes no
arbitrary upstream proxy and includes feed health as `notams` in `/info-server/healthz`.

- `tools/dev-proxy.ts` forwards `/info-server/api/notams/` to the same
  `INFO_API_ORIGIN` target as weather. Both products use one local/remote service.
- The Caddy hosting configuration and optional `docs/development/info-api.nginx.conf`
  forward both API prefixes to the same backend. The nginx snippet's optional SSH
  tunnel uses loopback port 8788; a same-host backend uses port 8787. Reuse the same-origin TLS boundary;
  no additional public listener is needed.
- `zlayer-info.service` includes the persistent state directory
  `/var/lib/zlayer-notams` and configures `NOTAMS_STATE_DIR` there. Keep it stable
  across release symlinks and weather cache swaps. Mount a separate persistent
  NOTAM volume for Docker; the bundle includes the collector's worker.
- Follow the [single-owner staging and handoff procedure](../../../tools/info-server/deployment.md#release-and-rollback).
  Disabling NMS does not stop the separate graphical TFR collector. Offline
  candidate restoration uses independent state copies, disabled background updates
  and blocked source requests. Drain the old service before transferring live
  collection ownership; preserve both collectors' durable admission history.

Multi-host expansion needs a shared admission mechanism or continued single-owner
ingestion before adding collectors.
