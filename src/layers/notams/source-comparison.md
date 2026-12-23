# NOTAM source comparison

[NOTAM guide](collection.md#collection-and-delivery)

This contract governs source-conflict decisions and equal-revision reconciliation. It establishes when
two retained representations supply the same content; it is not a validator of
every aviation statement or an implementation of every NOTAM processing procedure.
Acquisition, source ordering, cancellation and publication have separate owners.

## Authority and applicability

The implementation uses the following sources, with the local-envelope review
updated on 2026-10-28. Standards describe fields and processing principles;
captured NMS evidence qualifies the
specific distribution transformations we automate. A documented manual correction
procedure does not authorize the server to guess a missing fact.

| Source | What it establishes | Implementation boundary |
| --- | --- | --- |
| NMS API 1.0.18, revised 2026-02-12, supplied production OpenAPI | AIXM 5.1 delivery, source-ID queries, updated active/inactive records and bulk acquisition | Namespace-aware `normalize.ts`, bounded collection and existing durable acquisition policy; do not silently migrate to AIXM 5.2 |
| [AIXM 5.1 Event schema](https://aixm.aero/schema/5.1/event/Event_Features.xsd), `NOTAMPropertyGroup` and `NOTAMTranslationPropertyGroup` | Separate identity, issue time, effective interval, Q qualifiers, E text, F/G limits and translations; `year` belongs to the NOTAM number, not its effective date | Preserve the structured fields in our record contract and retained translations independently; schema structure alone establishes neither NMS revision precedence nor which conflicting rendering is authoritative |
| [FAA Order 7930.2U](https://www.faa.gov/regulations_policies/orders_notices/index.cfm/go/document.current/documentNumber/7930.2), including [Change 2 dated 2026-09-30](https://www.faa.gov/documentLibrary/media/Order/7930.2U_Chg_2_dtd_9_30_26_Final.pdf), §8-1-2 and [Appendix B](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/appendix_b.html) | Ordered Q/A/B/C/D/E/F/G fields; replacement/cancellation references; selection-code meanings | Explicit parser states, preserved field boundaries and references; parsing R/C syntax does not grant N-only comparison relaxations |
| FAA 7930.2U [§1-2-1](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap1_section_2.html), [§4-2-1](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap4_section_2.html), [chapter 7](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap7_section_1.html) and [Appendix A](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/appendix_a.html) | Complete keyword vocabulary, local field order, state prefixes, validity syntax and qualifiers | Shared vocabulary and bounded local field states; preserve every prefix/qualifier and punctuation character. These sections do not define NMS local multipart assembly. |
| [FAA Order 8260.19K](https://www.faa.gov/documentLibrary/media/Order/Order_8260.19K.pdf), §§4-5-6 and 8-3-4 | Procedure-amendment administration refers NOTAM requirements to 7930.2 | No additional local transport grammar or permission to rewrite procedure prose |
| [EUROCONTROL OPADD 4.1](https://www.eurocontrol.int/sites/default/files/2021-07/eurocontrol-guidelines-opadd-ed4-1.pdf), ch. 3, §§3.9–3.12, 3.18 (pp. 89–93) and 6.2.2 | Distinct syntax correction, data correction and editing; original evidence retention; query warnings; E-based selection-code correction, QXXXX replacement and purpose upgrades; multipart processing | Lossless parsing separate from correction policy; complete evidence for each transformation; uncertainty is not resolved by arrival order |
| [FAA-distributed foreign NOTAM PDF](https://notams.aim.faa.gov/notamSearch/createNotamPdf?transactionid=76687894) and [retained OBBI variants](../../../test/fixtures/notams-obbi-2026-10-12.json) | A USNOF foreign-data disclaimer is distribution material; NMS can append the expanded wording to both E text and its ICAO rendering | Recognize only the two evidenced terminal statements in active INTL NOTAMN records, then require complete envelope/body equivalence |

OPADD is advisory processing guidance, not the NMS wire contract. The supplied
OpenAPI references FNS NDS WSDD, FNS NDS WSRD and AIDAP IRD. The
[FAA agreement portal](https://aa.data.faa.gov/data/service.jsf?uuid=56910255-54c7-49d9-8577-cf93291bf698)
identifies `WSDD-FNSNDS-001`, but its contents were not obtained. The
[FAA service catalog](https://nsrr.faa.gov/home?page=5) lists FNS NOTAM Distribution
as retired; historical FNS guidance is not automatically the current NMS profile.
Unverified interface details do not prevent a project policy: the priorities below
state our decisions explicitly, with their evidence requirements and implementation
limits. They must not be presented as an undocumented FAA mandate.

### Processing approach and external implementations

[OPADD 4.1, chapter 3](https://www.eurocontrol.int/sites/default/files/2021-07/eurocontrol-guidelines-opadd-ed4-1.pdf#page=81)
provides the processing model: separate conversion, syntax correction and data
correction, retain originals, and expose unresolved ambiguities. Its procedures
include operational staff and publishing-office clarification; they do not
authorize this collector to guess absent facts or choose between conflicting
source versions. Our automated rules need reproducible evidence for each field.

[Digital NOTAM](https://ext.eurocontrol.int/aixm_confluence/display/DNOTAM/Digital%2BNOTAM%2BSpecification)
uses scenario-specific structured facts and validation rules. AIXM transport alone
does not establish that those facts are present: the
[FAA's API explanation](https://www.faa.gov/media/19456#page=1)
distinguishes free-text events from richer digital events within AIXM 5.1. This
adapter consumes retained event fields and text; it does not infer feature
TimeSlices, baseline geography or a Digital NOTAM scenario from a prose match.

[AVWX's NOTAM parser](https://engine.avwx.rest/avwx/current/notam.html) separates
raw and sanitized text and extracts individual fields.
[PyNotam](https://github.com/slavak/PyNotam) uses a grammar for standard ICAO
notices. These are useful parsing examples, not replacements for our NMS revision,
cross-representation, persistence and quota contracts. Neither is introduced as a
runtime dependency. We keep bounded source spans, field states and explicit
acceptance policy in the existing TypeScript pipeline.

The resulting boundaries are:

- Extract supported fields without treating a missing field as loss of every
  other field. Complete-notice parsers remain strict; partial extraction cannot
  establish complete identity, validity or lifecycle by itself.
- Compare opaque text by equality. Interpret a named operational field only when
  recovery needs it; do not require understanding every restriction to retain it.
- Combine supplied evidence for omissions, check every supplied contradiction,
  and keep unsupported syntax distinct from conflicting data. Field diagnostics
  explain the acceptance decision; they cannot grant a health exception.
- Preserve all raw translations and select an original body or native body span.
  Never assemble a new restriction from pieces or let two incomplete renderings
  erase text neither can explain.

## Conflict-resolution priority

Apply these decisions in order, within the same source environment and identity.
A rule resolves only the fields it covers. In particular, a text-equivalence proof
cannot waive a lifecycle, identity, time or location conflict. These are project
decisions informed by the references above, not a ranking of XML, ICAO and local
text by format or a numerical confidence score.

| Priority | Decision and required evidence | Current implementation |
| --- | --- | --- |
| 1. Establish identity and completeness | Match the canonical NMS source ID; validate the envelope and lifecycle; require all parts and retained variants for a content proof. Notice number, airport or similar prose alone cannot link two source IDs. | Implemented, including bounded/truncated evidence handling. |
| 2. Apply a qualified source revision | A later NMS source update supersedes the prior revision for that ID. Retrieval time, issue time and unqualified AIXM counters do not establish that relationship. | Implemented using update time through nanoseconds. Equal-time observations remain subject to content/lifecycle comparison; counter differences cannot select a winner. A separate publisher-correction message workflow is not implemented. |
| 3. Establish notice identity, then apply lifecycle evidence | All supplied classification, number, series, year and change-type values must agree through the shared identity rules. At equal ordering, a qualified original-ID cancellation timestamp takes precedence over omission of that optional timestamp. A replacement/cancellation notice's textual reference alone does not authorize deleting another NMS ID. | `identity.ts` owns precise source ordering, identity omission evidence and the cancellation predicate; `revision.ts` applies lifecycle authority only after identity agrees, including for duplicate inactive observations. |
| 4. Prefer a demonstrated native witness over its conversion | When DOMESTIC/FDC variants establish the same complete, record-bound native notice, use that witness to reconcile auxiliary conversion differences. A missing native validity suffix may use a complete native witness or the separate field-evidence rule below, which checks every conversion. A `LOCAL_FORMAT` or `OTHER:ICAO` label alone supplies no authority; an INTL translation is not automatically inferior to structured XML. | Implemented for the documented native-notice grammars and [native field evidence](#native-field-evidence); all structured operational fields still undergo comparison. |
| 5. Resolve a qualified coding discrepancy | Use a complete operational statement to establish a dependent coding value only through a named, bounded rule. Require record-bound envelopes and agreement on all unaffected fields. | Implemented for the four closure subjects, QXXXX replacement and supplied purpose-upgrade chain below. Other code/qualifier corrections are not implemented. |
| 6. Supplement a demonstrated omission | A supplied numbering year, NOTAMN change type, optional association, reference, translation or schedule may supplement an absent value only under that field's qualified compatibility rule. Identity omission proof is also available before lifecycle decisions. Two supplied, different values are not an omission. | Implemented for the documented field cases below; there is no generic nonempty-field-wins merge. |
| 7. Reconcile equivalent representations | Compare complete meanings using the supported lexical, schedule, multipart and distribution-annotation rules. Select a retained original for presentation only after equivalence is established. | Implemented; distinct qualified raw translations remain retained. Shorter text is a presentation choice, never evidence of truth. |
| 8. Contain the remaining disagreement | If only auxiliary airport associations disagree, publish the agreed filing scope and retain the disputed alternatives. Otherwise retain the bounded issue and report `contradictory` or `unproven`; independent records continue advancing. | Implemented. A sparse repeat at the same revision cannot erase retained contradictory evidence. |

An authentic, ordered correction from the responsible publisher/processor is
stronger evidence than the superseded version. OPADD §§3.12–3.15 distinguish
corrections from duplicates and direct conflicting same-number content to query.
Its instruction to use the last processor version assumes that correction chain;
it does not establish response-arrival precedence among NMS bulk, delta and
single-ID queries. The server therefore gives none of those endpoints an intrinsic
authority advantage. Repeated copies from one distribution system are not
independent votes.

### Field-specific boundaries

These boundaries apply even when one variant appears more detailed or plausible:

- **Identity and references:** preserve series/number/year and N/R/C relationships.
  Decimal zero padding can compare equal. Do not repair a year from effective
  dates or choose a different source ID from a matching header. The OBBI example
  below demonstrates equivalence without establishing a corrected year.
- **Validity and schedule:** keep B/C boundaries, EST/PERM status and D's activity
  windows distinct. A shorter interval or a longer closure is not automatically
  more authoritative. Supplementation requires the complete matching witness;
  supplied unequal operational times remain conflicting. The shared schedule
  projection compares `SR`/`SS` symbolically without evaluating solar activity.
  A complete, record-bound ICAO NOTAMN D field or matching domestic native body
  may witness omitted schedule metadata; all retained renderings and supplied
  structured days/endpoints must agree. This rule applies by evidence, including
  MIL/INTL notices, rather than by preferring an ICAO translation label. See the
  [schedule contract](collection.md#collection-and-delivery) and the retained
  [October 13 source pairs](../../../test/fixtures/notams-schedule-2026-10-13.json).
  Schedule omission and Q-code/purpose qualification can compose: every retained
  envelope must bind identity, interval and primary body, all supplied schedules
  must fit the same complete D field, and the complete envelope set must otherwise
  be equal or satisfy the existing qualification rule. A missing structured
  schedule cannot make a previously qualified Q-code disagreement reappear;
  differing supplied schedules or operational text remain unresolved.
- **Operational body and qualifiers:** OPADD §3.18.3.3 permits clear E content to
  determine the selection code without downgrading purpose. This supports a
  bounded semantic rule, not a blanket E-over-Q or prose-over-XML preference.
  Changed restrictions, exceptions, purpose, traffic or scope need their own proof.
- **Altitude and geography:** Q filtering bounds and F/G operational limits serve
  different roles. OPADD's qualification and item-processing guidance (pp. 89–97)
  allows coverage that is deliberately broader
  than the detailed statement. Our policy must not narrow a radius, intersect
  altitude ranges, copy Q levels into F/G or erase a disagreeing location merely
  to obtain equality. Such automation is not implemented.
- **Warnings and distribution material:** preserve operational query warnings.
  Only recognized distribution material can be segmented, with the originals
  retained and complete content agreement established. An unfamiliar footer is
  still evidence, not automatically noise.

### NMS revision ordering

Order records for the same NMS source ID by `FNSE:lastUpdated`, preserving precision
through nanoseconds. The supplied production API's `/v1/notams` `lastUpdatedDate`
parameter identifies modifications (creation, update and cancellation) by their
modification time. An equal timestamp establishes only a shared source-time
boundary: it does not establish identical content or order AIXM counters.

[AIXM 5.1 Temporality 1.0](https://aixm.aero/sites/default/files/imce/AIXM51/aixm_temporality_1.0.pdf),
§§2.6, 3.2 and 3.8, identifies corrections within a feature/TimeSlice and evaluates
overlapping changes with validity information. Higher corrections replace the same
slice; they are not a universal ordering of NOTAM records.
[AIXM 5.1.1 Temporality 1.1](https://aixm.aero/sites/default/files/imce/AIXM511/aixm_temporality_1.1.pdf),
§3.6, explicitly removes an ordering role from sequence numbers. NMS advertises
5.1; the adapter does not silently adopt a later temporal model.

Sequence/correction values do not break timestamp ties. They are provenance,
separate from the operational-content comparison: when identity, applicability,
lifecycle and every content field reconcile, differing counters cannot by
themselves establish contradictory notice content. The merge retains the distinct
observed pairs in optional `sourceCounters`, bounded to eight pairs. The scalar
pair is the lexicographically smallest observed pair for a stable representation;
it does not identify a winning or newer TimeSlice. Independent maxima must never
form a pair that the source did not supply. Legacy records imply their scalar pair.

This is content equivalence, not an implementation of AIXM correction precedence.
Different operational content still conflicts regardless of counter values.
Overflow and previously truncated evidence remain unresolved. Full reconciliation
and authenticated restore preserve the pairs and source clocks; a sparse replay
cannot erase them. A genuinely later NMS update supersedes the older source-time
group, including when its counters decrease. The captured DVV case showed why
counter inequality must not be treated as operational inequality.

Positive original-ID cancellation evidence retains its separate qualified
precedence at the same source time. Thus a higher sequence or correction number
alone cannot resurrect a cancelled notice. Existing inactive-record handling also
remains independent of any presumed AIXM counter ordering.

This snapshot adapter does not reconstruct general AIXM feature histories or
claim to apply same-slice corrections without feature identity and TimeSlice
context. The ordering decision no longer depends on that missing context. Adding
a future temporal interpreter would require its own retained context and contract;
it is not an outstanding assumption in the current comparator.

The additive counter field needs no generation-schema migration. Old snapshots
remain readable, and saved source clocks and admission journals are unchanged. Previously discarded
variants cannot be recreated from a selected record alone; normal admitted deltas
and full reconciliation supply subsequent evidence. Do not reset request history
or force another bulk request to compensate.

### Decision acceptance criteria

Each additional automatic rule must identify the exact affected fields, evidence
it consumes, applicable source profile, and reason it outranks the alternative.
Preserve the raw evidence needed to reproduce the decision. Check both arrival
orders, repeated delivery, three-way disagreement, omission versus contradiction,
and authenticated restore. A proof for two variants cannot discard a contradictory
third variant. Do not manufacture freshness or clear continuity failures to make a
content decision appear healthy. Local arrival order, response endpoint, majority,
notice issue time, text length and lexical/digest order never establish authority.

Qualification must combine each new rule with the applicable existing identity,
optional-field, representation and lifecycle rules. Exercise active, original-ID
cancelled and separate NOTAMC observations, arrival orders, batch partitions,
sparse repeats, full-snapshot rebasing and authenticated restart. Include
contradictory supplied values, invalid cancellation times, unknown lifecycle and
truncated evidence.
`test/notams-composition.test.ts` uses captured source profiles with explicitly
invented transformations and expected identity/lifecycle outcomes. Extend that
matrix when adding a rule; replaying the current conflict cohort alone is
insufficient qualification. Run `npm run test:info:notams` for this server boundary.

`test/notams-generated.test.ts` also builds notices independently of captured
records. Its fixed seed makes supplementary identities, formatting and omission
choices reproducible; every FAA keyword is crossed with fixed/estimated/permanent
expiry and present/absent D schedules. It sends the generated representations
through chunked AIXM ingestion, all three-observation arrival orders and batch
partitions, sparse repeats, rebasing, cancellation and authenticated restore.
Rotating contrary observations exercise identity, year, interval, schedule, body,
Q/A fields, limits, unsupported translations and a third scope while unrelated IDs
advance. Failure output includes the seed and case parameters. The grammar comes
from FAA §1-2-1 and §8-1-2; omission and scope reconciliation expectations come from
this project's rules. Invented bodies test preservation, not operational validity.

Treat presentation, optional metadata and field roles as independent dimensions.
For example, domestic/international headers, station/FIR A fields, keyword and
station wrappers, fixed/estimated/permanent validity, whitespace and missing years
can combine in one notice. A captured example establishes provenance; a generated
matrix checks those combinations and their nearest contradictions. Unknown body
prose needs no operational interpretation when the whole supplied bodies agree.
Unsupported syntax cannot establish a correction, and must remain distinct from
proved unequal content. Neither an unrecognized rendering nor a human typo
authorizes guessing a location, frequency, date, limit or restriction.

## Processing stages

1. `representation.ts` creates bounded lexical views with original token offsets
   and parses local/ICAO envelopes through field states. `parseLocalFields` exposes
   absent validity without discarding the header/body; `parseIcaoConversion`
   exposes the known missing domestic R reference without fabricating it.
   `parseLocalNotice` and `parseIcaoNotice` retain their strict contracts. No
   acquisition, record precedence or correction policy belongs in these parsers.
2. `notice-evidence.ts` accounts for the whole record body and **every** retained
   rendering. It distinguishes equal enclosing text from a notice whose identity,
   location, interval and schedule also bind to the structured record.
   Native evidence is parsed and bound once per immutable record, then shared by
   identity, text, schedule and association decisions. Its compact cache retains
   content and comparison keys, not token graphs. Domestic month/number keys
   ignore decimal zero padding only; an international series-number/year header
   cannot masquerade as a domestic number or supply missing-year authority.
   `notice-native.ts` separately combines native/conversion fields when that
   complete-native proof is unavailable. `notice-body-fields.ts` owns named body
   slots and preserves all surrounding opaque content.
3. `notice-comparison.ts` applies the evidence rules below;
   `notice-qualification.ts` owns the standards-based Q-code and purpose rules.
   Comparison selects an original body and reports the proof and failure kind.
   It never writes a corrected Q line, invents a body or advances source time.
   Complete evidence rules run independently. A shared ICAO proof cannot disable
   a native-rendering rule needed after merging or restoration. Priority chooses
   the retained presentation only; each rule must account for all supplied
   representations in the fields it covers.
4. Server `identity.ts` establishes revision and notice identity independently of
   operational text equivalence. `content.ts` evaluates structured-field and
   representation evidence together, returning both the comparison and the
   selected original schedule/supplied association scopes. `revision.ts` applies
   lifecycle authority and merges those evaluated values; it does not recompute
   acceptance or infer publication values from diagnostic proof names.
   `structured-fields.ts` assigns every `NotamRecord` field a comparison rule or
   an explicit owner (source ordering, publication metadata, retained evidence,
   counters, digest or query projection). The exhaustive TypeScript policy and
   rule dispatch require a decision when the record contract or rules grow.
   `collection.ts` retains unresolved variants;
   `store.ts` authenticates and replays them on restore. Health derives from that
   same result, without a separate allowance for an inconvenient conflict.

`resolveNotamRevision` is the shared pure decision for one source identity. It
first selects the newest qualified source-time group, then applies identity,
lifecycle and content rules. It returns a resolved record with named proofs or an unresolved
reason with comparison evidence. Collection, authenticated restore and filing-scope
projection consume this result; ordinary source uncertainty does not throw.
The array-based `mergeNotamRecords` compatibility API still throws for callers
requiring a completely resolved array. Envelope, ownership and storage failures
remain failures of their separate owners.

Structured comparison uses field meaning rather than a generic fuzzy match.
Primary and ICAO location lists compare as sets of exact codes: order is not
membership, but adding, removing or substituting a primary location is a conflict.
Optional ICAO omissions and qualified complementary scopes keep their separate
evidence requirements. No prefix stripping, inferred aliases or spelling-distance
correction is allowed. Equivalent sets report `location-set-equivalence`.

Effective start/end spellings compare through the UTC grammar already accepted by
ingestion: compact minutes/seconds and ISO UTC seconds with up to nine fractional
digits. Both values must parse, agree with their derived timestamps and denote
the same exact instant, including sub-millisecond precision. EST is admitted only
for a known estimated end; the independent end-kind rule still constrains fixed,
estimated, permanent and unknown validity. Unknown/invalid dates and unsupported
time zones cannot establish equality. This reports `validity-time-equivalence`.
Neither rule rewrites source fields or advances source clocks: the merged record
keeps an observed original spelling/order; full-sync raw archives retain the
bulk input for replay. These are constructed representation tests, not claims of new
captured FAA incidents. All other identity, lifecycle, body and schedule rules
still apply, and a contrary third observation remains a constraint.

Batch merging defers initially conflicting pairs and retries them against admitted
evidence until no further observation can merge. Each successful pass removes at
least one pending observation; a pass without progress returns the remaining
comparisons as explicit issues. Confirming renderings can complete chains of
proofs without a one-retry assumption. Every deferred variant must pass the
ordinary rules; arrival/digest order grants no authority, and representation and
retained-evidence bounds remain enforced.
Filing-scope projection uses this same batch resolver after checking that every
variant has the same source identity and revision. It excludes only the disputed
ICAO associations from comparison; a later confirming witness can establish the
agreed content without granting a disputed alias or clearing the durable issue.

Evidence caches use record-object identity and retain compact content only, not a
second national dataset of token graphs. Records are treated as immutable.

## Field and transformation rules

### Structured text and rendered notices

[FAA Order 7930.2, §8-1-2](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap8_section_1.html)
defines E as the description and F/G as separate altitude limits. The
[AIXM 5.1 Event schema](https://aixm.aero/schema/5.1/event/Event_Features.xsd),
`NOTAMPropertyGroup`, separately declares `text`, `lowerLimit`, `upperLimit` and
`translation`; `NOTAMTranslationPropertyGroup` carries rendered representations.
These field boundaries were rechecked on October 19, 2026. They do not require
AIXM `text` to duplicate F/G.

Source reconciliation accepts either an exact complete E body or the existing
complete E-through-G rendering, after the supported lexical transformations.
Each retained ICAO translation must parse completely and account for that body.
F/G stay in its comparison key and raw translation: changed limits, units, datum,
missing versus supplied limits, and partial E/F/G bodies still need independent
proof and remain unresolved. This establishes representation binding, not authority
to correct or infer altitude values. It composes with the existing year, schedule,
and distribution-annotation rules; none bypass the other content checks.

`icaoEvidence` requires the explicit `aixm` mode for this source-text layout.
The default rendered-text mode and its separate cache retain the client subject
recovery contract. Source code alone never changes PWA interpretation implicitly.

The retained KLSF/MYEH cohort exposed one common field-binding gap through two
symptoms: an omitted structured year and a terminal foreign-data disclaimer.
`test/notams-composition.test.ts` covers the real pairs through AIXM decoding,
arrival order, delivery partitions, sparse repeats, cancellation and two restarts.
Its constructed matrix varies separate/rendered limits, field spacing, missing
year/schedule/associations and contradictory third variants. Tests must derive
expected field ownership from the schema, rather than building every fixture by
copying the entire rendered E/F/G tail into AIXM `text`.

The [November 19 KORD capture](../../../test/fixtures/notams-encoding-association-2026-11-19.json)
supplies an additional bounded encoding witness:
one AIXM body contains `O&amp;apos;HARE`, while its complete ICAO rendering and the
other observation contain `O&apos;HARE`. In AIXM comparison only, one additional
recognized XML-reference layer may bind the entire body to its independently
parsed ICAO E field or complete E-through-G text. The rendering must bind notice
identity, locations and interval; supplied schedule values must agree or fit its
complete D field, with ordinary schedule reconciliation still required. Every
retained ICAO rendering must qualify, and unknown translation types cannot supply
this proof. Equivalent envelopes report `icao-body-encoding`.

This is not recursive normalization: the lexer, translation parsers and client
rendered-text evidence still decode once. The rule cannot repeatedly decode bodies
or normalize nested translations; missing or contrary witnesses remain unresolved.
Merging selects an observed original body and retains
every raw translation. Estimated validity uses the existing independent native
EST witness; the encoding rule cannot select an expiry or refresh source clocks.

### Numbering-year omissions

`source-year-omission` admits an empty structured year paired with one supplied
four-digit year at the same precise NMS revision, after all other supplied notice
identity fields agree, including a separately qualified [change-type omission](#change-type-omissions).
Identity evidence is reusable across representations and
lifecycle transitions. At least one observation must supply a complete native
DOMESTIC/FDC notice or complete ICAO evidence bound to that identity and interval
after applying the supplied year to a comparison view. Each supplied schedule
must fit its ICAO witness; an omitted schedule does not prevent identity proof.
Decimal zero padding has the same meaning in identity comparison and ICAO binding.
Separate content comparison still checks every supplied schedule, body,
translation, location and effective time across the observations. The FDC wrapper
proof can use the same native witness.

A separate NOTAMC message can witness its own numbering year through a complete
ICAO cancellation envelope: matching notice identity, item A location, item B
start and the entire primary body. [OPADD 4.1](https://www.eurocontrol.int/sites/default/files/2021-07/eurocontrol-guidelines-opadd-ed4-1.pdf),
§2.3, excludes items C/D/F/G from NOTAMC; its NMS retention end is not item C.
The [October 18 OJKF pair](../../../test/fixtures/notams-notamc-2026-10-18.json)
combines that envelope with an omitted year and a terse header/A rendering.
A header alone cannot supply the year proof. Supplied headers and structured
references constrain the decision before and after a year has been established;
headers with different years remain contradictory even when both structured years
are empty. A contradictory own identity or referenced notice stays unresolved,
and diagnostics report the evidence fields that prevented resolution. Merges retain
raw translations, the complete primary body needed to bind an enclosing cancellation
or a primary cancellation header, and a supplied reference so sparse repeats and
restart cannot erase those constraints. This establishes only
the cancellation message's own identity, never authority to cancel the referenced
source ID.

The [November 23 MGE pair](../../../test/fixtures/notams-notamc-2026-11-23.json)
quotes an older NOTAM header inside the cancellation's E-text. That quoted header
is body content, not another observation of the cancellation's own identity.
The parser accepts embedded headers and markers only in a single NOTAMC E field
whose entire lexical body matches the independently supplied primary AIXM text.
The enclosing Q/A/B fields must parse, its identity/location/start must bind to
the record, and C/D/F/G and multipart envelopes remain excluded from this proof.
All supplied translations still constrain identity and references, even when a
translation's bytes equal the primary body. Unknown or mismatched renderings
cannot establish the proof. Active N/R parsing is unchanged.

At the same source ID, revision and notice identity, a complete enclosing witness
can also establish the body role of an identical sparse primary text. It cannot
supply a new numbering year by itself or change cancellation authority. When
retention boundaries agree, inactive merging preserves the complete witness's
primary body and binding fields ahead of a terse rendering, so later omissions
do not erase that evidence. Raw originals remain retained; no referenced or quoted
NMS record is cancelled by this comparison. Delivery-order, three-way contradiction,
XML ingestion and authenticated-restart cases live in `notams-composition.test.ts`.

A qualified original-ID cancellation timestamp supplies an alternative identity
witness: it names that source ID at or after the same source revision, even when
its text is terse or the other observation is sparse. The shared predicate
requires `lifecycle: cancelled` and a valid timestamp, including fractional
ordering. An active record or a NOTAMC reference supplies no such authority.
This is an explicit project event policy, not an undocumented FAA precedence rule.
Text equivalence alone cannot grant cancellation authority. Two populated years,
a malformed year, another supplied identity disagreement, or the absence of any
qualified witness remain unresolved. Effective/issue dates never supply a year.

The result retains the supplied year and both actual spellings in `sourceYears`
(`['', suppliedYear]`), including on a cancellation. That authenticated proof
remains valid for the same ID, precise revision and notice identity through sparse
repeats and terse cancellation updates; content and lifecycle retain their own
checks. It cannot cross a revision or clear a third populated-year disagreement,
including across batch partitions, rebasing and authenticated restore. The optional
provenance field requires no generation-format version change.

The [October 18 DWH pair](../../../test/fixtures/notams-cancellation-2026-10-18.json)
shows why identity proof precedes lifecycle: one representation omits the year and
cancellation field, while the other supplies both with the same source ID, source
time and complete notice. The earlier active-only year rule and exact-year
cancellation guard handled their separate cases but failed in combination.
The composition matrix also covers sparse/terse events and missing years combined
with schedules, counters, padding and lookup scopes.

### Change-type omissions

`source-change-type-omission` admits an empty structured type paired with a supplied
`N` at the same source ID and precise NMS revision. A complete native DOMESTIC/FDC
notice or complete record-bound ICAO notice must establish the supplied identity,
body and interval; every supplied schedule must fit its ICAO identity witness.
A native envelope does not spell N/R/C. Its complete binding confirms the `N`
supplied by that source revision, rather than manufacturing a type from the text
or from `lifecycle: active`. This is an explicit project omission policy supported
by retained NMS evidence, not a claim that the FAA schema defaults an absent type.

The [December 2 capture](../../../test/fixtures/notams-change-type-2026-12-02.json)
contains four FDC departure notices with identical full native renderings. One
observation omits the year and supplies `N`; the other supplies the year and omits
the type. The bodies also differ by the native `SID` keyword. Identity comparison
proposes only the values supplied by those observations and validates the year and
type evidence together, before committing either comparison view. The existing
native-body proof then handles the keyword. Applying the year and type rules
independently in a fixed order would leave this complementary evidence unresolved.

Both omitted types remain omitted. Two different supplied types, malformed or
different supplied years, another identity disagreement, missing notice evidence,
and omissions of `R` or `C` remain unresolved. This rule grants no replacement or
NOTAMC authority. A supplied reference or a leading ICAO replacement/cancellation
header contradicts a supplied `N`, including when the header is incomplete. This
constraint runs before inactive merging as well as after omission recovery, so
batching cannot discard a contrary active rendering before a later omission arrives.
An explicit, qualified original-ID cancellation retains its existing presentation
exception: its tombstone can render as NOTAMC and carry a reference while its
original structured type remains `N`. The event grants cancellation authority,
not an omitted-type proof; complete notice or retained type evidence is still
required, and a conflicting supplied structured type cannot be waived.
Words inside operational prose are not treated as leading headers. Unrecognized
lifecycle and invalid or older original-ID cancellation events cannot qualify a
type omission. A cancellation timestamp alone can witness the existing year rule,
but cannot establish an omitted type.

Resolved records keep the supplied `changeType: N` and both actual spellings in
optional `sourceChangeTypes: ['', 'N']`. This authenticated identity evidence can
survive sparse repeats and terse original-ID cancellations at the same revision;
it does not cross a newer source revision or override a contradictory third type,
reference or header. Lifecycle and all operational fields retain their own checks.
Raw translations remain retained through active merging. No source requests,
freshness changes or admission changes accompany collection replay or restore.

`test/notams-change-type.test.ts` retains the observed cohort and exercises its
XML, query, health and restart paths, including truncated and unscoped evidence
that must stay unresolved. Invented omissions cover DOMESTIC/FDC/INTL/MIL profiles,
encoding and terminal-interval rules. The ordinary composition and seeded
generation matrices additionally cross type omissions with years, schedules,
scopes, counters, UTC spellings, cancellation, arrival orders and batch partitions.

### Complementary station and FIR scopes

`complementary-association-scopes` is a query-membership policy grounded in
[FAA 7930.2U §8-1-2](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap8_section_1.html):
item A identifies an aerodrome **or FIR**, independently of the affected station.
The NMS extension exposes supplied station, FIR and airport lookups through the same
`icaoLocation` field. The retained [LSU/VIO](../../../test/fixtures/notams-state-2026-10-16.json),
[FIM](../../../test/fixtures/notams-fim-association-2026-10-22.json) and
[FRA](../../../test/fixtures/notams-fra-association-2026-10-28.json) examples qualify
these distribution forms. The project policy preserves proved query memberships;
it is not a general location correction or a claim that FAA mandates their union.

Active NOTAMN observations must share one identical primary filing location.
Each original association set must contain exactly one code. The two supplied codes
must identify that exact station or its explicitly supplied `K`-prefixed lookup
for the existing three-letter station profile, plus one four-letter association.
No code is manufactured. The association must be witnessed as a FIR or, under
the domestic rule below, an explicitly rendered airport. Two different
FIRs, multiple codes in an original set, more than two supplied scope sets and
arbitrary airport pairs remain unresolved. Identity, source ordering and all unaffected fields still pass the
ordinary comparator. Either of two complete notice witnesses can establish roles.

**Domestic identity:** DOMESTIC records with one three-letter filing location,
matching complete local notices and agreeing supplied numbering years retain
their existing proof. Every complete ICAO-layout NOTAMN conversion must name the
same four-letter FIR in Q. At least one must witness the supplied association
either in Q or in A. An A-only witness additionally needs an international
series/number/year header and the exact filing-station prefix on its complete E
body. This covers the November 19 CKH capture: Q names PHZH in both conversions,
the complete native notice agrees, and the international conversion explicitly
names PHNL in A and CKH in E. Both supplied KCKH and PHNL query memberships survive;
neither is asserted to be an alias or inferred from geography. A may otherwise
identify the filing station, its supplied prefixed lookup or the association;
these fields have different roles. A domestic header
must match the complete native notice's month/number, allowing decimal zero
padding in every retained native rendering and conversion. Month changes remain
different identities. An international conversion header must have a year suffix
matching the supplied numbering year. Two absent years remain absent; dates never
manufacture a year.

Every conversion must match the interval, schedule and entire native body. The
body may carry the filing station prefix or omit its single leading domestic
keyword, as witnessed by the captured NAV/COM conversions. The recognized keyword
set comes from [FAA 7930.2U §1-2-1](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap1_section_2.html).
This is a project comparison policy grounded in those captures, not an FAA rule
permitting arbitrary word removal. Every remaining word must agree; no frequency,
restriction, suffix, altitude limit or unrecognized prefix is discarded. The
complete native body and all original translations remain intact.

An AIRSPACE conversion may also repeat the native body's exact terminal altitude
range in F/G, as captured in the [December 16 HRV issue](../../../test/fixtures/notams-hrv-limits-2026-12-16.json).
Both fields must be present and match the literal lower/upper bounds, units and
datum in that range. Supported bounds are `SFC` below, `UNL` above, two- or
three-digit flight levels, or integer feet with explicit `AGL`/`MSL`. The complete
E body still passes the same comparison. No unit conversion, inherited datum,
Q-level substitution or search for scattered altitude values is permitted.
Partial, differing or unbound F/G remain unresolved. This extends the domestic
scope witness only; it retains all original text and does not validate the
notice's operational accuracy or change the ICAO-identity path.

Every retained conversion must meet these checks, except the captured legacy
domestic NOTAMR conversion: its exact
native notice number, station, interval and NAV body, and the same Q FIR, must
all agree. Its missing reference supplies no lifecycle or FIR authority. Unknown
translations, different FIRs, changed content and arbitrary airport pairs fail.

**ICAO identity:** a complete ICAO NOTAMN can bind series/number/year directly,
independently of the classification label. Every ICAO rendering must account for
its complete structured body and agree on the whole envelope, including Q,
schedule and F/G limits. Both Q's FIR and the single item A must equal the supplied
FIR; the complete E body must start with the exact filing-station token. The
identity, interval and every supplied schedule must bind to each record. A missing
structured schedule may fit a complete D-field witness; after scope proof, the
ordinary schedule-omission comparator must independently establish the hours.
Unknown translations and contradictory supplied schedules cannot use this path.

Optional local renderings must parse completely and agree on their domestic
identity, accountability, station, interval and entire body. Their body may use
the same station-prefix/leading-keyword conversion rule above, but the local
number never establishes or replaces the record's ICAO identity. Local state
preambles and unsupported body/schedule conversions do not qualify. In the FRA
capture, A1526/26 and `!RIU 10/205` are separate retained numbering schemes for
the same supplied source ID; the former binds the international record, and both
ICAO renderings explicitly name KZOA in Q and A.

Scope proof does not bypass the independent text comparator. For example, entity
decoding in a differently numbered local rendering of an INTL/MIL record still
needs native representation authority; a successful ICAO scope proof alone does
not supply it. That unsupported composition remains an issue with all originals.

The resolved record keeps **all** proved supplied lookup codes in `icaoLocations` and
their original singleton sets in `sourceIcaoLocations`. This asserts source
query membership; it does not identify either code as an alias for the other.
It neither guesses a geographic scope nor removes a source association. A sparse
repeat cannot withdraw the established scopes; retained local or ICAO evidence must
still bind to the incoming fields, and every newly supplied rendering must agree.
PJOH/PACV and other airport-to-airport disputes
keep their existing intersection projection and remain unresolved globally.

The scope evaluation returns either the proved supplied codes and witness, or
the first failed check for each attempted witness. The merge consumes those same
values; diagnostics do not rerun a weaker interpretation. Health includes this
explanation for differing supplied associations alongside the independent text
proof and differing fields. The [maintenance guide](../../../tools/info-server/maintenance.md#reading-a-source-comparison)
documents the bounded diagnostic shape and interpretation.

### Comparison and retention

Merging equivalent active content keeps every distinct raw translation, including whitespace-only variants.
Lexical views establish equivalence but do not replace source bytes. The existing
eight-translation representation bound still applies; overflow becomes an explicit
issue rather than dropping a rendering to obtain a resolved record.
Qualified lifecycle precedence retains the selected original inactive rendering
and accumulated year provenance. Its authority to withdraw that source ID is
independent of equivalence with the preceding active body.

The [October 17 aggregate production audit](validation/2026-10-17-conflict-reconciliation.json)
applied these pure decisions in place to all 90 retained source issues: 88 used
the year-omission proof and two used complementary scopes. All 90 resolved in
both delivery orders and retained every raw translation and source revision time;
sparse replay/rebasing remained resolved. The report identifies its immutable
input and candidate-module hashes. This is dated conflict-cohort evidence, not a
whole-dataset release replay or a claim that production was deployed or healthy.

| Field/evidence | Permitted comparison | Required evidence / rejection boundary |
| --- | --- | --- |
| Source ID and revision | NMS ID alias and timestamp ordering through nanoseconds | Counter values remain evidence, not tie-breakers; equal source time still requires content/lifecycle proof |
| Record identity and lifecycle | Exact/qualified rules in `identity.ts` and `revision.ts` | A text proof cannot erase a differing structured value or cancel another source ID |
| Primary and ICAO locations | Exact set membership, independent of list order | No invented aliases; primary omission remains a difference; optional ICAO omission/complementary-scope rules need their own evidence |
| Effective interval | Equivalent supported UTC spellings through nanoseconds, consistent with derived timestamps | Unknown dates cannot establish equivalence; changed instants, fixed/estimated/permanent semantics remain constrained |
| Translation lexical form | Whitespace and observed literal outer `<pre>` | Preserve punctuation, case, unknown markup and literal entity spelling at baseline |
| Surface designator spacing | A witnessed compact letter/number identifier after `TXL`/`TWY` can match its split spelling at a bounded surface-clause slot; closure lists may differ in spaces after commas | Active DOMESTIC NOTAMN, complete bound local notices, every supplied rendering accounted for; no distance, runway, gate or arbitrary word joining; list identifiers, order and separators remain exact |
| XML references | One lexical layer of the five XML entities and valid non-whitespace numeric references; one extra AIXM-body layer only through the complete bound ICAO witness above | No recursive decoding, control-reference tokenization, nested-translation normalization or standalone body guessing |
| UTF-8 body read as Latin-1 | `icao-utf8-latin1`: one uniform byte-encoding difference from an actual retained primary body and matching complete ICAO notice | Printable Latin-1 witness; active, bound single-part NOTAMN envelopes agree under the existing schedule and qualification rules. Retained evidence can bind sparse observations and missing structured hours. Every supplied body and translation constrains the proof. |
| ICAO field spacing | Attached or spaced values at the expected Q/A/B/C/D/E/F/G state | No global marker replacement inside E prose; reordered/duplicate fields fail |
| ICAO whole/multipart body | Exact complete parsed contents; at most 32 complete primary-body copies | All identities, headers, part counts and closing markers agree; no missing/duplicate parts or partial repeated sentences |
| Lost line separator before a time interval | `icao-line-break`: an actual ICAO body line break after a letter and before a valid `YYMMDDHHMM-YYMMDDHHMM` interval witnesses a space or its omission at that exact position | Every active NOTAMN observation has a complete record-bound single-part ICAO notice; all envelopes and unaffected body characters agree. At most 32 boundaries; no F/G limits, unknown translations, arbitrary word splitting or missing interval digits. Supplied local envelopes must match identity, accountability, location and interval. |
| Complete enclosing ICAO notice | Same identity, reference, all eight Q components, A/B/C/D/E/F/G across every retained rendering | Each primary body matches its complete E field or E-through-G rendering; reports `icao-notice` when record-bound, otherwise `icao-rendering` |
| Native DOMESTIC/FDC notice | Same complete record-bound local notice, including supported schedule/body wrappers | Authoritative native evidence can coexist with differing auxiliary ICAO conversions; it does not assert that their Q fields are equal |
| Omitted native validity suffix | `local-interval-omission`: a complete retained DOMESTIC/FDC local notice witnesses another rendering's omission of only its terminal validity interval | Every record binds to the complete witness's identity, body and structured validity; every retained local rendering equals that notice or its entire header/body prefix. Internal body intervals and punctuation remain significant; no inferred endpoints or arbitrary suffix removal. |
| Native and converted fields | `native-field-evidence`: corroborated native identity/body and complete conversion fields establish separate validity, schedule and body facts | Active DOMESTIC/FDC NOTAMN; all supplied fields and renderings constrain the [field-evidence proof](#native-field-evidence). Sparse observations may reuse retained evidence; no inferred lifecycle, year or lookup scope. |
| Omitted FICON monitoring interval | An intact native body and complete N conversion witness an explicitly empty `COND NOT MNT .` slot | The [monitoring-interval rule](#ficon-monitoring-interval) compares the named slot independently of surface, condition and Q code, retaining every other word/value. Monitoring hours never supply notice validity. |
| Native surface keyword carried by Q | A conversion omits only the leading `AD`, `APRON`, `RWY` or `TWY` keyword, while its Q subject pair identifies that same surface | The [conversion-subject rule](#conversion-subject-field) requires an intact native body and an unabridged N conversion. All remaining content and supplied Q components constrain recovery; native and primary keywords cannot be omitted by this rule. |
| E-only versus full ICAO primary text | Identical retained ICAO rendering and complete E-onward match | Existing `icao-body` proof may preserve an omitted C field, but cannot supply that end or authorize a correction |
| Optional ICAO traffic/purpose/scope | A missing value can coexist with a supplied value | Supplied differences need an independent qualification proof; omission does not authorize that proof |
| Selection code | Qualified `QFALC`/`QMNLC`/`QMRLC`/`QMXLC` and `QXXXX` alternatives | Record-bound complete notice, exact whole-body grammar, one retained agreeing code; other fields equal except a separately proved purpose upgrade |
| Purpose | Supplied `M → B → BO → NBO` upgrade chain | Record-bound complete notice; compare against the highest supplied purpose, retain every raw variant; missing/unknown values cannot be ranked |
| Distribution annotation | Two exact terminal USNOF disclaimer forms described below | Active INTL NOTAMN; full enclosing notice/body agreement; originals retained |
| Quality warnings and operational prose | Full content remains significant | `NOTAM SUBJECT TO QUERY`, exceptions, limitations and unfamiliar annotations are not ignorable formatting |
| FDC ODP continuation | Complete native notice plus agreeing ICAO airport, interval and body | [Continuation comparison](collection.md#collection-and-delivery) consumes every token. Only exact footer/heading pairs or heading-only repeats after a period can vary. The observed Q placeholder is limited to the latter form. |
| Unknown representation | No inferred equivalence | Keep bounded evidence and report `unproven`; known differing fields report `contradictory` |

The existing [collection contract](collection.md#collection-and-delivery) additionally
owns schedule supplementation, estimated-end derivation, cancellation, association
projection, truncation and replay. These are independent of text equivalence.

### Native field evidence

`notice-native.ts` evaluates native identity, validity, schedule, body, converted
identity, converted location, Q qualifiers and syntax separately. Assessments use
`agreed`, `equivalent`, `omitted`, `retained`, `unsupported` or `contradictory`.
Only an overall `proved` result supplies publication values. Extraction alone cannot
authorize publication. This path applies to active DOMESTIC/FDC N records with
supplied numbering years and no structured series/reference. Existing identity,
revision, cancellation and association policies remain independent.

All native headers must bind their office, number/year and filing location to
every record. Every supplied native interval and conversion B/C must agree with
the record's raw and normalized validity, including fixed/EST/PERM semantics.
A missing native interval may use corroborating conversion B/C fields. An internal
body interval never supplies B/C. Every body is compared in full; an intact native
body and at least one complete N conversion must corroborate the selected text.
Unfamiliar body prose is usable by equality without an operational interpretation.
Raw primary bodies and parsed fields each decode exactly one character-reference
layer; composing field comparisons never decodes a parsed body again.

Each supplied conversion must have completely parsed, ordered fields. Native
numbers bind domestic conversion headers; international conversion headers must
agree on identity and the supplied year. Converted A fields agree and name only
supplied locations. Different supplied Q values conflict except for the
[airport FICON case](#airport-ficon-with-different-firs). Optional selection,
traffic, purpose and scope omissions may coexist with supplied values. The
selection and purpose correction rules retain their existing scope. No Q field is guessed
from an unfamiliar body, and F/G or multipart conversions need their existing
dedicated proof rather than this native path.

The captured domestic-number R conversion without its reference is exposed as
partial syntax, never accepted as a complete replacement notice. It must bind
the native number and all other fields; a complete N conversion must also be
present. Its three-letter Q FIR may match the supplied modern Q FIR with leading
`K`, as a conversion spelling only. It establishes no query association or
lifecycle authority. Other malformed or unknown translations remain unsupported.

Schedule comparison uses the shared schedule semantics. A complete supplied D
field can witness absent or partial structured/D schedules only when every
supplied schedule fits it; unequal known schedules conflict and unequal opaque
schedules remain unproven. The evaluator returns the actual supplied schedule
alongside the selected body, and `content.ts` consumes those same values. It
never infers a schedule from a body monitoring interval. A selected native-field
proof carries its schedule through the text-comparison result even when both
structured schedules have the same empty or partial value. That earlier equality
must not discard the proved D-field hours during publication or replay.

Sparse same-revision observations can reuse retained native/conversion evidence;
their own fields and complete body still constrain the result. Presentation
prefers a complete original primary body; if none retains the named field, an
intact native body's original source span can supply it. Header/validity removal
uses parser spans, never reconstruction from extracted facts. Raw translations
remain retained, and representation overflow remains an issue. The proof composes
with lexical variants, padding, optional associations and supported UTC spellings;
it does not independently extend year/type omission or scope inference.

### FICON monitoring interval

[FAA movement-area guidance](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap5_section_1.html)
defines observation time and `COND NOT MNT` hours separately from notice validity.
The [retained December 6 CYS pair](../../../test/fixtures/notams-ficon-2026-12-06.json)
demonstrates a missing monitoring interval in a primary body, an absent native
validity suffix, and a legacy conversion missing its reference and the period
after `OBS AT`. These are separate fields and transformations.

`notice-body-fields.ts` recognizes one `COND NOT MNT` slot following a FICON
observation. It leaves surface descriptions, contaminants and all surrounding
prose opaque and significant. The selected complete body must contain valid
monitoring endpoints inside B/C and an observation no later than monitoring
starts. The observation may predate B. Other bodies may have the same interval
or an explicitly empty slot; different supplied endpoints conflict. The period
between that observation and the following named clause may be absent. Other
punctuation, missing clauses, exceptions, measurements and unfamiliar suffixes
cannot be discarded. An intact native body and complete N conversion must
corroborate the entire chosen body through the field-evidence rule above.

The same rule applies across runway, taxiway and apron text without matching a
particular designator, contaminant or Q code. It never guesses monitoring hours,
fills an arbitrary textual gap or uses those hours as the notice-validity suffix.

### Airport FICON with different FIRs

In [BMI 12/111](../../../test/fixtures/notams-bmi-fir-2026-12-23.json), one primary
body lost the monitoring hours. The local text and both ICAO E fields retain
them. Both A fields name KBMI, but the Q lines name KZKC and KZAU. The airport
report can be verified independently of which FIR is correct.

For an active domestic NOTAMN, the native field check can mark the Q qualifiers
`retained` only when all of these conditions hold.

- The source supplies one three-letter filing station outside the `Zxx` ARTCC
  pattern and its `K`-prefixed airport lookup. All supplied ICAO lookups and A
  fields name that airport alone. Projected or combined associations do not qualify.
- The domestic and international NOTAMN headers each have one consistent
  `KZxx` FIR. Both formats are present. At least one Q scope is `A`, and every
  supplied scope agrees. The surface code is `QMRXX`, `QMXXX` or `QMNXX` for
  runway, taxiway or apron respectively. All other Q checks still apply,
  including coordinates, radius and levels.
- An intact local body and every E field confirm the full FICON report and
  [monitoring interval](#ficon-monitoring-interval). Only the period after
  the observation time may differ in E.

Both original Q lines survive in the translations. Neither FIR becomes a lookup
key. A conflicting third FIR, changed location or missing witness keeps the
issue unresolved. The collector applies the same rule on replay and restore.

### Conversion subject field

The [retained LAR/RKS/ICT pairs](../../../test/fixtures/notams-subject-omission-2026-12-06.json)
combine the monitoring-field omissions with a legacy E field that drops `APRON`.
Both native text and an unabridged N conversion retain it; the legacy conversion's
Q subject pair `MN` also identifies the apron. [FAA Appendix B](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/appendix_b.html)
defines the subject pairs. Accepting these captured omissions is our evidence
policy, not a claim that the standard permits arbitrary keyword deletion.

`compareConvertedBodyFields` compares that separately evidenced leading subject
before reusing ordinary body-field comparison for the entire remainder. The shared
surface-code map covers `AD/FA`, `APRON/MN`, `RWY/MR` and `TWY/MX`, independently
of airport, designator or condition. It can compose with monitoring-hour omission
and the observation separator. An explicit different leading keyword, missing or
wrong subject code, changed designator, exception, measurement or interior word
cannot pass. An intact native body and an unabridged complete N conversion must
still corroborate the full chosen text. Every supplied conversion also constrains
identity, validity, schedules and Q qualifiers through the native-field evaluator.
Recovery never removes a keyword from publication, supplies one to primary/native
input, or interprets an operational effect from the Q status alone.

### Witnessed UTF-8 body encoding

The [retained RDM pair](../../../test/fixtures/notams-utf8-2026-11-30.json)
contains `½` in one complete notice and `Â½` in the other. Under
[RFC 3629 §3](https://www.rfc-editor.org/rfc/rfc3629.html#section-3), the UTF-8
bytes for [U+00BD](https://www.unicode.org/charts/PDF/U0080.pdf) are `C2 BD`;
interpreting those bytes as Latin-1 produces the observed second string. This is
evidence of an encoding discrepancy, not authority to change a numeric value.

`notice-evidence.ts` requires an original primary body containing printable
Latin-1 characters and a complete agreeing ICAO notice. `notice-encoding.ts`
compares each whole original body against that witness, admitting only a single
UTF-8-to-Latin-1 rendering. It reads source spans before whitespace normalization:
for example, the second byte of misencoded `à` is NBSP, including at a field's end.
XML references are decoded only once; malformed bytes, partial or repeated
encoding, and inserted byte-order marks cannot establish a match.

Every active NOTAMN must bind identity and interval. Supplied schedules must
agree with the complete D fields; the existing omission rule may supplement
missing structured hours, and equivalent D-field spellings use that same schedule
comparison. All other ICAO fields outside E agree or satisfy the existing
qualification rule. A sparse observation can reuse retained complete notices,
but its own entire body and structured fields must still bind to that evidence.
Optional complete FDC conversions retain their own shared native header, location
and validity and must account for the whole body. They never establish an ICAO
number. Other translation types, multipart notices, F/G limits, controls in the
clean body, other scripts, already misencoded witnesses and substantive
differences remain unresolved.

The result selects the original clean primary body and retains every raw
translation. Merged records expose the same qualified ICAO comparison evidence
to identity, schedule, qualification and association checks, including after
restore. The lexical parser and source strings are unchanged. Ordinary
identity, lifecycle, estimated-end, scope and source-order rules still apply;
authenticated restore can reconsider saved evidence without changing collection
times or quota. No current warning is cleared merely because a byte conversion
is possible.

### FAA local-envelope grammar

`subjects.ts` owns the complete 20-keyword vocabulary in FAA 7930.2U §1-2-1.
The local-envelope parser, domestic conversion proof and interpretation labels
share it. In particular, `CHART`, `DATA`, `DVA`, `AIRSPACE` and `SECURITY` are not
special cases added when a production notice fails. Recognizing a keyword does
not validate its operational use or change the notice's classification.

The local machine consumes accountability, number, location, optional preamble,
keyword, complete body and one terminal validity interval. Chapter 7 permits
state text before `ROUTE` and `AIRSPACE`; the bounded preamble accepts up to 32
two-letter groups, including slash/comma lists. An optional `(U)` immediately
before the keyword remains unverified-source evidence. State text remains part of
every complete native witness, and `(U)` remains in every body comparison form.
Neither is inferred from an airport or added to query associations. Military-use
text after a keyword remains ordinary significant body content.

The lexer recognizes attached dots only at these header boundaries and preserves
them exactly: `MN..ROUTE` retains `MN..`, while `SECURITY...SPECIAL` retains
`...SPECIAL` in the body. This recognizes words in their grammar positions; it
does not assert that dotted and undotted spellings are equivalent. Unknown
keywords, arbitrary leading prose and a state prefix before another keyword
cannot establish a native proof. `...SPECIAL NOTICE...` is not inferred to be a
SPECIAL instrument procedure.

The interval has a ten-digit start, a hyphen, and a ten-digit end optionally
followed immediately by `EST`, or the literal `PERM`. Appendix A uses spaces
around the hyphen; all four spacing choices share the same interval fields.
The validity scanner also recognizes those spaces when qualifying a supplied
estimated end. Changed endpoints and conflicting estimates remain significant.

The [retained November 24 IWD, MKG and IMT pairs](../../../test/fixtures/notams-local-interval-2026-11-24.json)
show complete local notices paired with renderings that omit the overall validity
suffix. Their bodies contain separate `COND NOT MNT` intervals, which remain
operational body text. The comparison layer can prove this one omission from an
actual complete native rendering whose identity, body and interval bind every
record. Each local rendering must equal the complete notice or its entire prefix
through the body's final character, using existing lexical and domestic number
padding rules. All raw renderings survive merging. No complete witness means no
omission proof; an internal interval cannot substitute for it. Changed body words,
punctuation, supplied times or headers remain unresolved. This is a project
reconciliation policy supported by retained NMS evidence, not a relaxation of the
local parser or an assertion that incomplete notices satisfy the FAA grammar.
The compact evidence is recomputed from the retained complete rendering after
merging and authenticated restore, so sparse repeats cannot withdraw the proof
or erase a contradictory third rendering.

The FDC comparison policy permits a structured body to omit the recognized state
header, keyword and/or terminal interval only through complete record-bound native
evidence. Every retained `LOCAL_FORMAT` must still agree on the complete header,
including state spelling and punctuation, identity, body and actual interval.
The `(U)` qualifier and every operational body character remain required. Missing
native evidence, different native states or a conflicting third rendering still
block reconciliation. No state is synthesized or removed from retained raw text.
This covers the November 11, 2026 capture of FDC 6/5098, where both complete native
notices retain `MO..ROUTE` but one structured body starts after it. Tests cross
state-list spelling, keyword/interval omissions, batching and authenticated restore,
including preservation of source clocks, quota and all ICAO conversions.
That policy is distinct from the FAA syntax: neither the order nor the
AIXM translation schema declares arbitrary renderings interchangeable.

Local `PART n OF total` envelopes remain unsupported comparison evidence, including
apparently complete sequences. The supplied NMS OpenAPI and FAQ do not specify
their assembly, identity/interval repetition or footer rules, and the referenced
FNS/AIDAP interface documents have not been obtained. OPADD §6.2 is a European
ICAO profile with a letter-and-count suffix on the notice number and F/G only
on the final part. It does not establish the NMS local profile or authorize
stripping its markers. Existing NMS ICAO `PART` parsing and client transport
interpretation are separate supported subsets, not full OPADD conformance.
Missing parts, unknown profiles and unknown prose remain retained and unproven.

The [October 28 retained variants](../../../test/fixtures/notams-fdc-chart-2026-10-28.json)
contain an identical complete native chart-correction notice, an omitted structured
year, primary bodies with and without the subject prefix, and differing auxiliary
ICAO conversions. Recognizing the subject lets the existing `source-year-omission`
and `local-notice` proofs account for those representations.

The native envelope must still bind the notice identity, filing location, complete
body and effective interval. Subject recognition does not interpret chart-correction
prose or declare the auxiliary ICAO fields equal. Raw translations and year
spellings survive collection, rebasing and authenticated restore; restore changes
no source clocks or admission history.

### Surface identifier spelling

The [October 22 EWR capture](../../../test/fixtures/notams-ewr-designator-2026-10-22.json)
contains the same source ID, revision, interval and closure with `TXL A 12`
in one complete native rendering and `TXL A12` in another native/ICAO rendering.
The numbering-year omission is handled independently by the existing identity
proof. This is a comparison gap, not failed collection or full synchronization.

`notice-designators.ts` compares identifier slots after `TXL` or `TWY` in
APRON/TWY bodies. It admits one/two letters plus one/two digits without a leading
zero, only before `CLSD`, `BTN` or a spelled-out cardinal direction followed by
`OF`. Each joined slot needs an actually supplied compact spelling. Every other
token remains significant. Units, dimensions, comma/hyphen lists, runway/gate
identifiers, unknown boundaries and arbitrary word spacing cannot authorize joining
an identifier's letter and number.
[FAA use-of-terms guidance](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap3_section_3.html)
defines taxiway letter/number designators, cardinal-direction segments, measurement
units and list separators. It establishes those grammar boundaries; the captured
NMS pair qualifies this comparison rule, not a general permission to edit NOTAMs.

The [December 15 IND capture](../../../test/fixtures/notams-ind-list-spacing-2026-12-15.json)
adds the same complete closure with `TWY C2, C7, C8, C9 CLSD` and
`TWY C2,C7,C8,C9 CLSD`. FAA's taxiway-identification rule uses commas between
designators. Comparison admits optional spaces after those commas only in a
2–32-item `TWY`/`TXL` list immediately followed by `CLSD`, within an APRON/TWY
body. Designators have one/two letters and an optional 1–99 suffix. List order,
every identifier, commas and surrounding qualifiers remain exact. This does not
join split identifiers inside lists, expand ranges, infer missing separators or
normalize punctuation elsewhere. At least one supplied rendering has the spaced
list and one has the compact list. The existing complete-native and ICAO checks
below also constrain this case; raw originals remain unchanged.

The `surface-designator-spacing` proof requires active DOMESTIC NOTAMN observations
with complete native notices bound to each record's identity and validity. Native
envelopes must agree. All supplied ICAO renderings must parse, match the compared
body and record interval/schedule/locations, and agree on their complete envelopes;
unknown translation types and F/G limits cannot be discarded. Comparison keys
alone change. The selected body is an observed original, and every distinct raw
translation survives merging within the existing evidence limit. The rule also
runs when a shared ICAO rendering already establishes body equality, so retained
split native spellings remain usable on replay and restart. Changed identifiers,
directions, exceptions, times or a contrary third observation stay unresolved.

`test/notams-designators.test.ts` covers the capture, XML, invented identifiers and
boundaries, rejection cases, all third-variant orders/batches, sparse replay,
rebasing and evidence limits. The composition suite combines this rule with year
omission, number padding, counters, omitted associations/translations, UTC forms
and cancellation; authenticated restart verifies both EWR queries with unchanged
source clocks and admission history.

### Equality and correction have different authority

Equal source renderings need not be internally perfect to be equivalent. The
OBBI capture has structured `year: 2027` and ICAO headers ending `/26` in **both**
variants. The complete envelopes and their operational content agree. Comparison
can establish that the added distribution annotation changes no notice content;
it cannot declare either year correct. Both values remain available unchanged.
A different supplied structured year or ICAO header in the other variant still
conflicts. No year is derived from effective time or silently rewritten.

Semantic correction requires the stronger `recordBound` evidence. For the
[RKTI capture](../../../test/fixtures/notams-rkti-2026-10-11.json), this includes
series/number/year, N type, matching location, interval/end qualifier, schedule and
the whole body. The closure grammar consumes one of these complete statements,
optionally followed by `DUE TO WIP`:

| Statement | FAA Appendix B subject / condition |
| --- | --- |
| `AD CLSD` | `FA` aerodrome / `LC` closed |
| `APRON [designator] CLSD` | `MN` apron / `LC` closed |
| `RWY <direction or pair> CLSD` | `MR` runway / `LC` closed |
| `TWY <designator> CLSD` | `MX` taxiway / `LC` closed |

Runway directions are 01–36 with optional L/C/R suffixes. The automatic proof
admits taxiway designators of one or two letters followed by up to two digits;
apron designators are one letter with up to two digits, or one/two digits alone.
These are intentionally bounded project grammars, not a claim to enumerate every
facility name. Arbitrary words must not become designators: `PARTLY` or `TEMPO`
would change the interpretation. Unrecognized names remain unproven.

At least one retained code must agree with the parsed subject. Other alternatives
must be one of the four closure codes or `QXXXX`; the latter is supported by
OPADD's explicit generic-code replacement procedure (p. 90). F/G limits exclude
this closure proof. Exceptions, other statuses, multiple instructions and unbound
headers cannot authorize it. The `icao-selection-code` proof retains the originals;
replay must still supply the agreeing code as part of the retained set.

OPADD's purpose procedure (p. 91) permits upgrades along `M → B → BO → NBO`.
For otherwise matching, record-bound notices, `icao-purpose-upgrade` compares all
supplied variants at their highest supplied purpose. This does not claim knowledge
of which rendering arrived first or invent an NBO value when only B/BO exists.
Every original qualifier remains in the retained translations; subsequent sparse
or lower-purpose input cannot remove the higher-purpose evidence. The server does
not filter notices by a selected Q-purpose value. Unknown values (including K,
which is not part of this upgrade chain) and missing values do not participate in
this ranking; the existing optional-field comparison remains separate.

Both independent proofs may compose as `icao-qualification`. All other Q
components, headers, schedules and complete E/F/G content must agree. Purpose-only
comparison can preserve identical F/G fields; it cannot correct differing limits.
These decisions reconcile representations, without asserting that two original
Q strings are literally equal or publishing a synthesized FAA notice.

### Distribution material

The two supported terminal statements are:

- `UNITED STATES NOTAM OFFICE DISCLAIMS FOREIGN NOTAM ACCURACY OR COMPLETENESS`
- `UNITED STATES NOF DISCLAIMS FOREIGN NOTAM ACCURACY OR COMPLETENESS`

Whitespace can differ, and the statement can occur in the primary body, the
ICAO translation, or both. Segmentation consumes exactly one terminal statement
with nonempty preceding content. It never searches for a substring to delete.
An annotation following F/G is outside those fields; changed altitude values
still conflict. An annotation embedded within operational prose or before later
fields receives no special removal. Missing words, altered wording, added trailing
instructions and repeated disclaimers do not match the clean form.

Segmentation alone is not a proof. Each parsed translation must account for the
entire primary body, and all retained envelopes must agree under the comparison
policy. No translation is skipped because it fails parsing. Raw translations
remain retained; the selected body is one supplied original, usually the shorter
clean rendering. If no retained translation contains the disclaimer, selection
keeps an original annotated primary body so the disclaimer remains available.
This is an evidence-backed NMS distribution rule, not a claim that FAA Order
7930.2 grants general authority to strip E text.

## Bounds and conformance

Lexical views allow at most 262,144 UTF-16 code units and 32,768 tokens; ICAO
envelopes allow 32 locations/parts and body matching allows 32 complete copies.
Entity handling and compact field consumption preserve original offsets.
Incomplete parts, unsupported envelopes and exhausted bounds remain unresolved.
Wire/member/record limits and source issue truncation retain their existing
independent checks. SNOWTAM, ASHTAM, arbitrary AFTN wrappers and free-form editing
are not silently admitted as understood ICAO NOTAMN envelopes.

Server-scoped conformance coverage:

- `test/notams-utf8.test.ts`: captured RDM recovery, all 95 printable Latin-1
  characters, original byte boundaries, complete-envelope and native-conversion
  constraints, differing third observations, all delivery orders and batch
  partitions, sparse replay, year/hour omissions, purpose and association
  evidence after merging/restoration, rebasing and two authenticated restores
  with unchanged source clocks and quota.
- `test/notams-witnessed-recovery.test.ts`: captured KORD body encoding and CKH
  station/airport associations, chunked XML ingestion, independent encoding,
  keyword, location, expiry, year/schedule omission and counter combinations,
  all arrival orders/partitions, sparse replay, cancellation and rebasing. Contrary
  third observations and incomplete evidence stay unresolved. Two authenticated
  restores verify HTTP scope delivery and health without clock/quota changes or
  upstream acquisition.

- `test/notams-generated.test.ts`: reproducible spec-derived envelope combinations,
  chunked XML, all three-variant orders/partitions, conflicting third observations,
  independent progress, cancellation, replay/rebase and two authenticated restores
  without requests or clock/quota changes. Complete ICAO C-field EST evidence is
  checked without a native interval; conflicting estimates stay unknown. Saved
  fixed-end derivations upgrade during authenticated restore with every original
  source field preserved, including after a second restart.
  `test/notams-scope-diagnostics.test.ts` checks proof failures, successful witness
  values, health propagation and the independence of scope and text decisions.
- `test/notams-structured-fields.test.ts`: set membership, exact UTC equivalence,
  precision and invalid-date rejection, source-value preservation through XML,
  third contradictions, independent identity progress and full-snapshot rebasing.
  `test/notams-composition.test.ts` combines these variations with all 256 masks
  of omission, identity, counter and representation changes across source profiles
  and lifecycle states, plus authenticated restore without clock/quota changes.
- `test/notams-omission-scopes.test.ts`: invented missing-year variants across
  DOMESTIC/FDC/INTL/MIL, captured LSU/VIO/FIM/FRA complementary scopes, independent
  header/A-field/validity/body-wrapper/format combinations, all delivery orders
  and batch partitions, sparse repeats, third contradictions, raw rendering
  retention/overflow and repeated authenticated restore with unchanged source
  clocks/quota. ICAO role cases cover classification labels, bare/supplied-prefixed
  station lookups, FIR spellings, every keyword, schedules, end semantics and
  vertical limits, including the nearest contradictory fields and translations.
  The composition suite combines the FIM and FRA roles with omissions,
  native/structured number padding, counters, UTC representations and cancellation;
  native headers are checked across modern and legacy conversions and surface
  designator proofs. International headers cannot supply a domestic number or
  authorize year supplementation through a misread suffix.
- `test/notams-state-machine.test.ts`: captured separator loss and association
  evidence, generated delivery orders and batch partitions, sparse/contradictory
  replay, lifecycle precedence, rebasing, fixed-end impact, rollback, HTTP caches,
  authenticated restart and isolated baseline/candidate release replay.
- `test/notams-revision-order.test.ts`: timestamp precision independent of
  counters, all three-variant delivery orders, changed operational facts,
  independent progress, full-sync replay, truncated evidence, cancellation and
  authenticated restart with unchanged source clocks and admission history.
- `test/notams-counter-evidence.test.ts`: captured DVV counter-only discrepancy,
  all retained translations, sparse/full replay, bounded paired provenance and
  a matrix of identity, validity, lifecycle and content contradictions.
- `test/notams-qualification.test.ts`: standards-derived closure subjects,
  generic-code replacement, every purpose ordering, combined proofs, confirming
  third-variant recovery in collection and filing-scope queries, retained disputed
  associations, nearest contradictions and authenticated restart with
  unchanged admission and source clocks. These constructed cases are explicitly
  distinguished from captured NMS evidence.
- `test/notams-source-comparison.test.ts`: captured OBBI variants, independent
  annotation placement, compact fields, entity encoding, altitude limits, changed
  Q components/headers/body/quality warnings, multiple retained variants, sparse
  replay, AIXM chunk decoding and authenticated restart with unchanged quota.
- `test/notams-representation.test.ts`: independent field spacing combinations,
  lexical spans, ordering, multipart completeness, RKTI correction, replay and
  HTTP publication/health after restore. The captured CHART pair and constructed
  omission/wrapper combinations exercise native authority, changed content and
  identity, incomplete evidence and repeated restore with unchanged clocks/quota.
- `test/notams-local-grammar.test.ts`: an independent FAA vocabulary expectation,
  generated header/interval/encoding combinations with original source spans,
  retained state/qualifier/punctuation constraints, unsupported multipart rejection
  and repeated authenticated restore. Every keyword is checked with `(U)` and
  attached punctuation; all 190 distinct keyword pairs must stay conflicting
  even when their primary bodies omit the distinguishing keyword, across every
  arrival order and delivery partition. Existing reader subject/evidence handling
  is checked for all 20 plain keywords, independently of operational interpretation.
  The composition suite combines these
  invented cases with XML ingestion, missing years/associations, number padding,
  counters, UTC spellings, body wrappers, cancellation, sparse replay and rebasing.
- `test/notams-local-interval.test.ts`: captured missing-suffix pairs through XML,
  order, partitioning, repeat delivery, rebasing and authenticated restart;
  generated DOMESTIC/FDC headers, EST/PERM, encoding, padding and cancellation;
  internal body intervals and changed body/header/validity counterexamples.
  Restore preserves source clocks and admission bytes without source requests.
- `test/notams-native-fields.test.ts`: strict versus partial extraction,
  captured monitoring-interval loss through XML, every arrival order/partition,
  repeats, rebasing and authenticated restore. Generated DOMESTIC/FDC opaque
  bodies cross validity, schedules, optional scopes, lexical variants and sparse
  delivery, including nested character references that must remain distinct.
  Movement-area families and contradictory third observations check
  body preservation, field diagnostics and lifecycle boundaries. Original source
  spans and raw translations survive without source-clock or admission changes.
  Captured APRON omissions cross XML ingestion and restart; generated surface
  subjects cover opaque restrictions, monitoring fields, sparse inputs and wrong
  codes/keywords. Equal structured schedule omissions must publish the proved D
  field and retain it through repeats and rebasing, while contrary hours block.
- `test/notams-fdc-continuations.test.ts` and `test/notams-reconciliation.test.ts`:
  native authority, retained conflict families, schedules, associations,
  cancellations, full-sync/delta and persistence behavior.
- Collection, admission, server and health tests enforce the unchanged owner,
  lifecycle, freshness and resource boundaries.

For a new family, first classify the discrepancy by this table. Add official
authority where available, complete retained evidence and tests spanning the
equivalence class and its nearest contradictions. Do not add airport/source-ID
exceptions, health exemptions, broad suffix deletion or arrival-order preference.
