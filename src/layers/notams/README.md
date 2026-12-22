# Airport, navaid and procedure NOTAMs

[Documentation](../../../docs/README.md) / Plugins / notams

Airport and navaid details show NOTAM (D) and Flight Data Center (FDC)
notices. **Show raw** opens the original text of each notice. The plate
reader groups relevant notices in a red **NOTAM** bar.
Both use the same client and entry renderer. A separate FAA graphical feed
supplies the persistent TFR chart.

**Coverage is limited.** A filing under an airport or ARTCC does not establish
route applicability. Navaid searches can miss airport-filed notices and
dependent procedures. Ambiguous procedure matches stay visible for review.

## Contents

| Question | Where to look |
| --- | --- |
| Which notices appear? | [Scope](#scope-and-ownership), [airport and ARTCC/FIR](#airport-detail-tab), [navaids](#navaid-detail-tab), [plate bar](#plate-notam-bar) |
| Why is a shape on the map? | [Temporary reader previews](#temporary-obstacle-map-context), [persistent TFRs](#persistent-tfr-chart) |
| How is the text interpreted? | [Normalized records](#normalized-records), [parsing and flairs](#parsing-and-flairs), [procedure matching](#procedure-matching) |
| What survives offline? | [Client lifecycle](#client-lifecycle-and-offline-behavior), [reader working set](#reader-working-set) |
| How does the server handle conflicting records? | [NMS collection and queries](collection.md), [source comparison](source-comparison.md) |
| What has been verified? | [Regression cases and dated audits](validation.md), [open source questions](#open-source-questions), [references](#references) |

## Scope and ownership

D means **distant dissemination**. NMS calls this classification `DOMESTIC`
and supplies `DOM` in the payload. Display **D**. Keep classification separate
from the subject keyword, ICAO series letter and airport or ARTCC association.
FDC includes subjects beyond approach amendments. At an airport, **All** shows D, FDC
and unclassified records. **Other / Unclassified** also exposes retained
`INTERNATIONAL`, `MILITARY` and `LOCAL_MILITARY` records. In the regional list,
**All** includes every retained classification. Regional notices do not
contribute to plate counts.

- Airport and regional queries use published associations. A regional GPS
  notice appears if filed there. Missing associations leave the area unavailable.
  Neither an airport point nor a filing proves containment, adjacent-region
  coverage or national coverage.
- Matching supports explicit IAP headings, named SID/STAR/ODP headings,
  takeoff/DVA/radar minimums, all-IAP scope, runway identity, explicit runway
  ILS/LOC/glideslope outages and scoped ILS category prohibitions. Facility
  dependencies, broader regional applicability and some aliases remain unresolved.
- Multipart transport requires a complete, ordered set. Schedule evaluation
  covers one UTC window daily or on weekday lists or ranges, including overnight
  windows and agreeing machine/readable wrappers. Days without hours and
  unsupported or contradictory schedules show **Check Schedule**.
- Open readers preview supported explicit points and areas. The plugin provides
  no general graphical NOTAM map or complete route briefing and never changes
  the flight plan or printed PDF.

### Plugin boundaries

| Owner | Responsibility |
| --- | --- |
| [NOTAMs](plugin.ts) | [Client](client.ts), [storage](storage.ts), [notice views](ui.tsx), [parsing](parser.ts), [validity](validity.ts), [matching](matcher.ts), reader previews and the TFR chart |
| NavData | Airport and navaid detail panels, tab order and saved tab selection |
| Plates | Document/edition identity, displayed page context, PDF lifecycle, and placement of the NOTAM bar |
| Workspace | Registration and placement of airport, navaid and plate NOTAM views |
| Shared server | NMS authentication, [collection and normalization](collection.md), complete generations, bounded airport, navaid and regional queries |
| `packages/contracts` | Versioned delivery types and runtime guards shared by server and client |
| Core | Requests, refresh scheduling, scoped storage, optional plugin connections, controls, panels, and time formatting |

[Workspace registration](../../workspace/products.ts) creates one `notams`
provider on the [plugin bridge](../../../docs/architecture/layer-plugins.md#inter-plugin-communication).
The [API catalog](../../workspace/plugin-apis.ts) maps that ID to
[`NotamsApi`](public.ts), which exposes query leases, snapshots, retry,
map actions, preview leases, accepted chart revisions and TFR state.
[The workspace](../../workspace/notams.tsx) gives airport, navaid and plate
views a smaller `NotamReaderApi`. They observe query results and the notices
the map has drawn, including TFRs. They do not subscribe to the national
profile feed. The workspace supplies components as props so NavData and
Plates need no NOTAM implementation imports.

Disabling NOTAMs clears the tab, counts, plate bar and derived matches.
The selected airport and PDF stay open. Re-enabling reconnects the views.

The optional Routes consumer uses the `tfrs` display store for its
[airspace profile](../routes/airspace.md). This derives current/next windows,
normalized altitude limits and source-review qualifications from the same national
snapshot and clock as the map, independently of renderer acceptance. Ordinary
clock/loading notifications retain area identities until a schedule or detail-age
boundary; source geometry is shared by reference. Routes owns centerline
intersections and drawing, with no second TFR acquisition, cache or timer.

[The shared server](collection.md#info-server-integration) handles OAuth,
all-class full sync, global deltas, durable quota admission, checksummed
generations and local queries. New deployments need credentials and explicit
enablement. [Initial production collection](collection.md#production-verification-october-5-2026)
was verified in October 2026. Sustained capacity alongside weather, device
checks and broader source comparison remain [release work](../../../docs/product/roadmap.md#airport-and-procedure-notams).

## Navaid detail tab

Navaid details use **Info | NOTAM** with the same optional-provider, saved-tab,
stowing, refresh, offline and raw-text behavior as airports. There is no Plates
tab for a navaid. Missing published identity leaves the NOTAM tab available with
an explicit unavailable message and makes no request.

`navaid.ts` requires a published US navaid, its station `ident`, and its type.
NASR `notamId` names the accountability office; it is not an affected-location
alias. For example, the retained NASR EHF record has `notamId: BFL`, but its
query is `navaidId=EHF`. The FAA's
[NOTAM format](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap4_section_2.html)
distinguishes accountability from the affected location. Do not invent a `K`
prefix or use the nearest airport, feature ID or accountability office.

Within records filed under that exact location, bounded NAV facility headings
and COM facility VOICE headings associate with the selected type or a known
component: VORTAC includes VOR/TACAN/DME; VOR/DME and NDB/DME include their
components; TACAN includes DME. An explicit station identifier must agree.
Runway ILS notices, unfamiliar headings and other same-identifier records remain
under **Other notices filed under …**, retaining all classifications and raw text.
Direct notices appear as a simple list with all retained classifications. Navaid
readers omit classification, subject, search and manual refresh controls. The
source status uses the full list width. Timing sections, raw disclosures and the
other-location list remain available; airports retain their filters.
Location results use a compact 4 px gap before the other-location disclosure and
omit trailing notice-group padding so **Show raw** and **Other notices filed under …**
stay close. Both use the shared compact disclosure size.

Coverage is measured within this station's affected-location scope. Airport
NOTAMs are a separate view; their absence from this list does not make station
coverage incomplete. The FAA's
[navaid filing rules](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap5_section_3.html)
also allow airport-filed navaid notices. Neither this view nor its endpoint
discovers all airport-filed notices or dependent procedures. The `navaid-location`
scope expresses that boundary without a permanent **Incomplete coverage** status
or explanatory paragraph in the navaid reader. That reader's
status reflects source content/collection completeness, freshness, offline state
and refresh failures. Actual source issues remain visible. Airport and plate
coverage indicators continue to include their association limits. Empty results say
there are no directly associated facility notices in this snapshot, never that
the navaid is operational or unrestricted. This UI does not resolve the remaining
plate-title/category discrepancies documented in the matching validation.

## Airport detail tab

**Info | Plates | NOTAM** is the tab order. Omit unavailable tabs.
[NOTAM eligibility](ui.tsx) requires a published airport or landing facility
with a valid FAA or ICAO identifier, regardless of plate coverage. An older
record with an FAA identifier and no kind also qualifies. An AWC station
alone does not.

Use core `TabList`, `tabPanelProps` and `DetailPanel`. [NavData](../navdata/README.md#detail-tabs)
accepts `notams` in its bounded tab history. Missing tabs fall back to Info
without losing the saved choice. Inactive bodies unmount. Stowing keeps
the body and UI state but releases refreshes and temporary map markers.
Cached queries and plate counts alone cannot keep a preview alive.

**Filters** starts collapsed. Keep the filtered and total counts visible.
Use core controls for classification, subject and text search. Include
**Other / Unclassified** so incomplete parsing cannot hide a notice.
Collapsing keeps the filters, their count, summary and **Clear** available.
Changing airport or area resets and collapses them. Plate counts and results
are independent.

### Airport and regional lists

Compact **Airport / ARTCC–FIR** content tabs default to **Airport**. Use the shared
keyboard-accessible tab control, since these switch between distinct lists.
The area row belongs in the fixed detail header below Info/Plates/NOTAM, outside
the single scroll body. It appears only with the NOTAM tab selected. Filters,
source status and notices scroll together below it. Changing area starts that
list at the top; stowing preserves its reading position. The plugin supplies
the header and body together through `useAirportNotamView`; NavData only
hosts those slots and their content key.
Geographic scope is separate from the D/FDC classification filter. The regional
view uses the same entries, filters, freshness, offline storage, timing and chart
preview lifecycle, with the same compact source-status and filter layout. Its
**All** includes every retained classification, including
international notices filed only under a FIR; it does not feed airport plate
matching or counts. Only the visible area's query creates demand. Changing
airports resets Area to Airport; stowing preserves the selection and releases demand.

`region.ts` takes a US airport's `responsibleArtcc` from NASR
`APT_BASE.csv` `RESP_ARTCC_ID` ([FAA field mapping](https://nfdc.faa.gov/webContent/28DaySub/TXT_to_CSV_Mapping.pdf)),
and an explicit `firId` if the navigation source
publishes one. The responsible Center is an administrative association, not a
geometric boundary. Do not substitute Center frequency assignments, `lowArtcc`
from another feature, the NOTAM accountability office, the nearest facility, or an
invented ICAO prefix. The publisher must rebuild and publish the airport export
to supply the new optional field; older exports remain readable and report
ARTCC/FIR lookup unavailable. Missing or invalid identity makes no regional
request and never presents an empty list as established coverage.

### Timing and priority

Group notices into **Active**, **Check timing**, and **Upcoming** sections, omitting
empty sections. Active contains notices within their effective interval and any
supported schedule; uncertain validity/schedules and notices outside their schedule
stay under Check timing with their existing qualifiers. Upcoming always appears last,
with a muted heading and subtle dashed leading border using existing theme tokens;
it is a section, not a flair. Keep notice text and semantic flair colors at full contrast.
Within each airport section, use this priority order:

1. Airport, runway and taxiway closures, including partial or qualified closures.
2. Navaid outages.
3. Other closures, outages, monitoring limitations, restrictions and procedure notices.
4. Remaining notices, including activity, obstacles and informational updates.

Use supported parser facts and subjects, not raw keyword matches, classification
or flair colors. A runway lighting outage is not a runway closure; an unmonitored
navaid is not an outage. Preserve newest-issued order (updated time when issue
time is missing) and the stable ID tie-breaker within each priority. Apply the
same ordering under classification, subject and search filters, independently in
Active, Check timing and Upcoming. `priority.ts` owns this airport-only reading
order; the plate list prioritizes FDC notices as described below.
The clock reevaluates timing every 30 seconds while
demanded and immediately when demand resumes, moving notices between sections as
their effective times change. Expired/cancelled
notices leave the current list only on validated lifecycle/time evidence; retained
history is separate and bounded. Do not infer severity from FDC versus D.

| Entry element | Contract |
| --- | --- |
| Identity | Source number and location, with classification `D` or `FDC`; preserve unknown classifications explicitly |
| Subject flairs | Source-backed topics when a more specific facility/effect does not already identify the subject; long procedure lists stay in the body |
| Effect flairs | An at-a-glance body: scoped closures/outages, distinct minima/visibility/VDP/takeoff amendments, climb gradients and restrictions, only when established |
| Body | Conservative formatting retaining every operational clause, condition, exception, value, and unit |
| Validity | Start/end in device-local time with Zulu in parentheses, schedule, estimated/permanent qualifiers, and timing uncertainty using core time formatting |
| Source state | Environment-specific source status above the list, as described below |
| Raw disclosure | **Show raw** containing the complete local-format text labeled **Original NOTAM** and any separately labeled ICAO translation; **Source body** appears only when the original is unavailable or does not contain the complete body |

### Freshness and source status

Production snapshots show **FAA NOTAMs · Checked …** above each airport list or
expanded plate list, using the actual source-check time. Offline, stale,
incomplete-coverage, request-failure and degraded-feed states remain explicit when
present; production access alone does not establish freshness or completeness.
The snapshot's environment controls the note, including for saved data.
Airport, ARTCC/FIR, navaid and plate lists have no manual refresh button. Visible
online readers refresh automatically every three minutes. Reopening resumes
demand and retries failed or due reads; a recent successful read retains its
original refresh deadline. Source status and errors remain visible across these
transitions.
Keep feed status in this source header. Counts describe retained notices and
matches without repeating generic completeness or coverage qualifiers. Empty
airport lists say **No retained notices.** An empty airport snapshot in the plate
reader says **No retained airport NOTAMs.** These describe the saved results without a separate claim
about current completeness.

Staging snapshots retain one testing notice in the same position:
**Testing with FAA staging data. Notices may be incomplete. Do not use for flight
planning.** This replaces source-age, stale, incomplete and degraded-feed messages.
Offline state, request failures, plate-catalog retry actions and procedure-specific
interpretation/review qualifiers remain visible.
Empty staging results describe retained notices without implying current completeness.

### Raw text and controls

Raw text is selectable/copyable, retains line breaks, and wraps on narrow screens.
The raw disclosure footer shows the update timestamp without the internal NMS source ID.
Validity labels use the shared local-first timestamp pair, for example
`From Oct 4 · 09:00 PDT (16:00Z)`. **From** and **Until** occupy separate aligned
rows; long dates wrap within their value column. Permanent, estimated and unknown
end qualifiers stay on the Until row. When local and UTC calendar days differ, include
the UTC date inside the parentheses. Display the local zone at each instant so
daylight-saving transitions remain explicit. Source schedule and raw NOTAM times
retain their supplied notation.
Compare the entire source body against the supplied local-format originals using
whitespace folding and complete word boundaries only. Omit the redundant body when
an original contains it; retain different wording, values, punctuation and qualifiers.
Keep displayed text and stored source fields unchanged. Empty originals count as
unavailable. If the original is missing, expose available source text and label that
limitation; never present a reconstructed full NOTAM as original. Render strings
as text. Disclosure expansion is session state keyed by source ID/revision, not
an unbounded collection of persistent records. Material revisions must not inherit
an old read/dismissed state.

Reuse `ui-button`, `ui-input`, `LoadingPlaceholder`, typography, focus treatment,
and scrollbars. Both airport and plate lists use the same hierarchy: 14 px bold
timing headings, 13 px notice identity/body text, 12 px source state, applicability,
validity and list messages, and 11 px flairs. Use the bundled B612 regular/bold
weights; raw source text uses the shared monospace stack at full text contrast.
List counts, source status, errors and empty-list messages wrap without
extra paragraph margins. Source state and filters have their own spacing above
the list; timing-section spacing belongs to the shared list so both hosts agree.

Filters stack when the available panel width cannot fit both fields. Long source
numbers, translation labels, procedure titles, schedules and raw text must wrap
without widening either scroller, including with expanded text spacing. Keep
readable prose's line breaks while collapsing inter-word whitespace so preserved
spaces cannot hang beyond a wrapped line; raw source disclosures retain verbatim
spacing. Keep core's text-entry sizes. **Show raw** is a native, keyboard-operable
disclosure with a visible focus ring and a 32 px minimum height on every device.
Flairs use semantic theme tokens and convey meaning independently of color. Do not dim notice text in Upcoming sections.

### Temporary obstacle map context

An open airport or ARTCC/FIR NOTAM tab previews supported obstacle/crane points from its filtered
list, together with supported area boundaries. An expanded plate NOTAM panel
previews the geometry in its displayed matches.
Stowing/closing the host, switching tabs/airports/pages, collapsing the plate bar,
hiding the document or disabling NOTAMs releases that reader's preview. If two
readers are visible, each owns a lease; releasing one cannot erase the other's
context. Previews use the reader's existing snapshot and never start a second
notice fetch or save an overlay. While any preview contains notices, the
[workspace](../../workspace/use-navdata-demand.ts) requests regional airport
and navaid references even if NavData is disabled. Releasing the last preview
ends that request. Reopening uses the retained snapshot and current time.
The map receives one union of notices by source ID across visible readers. Two
airports showing the same ARTCC/FIR share its records and depict each notice once;
adding or releasing a duplicate reader does not republish unchanged map input.

The NOTAM plugin owns a separate lazy map contribution and GeoJSON source. It shares
the obstruction glyph drawing primitive with DOF, using saturated orange, full-opacity
symbols and dark halos for contrast over chart content. Compact labels
give the structure name (such as **Crane** or **Tower**) above `MSL (AGL)` values
in feet, matching the obstruction height convention without repeated NOTAM/unit
suffixes. DOF remains magenta and has an independent lifecycle. Low/tall/wind and
grouped shapes use explicit AGL evidence; 1,000 ft AGL is the tall-symbol boundary.
Ordinary lighting words never imply a high-intensity strobe. Labels distinguish MSL
from AGL and retain upcoming, outside-schedule and uncertain-timing qualifications.
There is no DOF zoom/height cutoff on these deliberately opened notices; short
cranes stay visible. Labels may declutter while position symbols remain visible.
No camera movement or new interaction mode is imposed.

Hovering a depicted notice or focusing its entry/contents emphasizes that notice's
map geometry: area boundaries gain a bright outline with a dark halo, obstacle
points gain a ring, and their labels remain readable above neighboring symbols.
The entry receives a single subtle background with core's 6px rounded corners,
matching the PIREP reader. All entries use the shared panel inset so text stays
clear of the highlight edges. Keyboard focus adds the shared focus ring to the
entry itself or its focused control, without outlining both at once.
All points or areas belonging to that notice respond together. Unsupported or
not-yet-accepted geometry offers no highlight interaction. Touch scrolling does
not establish hover. The camera stays where the user left it.

Compact national TFR references participate in the same reader interaction:
hover/focus highlights all accepted areas of that exact notice, including
multiple boundaries. The national source stays installed when the reader closes;
only its emphasis is released. National and temporary source acknowledgments stay
independent, so failure of one cannot erase the other's valid interaction.

#### Radial cues and highlights

`radials.ts` recognizes explicitly unusable/restricted VOR radials such as
`HTO VOR R-236 UNUSABLE`, multiple bearings (`R-274 AND R-057`), and separate
stations in one notice. These are station radials, not `R-xxxx` restricted areas.
Hover/focus shows fixed screen-size direction arrows at uniquely resolved VOR
positions using published station alignment. Arrows and a **Direction only** label
provide reference context; they have no geographic range, width or outage boundary.
The full notice stays readable, including beyond-distance, altitude and RNAV
exceptions. Multiple bearings at one station share a label. Ordinary healthy
route references, radial sectors, malformed bearings, ambiguous/missing stations
and missing alignment do not become guessed directions. These cues are prepared
with the temporary source and remain hidden until highlighted; interaction changes
filters without resubmitting geometry or moving the camera.
Radials use the shared document control scopes: an instruction or unassembled
part cannot supply a cue. Conditional route text can supply a direction reference
because the complete qualification remains visible and the arrow asserts no
outage extent or applicability. Every bearing in a recognized list must be valid.

Each interaction belongs to its reader's preview lease and exact source revision.
Pointer exit or focus leaving the entry releases that interaction; filtering,
revision replacement, stow, area/tab changes and map failure also clear it.
An old reader's cleanup cannot clear another reader's newer highlight. Emphasis
changes only filters on layers sharing the accepted source; it does not parse,
resubmit geometry, fetch data or animate the map.

#### Obstacle coordinates and heights

`obstacles.ts` accepts the explicit coordinate/altitude/height point format in
[FAA 7930.2 §5-2-2](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap5_section_2.html).
The unlabeled altitude in feet in that format is MSL; parenthesized AGL is separate.
Compact DMS coordinates support fractional seconds and all hemispheres, with
validated degree/minute/second limits and the bounded recovery rules below. A leading airport identifier is stripped only
when confirmed by the record's locations. Selected explicit FDC crane/tower clauses
with MSL and coordinates also qualify; without AGL they use a neutral position ring
and `(?)` for the unknown AGL height, never an inferred low/tall classification. Multiple
explicit FDC point clauses remain separate. Note edits/conditions stop extraction
of subsequent FDC coordinates rather than promoting quoted positions.
Each accepted obstacle carries its exact coordinate occurrence in the selected
source body. The charted reader removes only that occurrence, never all tokens
with the same numeric position. Quoted/repeated coordinates remain readable.
The independent mapped-reader audit checks those spans and detects removal of
coordinates outside the mapped occurrence, alongside status/qualification loss.
The ordered field reader also accepts the observed `O.3NM` relative annotation
when the separate coordinate is valid. It retains the complete source text,
including the letter `O`; that annotation cannot repair a coordinate, provide a
position or justify eliding the location prose. Unknown operating qualifications
inside an annotation still reject the point. Obstacle outage/marking facts use
the shared document control states and retain negations and `ONLY` qualifications.

Farm descriptions without supported boundaries, multiple ambiguous coordinates, unrecoverable coordinates, unknown
positions and runway-relative descriptions stay in the readable list without a
guessed point. Airport/Q-line centers and ASN/ASR references are not obstacle
coordinates. This preview does not promise complete obstacle coverage or change
plate applicability. Cancelled and definitely expired notices never generate points.

#### Area boundaries and corridors

`areas.ts` uses a bounded cursor parser for circles and closed simple polygons
in AIRSPACE, NAV GPS, OBST, service-outage and supported FDC area notices, following the location forms in
[FAA 7930.2 §6-1](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/chap6_section_1.html).
It consumes a location, an optional reference annotation, then a connector or
closure; it never collects unrelated coordinates scattered through prose.
Document scopes are checked before splitting multiple area introductions. A later
`DELETE NOTE`, `CHANGE`, or conditional introduction cannot restart operative
geometry parsing. Circle, polygon, corridor and multiple-area definitions have
distinct types; unsupported combinations such as an arc inside a corridor fail.
Case-insensitive tokens retain exact offsets into the original source. Circles
require an explicit NM (or nautical mile) distance and a coordinate or named center.
The observed `NMR RADIUS`, `NM OF RADIUS OF` and `NM OF` variants are accepted.
Polygons require at least three distinct vertices, at most 64 supplied locations
and an explicit return to the first point. A repeated first vertex and “point of
origin” close once; the observed “ORGIN” spelling is accepted. Coordinates support
degrees/minutes, degrees/minutes/seconds, fractional seconds and mixed precision,
with the same range checks and recovery rules as obstacle points. Self crossings,
missing closure, exclusions and unresolved additional boundary qualifications stay
as prose. Never infer operational boundaries from the Q-line or airport association.

`area-tail.ts` consumes complete supported limits, GPS tiers, service airport
lists, schedules, contacts and operational statements after the boundary. It must
consume the whole suffix; punctuation and a recognized altitude do not authorize
ignoring unknown words. Qualifications such as `ONLY THAT PORTION EAST OF HIGHWAY
101` keep the complete notice textual. Known malformed height wording remains
visible without an inferred datum, while an unrecognized radius token such as
`M179NM` cannot supply a partial numeric tier.

`area-geometry.ts` handles multi-leg corridors using the published lateral NM
distance on each side of every great-circle leg, round interior joins and flat
caps at the first/last stations. Polygon union removes shared seams and preserves
interior holes; a sub-millimeter coordinate grid avoids numerical slivers. Width
is limited to 100 NM per side, each leg to 600 NM, and input to 64 locations.
Clockwise/counterclockwise station arcs retain the published direction and radius;
endpoints must agree with the stated radius within 0.6 NM. The entire expanded
polygon must still be simple. NALU's captured clockwise arc crosses a previous
segment and remains unplotted; the parser never silently reverses it.

Multiple explicit area definitions produce one Polygon/MultiPolygon feature and
one notice label, with all source qualifications retained. Every component must
resolve before acknowledgment. Complete multipart transport markers can be masked
without changing source offsets. `multipart.ts` is shared by geometry and national
TFR source matching: it requires ordered, nonempty parts, matching totals and a
closing marker for every part (at most 99). Opening markers may be absent in NMS
renderings; duplicates, gaps, reversed order, contradictory openings and trailing
content fail. Part markers are masked only after that proof. National matching
additionally validates each envelope's identity and validity. Malformed redundant distance
annotations after valid vertices may be ignored for geometry while keeping the
full source prose. They never override the explicit coordinate. A structured
flight-check `INCLUDING … RWY … FINAL AND … DEG EITHER SIDE` qualification
after a complete polygon is retained in full and called out in the map label;
only the supplied polygon is drawn, without constructing another sector.

#### Coordinate recovery and named references

`coordinate-recovery.ts` recognizes exact 60-second carries and a displaced
longitude hemisphere such as `07240W00`, retaining all numeric fields. A missing
hemisphere or observed `M` in the latitude hemisphere needs a unique published
airport reference from the adjacent distance/direction annotation. The resulting
point must agree within 25 degrees and max(2 NM, 5%) of that plain-language
distance. Missing-decimal candidates use the stricter max(0.25 NM, 2%) distance
check; they are not accepted without corroboration. No digit is deleted or
inserted to force an otherwise ambiguous coordinate to fit. Two-digit longitude
is accepted without a reference only when interpreting its first three digits
as degrees would exceed 180; an ambiguous shortened `113242W` is rejected.
The map labels recovered positions **Recovered coordinate** with a **check source**
warning, and the reader retains the source coordinate. Navigation replacement
invalidates recovered geometry just like VOR/reference geometry.

`activity-points.ts` depicts explicitly located laser sources, free-balloon
launches and volcano advisories as source points with their complete prose.
These markers do not imply a hazard radius or a predicted balloon track.
Explicit route-amendment controlling windmills and tower-light position notices
also retain their operational text; unknown height datums remain unknown.

`area-references.ts` resolves named centers and compact, spaced or slash-separated
VOR radial/distance references against the selected navigation edition. Radials
use the station's published alignment and support fractional NM distances. Missing
alignment, ambiguous identities and unsupported station types remain unresolved.
Airport variation and current magnetic models cannot supply station alignment.

A bare ID needs a unique match across airports and navaids. If either layer
is incomplete or the ID matches both, only an explicit airport ICAO association
can resolve it. Open previews request both layers even when their symbols are
hidden. Late or replacement data triggers a fresh geometry calculation and
renderer acknowledgment. Notices keep their full location text alongside the
**Area shown on chart** receipt.

ADS-B/ADS-R/TIS-B/FIS-B service footprints retain their affected-airport lists and
altitudes, including limits after that list. Airport identifiers such as `ARC`
inside that structured list are not boundary instructions. Wind-farm and balloon
heights retain their MSL/AGL meaning and lighting status.
Point obstructions also recognize water/power/transmission towers, tower
abbreviations, antennas, silos, ship masts, rigs, parked aircraft, dirt piles and
individually positioned power lines. `obstacle-fields.ts` owns the bounded object,
identifier, relative-annotation and height fields; a cursor consumes them in order
after the shared document state admits the report. Relative annotations and
ASN/ASR identifiers never supply a position. ICAO object headings, truncated ASN
suffixes and incomplete heights retain the full source. Explicit unknown
heights use `?` in the MSL (AGL) label; missing units or datums remain in the
readable text, with no inferred elevation. A position can still be depicted when
its height is unknown. Malformed coordinates never receive guessed digits or
hemispheres.
Explicit final-approach obstacle and ramp-light reports can publish their exact
positions while retaining all prose and leaving unspecified heights unknown.
An unlabeled FAS number is never interpreted as an elevation or height.
Geodesic circles use 64–720 segments, with a radial
chord error below 0.01 NM; polygon edges use the shared great-circle sampler.
Longitudes unwrap locally across the dateline. Radii/edges over 600 NM and
geometry above 85° latitude remain text, bounding work and avoiding polar ambiguity.

#### Map labels and reader text

Areas share the obstruction orange, with diagonal hatching over a 24%-opacity
fill, a fully opaque 2.5 px dashed boundary and a concise activity label with a dark halo
(for example **UAS** or **GPS unreliable**) with source altitude limits when
available. These are activity footprints, not an inferred entry prohibition.
One repeating pattern image supplies the hatch and tint without additional geometry
or camera listeners; it shares the preview's visibility and resource lifetime.
GPS footprints with explicit altitude/radius tiers depict the largest published
circle as **Outer extent**. All altitude tiers stay in the entry. If a later tier
is larger than the first circle, the full location sentence also stays visible
and the map omits the first circle's altitude label;
the map does not imply that the outer footprint applies at every altitude.

`chart.ts` replaces only the validated location portion of a standalone OBST
description with **Location shown on chart**. The chart labels carry its type and
heights; outages, marking/lighting status, conditions and all remaining wording
stay visible in the body even when a summary badge repeats them. Never clear an obstacle's whole readable body
merely because its coordinates are plotted. The full description remains under
**Show raw**; identity, validity and schedule stay in the entry.
Procedure amendments and area notices omit only mapped location prose,
adding **Location shown on chart** or **Area shown on chart**; their operating
limits, restrictions, exceptions and applicability remain readable.
Raw source and search always retain the complete text. Unsupported
geometry keeps its original readable text. The `charted` API store acknowledges
source ID/revision pairs only after the current map submission succeeds; loading,
failure, detachment, stow or disabling the plugin restores the full readable body.
An altitude-dependent GPS footprint instead says **Outer area shown on chart ·
Extent varies with altitude**. “Shown” describes geometry installed on the chart;
it does not promise that the location is inside the current viewport.

Identical map features share one depiction and label even when FAA delivers
separate FDC/international filings or neighboring-center notices. Each source
ID/revision retains its own list entry, raw text, timing, chart receipt and hover/
focus interaction. Geometry, label, altitude or current timing differences remain
distinct. This is presentation deduplication, not source-record reconciliation.

#### Matching temporary previews to national TFRs

When the national TFR renderer has accepted an FAA graphic for every area of
a matching notice, the regional/airport entry replaces its long body with **TFR … shown on chart**,
published altitude limits and a reference to map inspection. Raw text, search,
identity, validity and schedule remain intact. Matching requires the FDC number,
start time and complete normalized body, not a `SEE FDC` pointer or `R-…` name.
Complete multipart notices compare each ordered part after validating its optional
FDC envelope, part number and repeated validity. Every body word and repeated title
remains in the comparison; basic source HTML entities compare as their characters.
Missing/reordered parts, mismatched identities or altered validity cannot compact
the notice. This includes the captured three-part New York TFR `5/2811` in KEWR's
ZNY region, as well as Baltimore `6/7096` with two boundaries.
Metadata end differences require identical complete FAA local text including its
validity range (the captured Bull Fire has an NMS end one minute after that raw
range). Missing geometry, conflicting/newer text, detail issues, pending source
replacement or map detachment restore the full body. A restricted-area name
alone never proves that its particular restriction is already drawn.

`map-state.ts` owns per-reader leases and chart acknowledgments; `map.ts` owns
images, fills, outlines, labels, source submissions and cleanup. Clears and
replacements hide old geometry immediately, before worker
acceptance; late submissions cannot reveal stowed geometry. Changed inputs coalesce
behind one pending submission. Unchanged geometry/timing does not resubmit. One
bounded retry follows a source failure, and subsequent input can retry; teardown
cancels retries/listeners and releases resources even after partial setup.

## Persistent TFR chart

Implemented with a deployed backend; frontend rollout and sustained live
qualification remain separate, as tracked in the
[roadmap](../../../docs/product/roadmap.md#airport-and-procedure-notams).
Enabling the NOTAM plugin starts a national TFR client independently of airport
selection, search, open readers or stowed panels. Disabling it aborts requests,
stops clocks and removes the map resources, context-menu action and details panel. Map reattachment
uses the current snapshot. A hidden page retains that snapshot but suspends
requests and the schedule clock. Foreground return immediately reconciles time
(including offline use and clock rollback), then resumes online refresh. Colors follow the saved schedule: active areas and
areas with an unknown schedule use solid red outlines with translucent red fill;
upcoming areas use yellow. Detail age, refresh failures and server restarts do not
change those colors. The key reads **Red: active or unknown schedule · Yellow:
upcoming**, with a reminder that colors follow the saved schedule. Neither uses
hatching. Temporary reader
geometry excludes explicit TFR text so it cannot add a second, hatched TFR shape.
TFR and temporary NOTAM fills/outlines share the map's area band: above imagery and
weather shading, below route/reference lines and entity symbols. They cannot tint
an airport's category dot or cover a point label. Temporary obstacle symbols and
area labels retain their foreground band.
Areas have no map labels. A left click or tap inside a published area opens the
shared right-side detail panel with its identity, altitude limits, current/next
window, complete raw NOTAM and a link to the FAA detail page. Overlapping areas
are listed together. From/Until times show device-local time first with Zulu in
parentheses, following the shared [date/time convention](../../../docs/features/date-time-display.md).
Right-click or long-press opens the shared map menu with
**Inspect TFRs** alongside applicable actions from other enabled plugins; releasing
the long press does not select an action. Clicking or tapping an airport or another
navigation/route point's marker or label opens that point's details, including
inside active or upcoming TFRs. Direct TFR inspection applies where no point is hit;
**Inspect TFRs** remains available in the context menu at overlapping points.
Active tools and route drags retain the shared gesture policy.
The panel has no dedicated edge tab. Reopen it by clicking/tapping an area or choosing
**Inspect TFRs**; Close, Escape and Back use the shared panel lifecycle. Its compact
typography matches other map details: 12px content, 14px notice headings and 11px
freshness metadata, with the shared panel heading. Each explicit inspection reopens
it; source/clock updates refresh its contents without reopening a stowed panel.
Selection is session-only and resolves current source
identities, so expired/removed areas are not presented as current restrictions.
The Layers footer uses a compact TFR heading and FAA index link, followed by the
index-check age and two independent disclosures. **Unmapped · No FAA graphic**
lists fresh notices with an explicit no-graphic index entry and no drawable
area. **Source review** includes unsupported XML geometry, legacy missing
boundaries with unknown cause, conflicting dates, detail failures and
unconfirmed schedules, altitudes or detail freshness. These problems take
priority over the no-graphic grouping so each notice appears once. Both lists
include reasons, FAA detail links and any retained raw text, independently of
map selection or activation. They use the shared 12px heading and 11px metadata
scale with sentence case and natural spacing. The red/yellow
color key lives in the TFR details panel,
not the Layers footer. Both surfaces retain stale-source qualifications.

### Graphical TFR source

The info server prepares `GET`/`HEAD /info-server/api/notams/tfrs`, a schema-1 `TfrSnapshot`
from `packages/contracts/src/tfrs.ts`. It uses the FAA public
[`getTfrList`](https://tfr.faa.gov/tfrapi/getTfrList) index and
`https://tfr.faa.gov/download/detail_<number>.xml` documents. This is a separate
background source adapter, independent of NMS credentials and its quota journal;
airport query membership cannot establish national TFR coverage. The FAA
[site guide](https://tfr.faa.gov/tfr3/AboutTFRWebsite.pdf) describes graphical
data and notices without shapes. A published list is not a complete route
briefing or a guarantee of all restrictions, including stadium/event applicability.

`tfr-normalize.ts` verifies FDC identity and UTC validity against the raw NOTAM,
retains source text and altitude datums, and prepares each published merged area
separately. Single WGS84/GRC boundaries are supported; long great-circle edges
are densified at at most 20 NM spacing. Longitudes unwrap within one interval
less than 180 degrees wide, including date-line crossings. Polar geometry above
85 degrees and unsupported shape operations remain undrawn. Source
`codeTimeZone` controls local display, not the UTC XML
dates. Missing dates may come only from an exact raw validity footer or the
explicit legacy effective-immediately/until-further-notice form. The legacy
phrase must end the text and cannot override a finite XML expiry or an explicit
footer. Both the parser and the snapshot guard validate the footer's calendar
dates and require increasing times before qualifying a conflict. They retain
the original digits, counting `2400` as the end of its day for ordering only.

The FAA index marks notices without a graphic with a null `gid`. The site also
lists them in [noShapeTfrList](https://tfr.faa.gov/tfrapi/noShapeTfrList).
The collector uses the index it already acquired. An absent `gid` or an
unsupported XML boundary cannot authorize text recovery.

`tfr-text-boundary.ts` handles a limited form of the USNS `BigThreatLanguage`
security template. It requires
one unscheduled area with zero-height XML placeholders, no shape operations,
matching FDC and facility, and a matching validity footer on every ordered
part. The prohibition must specify a complete sequence of 3 to 64 distinct
DMS vertices, an explicit return to the point of origin, a surface floor,
a ceiling in feet AGL or MSL and immediate effect until the matching UTC expiry.
Radial annotations never supply coordinates. The shared NOTAM polygon checks
reject crossings and degenerate rings. Stadium schedules, border segments,
station arcs and geographic exclusions remain textual.

The [snapshot contract](../../../docs/data/contracts.md#tfr-chart-snapshots)
keeps text-derived geometry separate. Map and profile details identify the
source of the boundary and altitude. Airport and regional readers keep the
full prose for these areas. The October 2026 capture of McGregor 6/0543 had
a graphic. The December 20 capture had the same FAA modification time and
the same wording but no graphic. The
regression in `test/notams-tfr-text-boundary.test.ts` compares all ten recovered
vertices and the altitude with the earlier published shape. The collector
never copies old geometry to fill a missing shape.

Each area carries UTC windows, including daily/named-weekday recurrence and
overnight windows, clipped to overall notice validity. `tfr-time.ts` evaluates
the next occurrence: yellow before it, red during it, absent after its final end.
An unsupported schedule remains explicit as **Check source schedule**; its area
uses conservative red inside overall validity. It is never described as known
active. The client clock updates at boundaries and at least every 30 seconds.

Clock and loading/error notifications reuse the prepared map input until its
next schedule or detail-freshness boundary (or a clock rollback). Color changes
use MapLibre feature state; detail becoming stale or fresh does not recolor areas.
Geometry crosses the GeoJSON worker boundary only when drawable area membership
or coordinates change, including expiry. Newly downloaded but
identical coordinates reuse the accepted source even when check times change.
Actual geometry replacements retain the source-acceptance/failure guard before
inspection becomes available; remounts restore current colors on the new source.
This prevents the independently acquired detail timestamps (often about a second
apart) from hiding and re-tiling the entire national layer as each detail ages.

### TFR index and XML updates

The running collector checks the index on a three-minute clock anchored to the
preceding index request's start. A long detail queue yields between requests when
that clock is due. A complete validated index immediately publishes its check
time and membership, including withdrawals. After a nonempty list, the first
empty national index retains the preceding snapshot and check time with
`index-empty-unconfirmed`. A second consecutive scheduled empty result confirms
withdrawal. A failed poll or restart resets confirmation. An initially empty
index has no prior membership to withdraw.
Partial withdrawals in a valid nonempty list still apply immediately.
New or changed members have explicit
detail issues until their XML is verified. Detail work cannot delay index
publication or add its duration to the next index interval.
It reuses details only when the FAA ID, modification time and no-graphic
flag match and `detailCheckedAt` is known and will remain fresh through the
next planned opportunity.
The 15-minute freshness deadline is unchanged. Acquisition plans the entire deferred
queue: required work in the current round, the three-minute admission interval,
30-second scheduler tick, next index request, and a separate 30-second request plus
one-second spacing for each queued detail. Reusable details are ordered by expiry;
if any position in that queue would miss its deadline, its oldest member is brought
forward and the plan is recomputed after acquisition. This spreads clustered
deadlines and protects existing detail before changed/new members consume its
headroom. Queue estimates also include interleaved index requests. Healthy detail
queues have their own next deadline and may start another round before the index
is due; such rounds do not request an early index check. Conservative timeout
budgets can make large queues recheck frequently, but one-second request spacing
and shared durable overload backoff still apply. Failed rechecks remain required even if later index withdrawals shorten
the queue. Only successful detail acquisition can clear such a source issue.
Each ID/revision is attempted at most once per round. Changed, due or legacy details
are acquired again with `Cache-Control: no-cache`; the independent 15-minute
interval bounds reuse when index/XML updates propagate separately. Young unchanged
documents are reused when the deferred queue has enough headroom; larger queues
can require earlier revalidation. Timeouts, overload, scheduler/storage delays or
work exceeding serial acquisition capacity can still cause explicit stale coverage;
planning never extends the source freshness deadline. `detailCheckedAt`
records successful detail acquisition start, not index-check time; failed
acquisitions never renew it. Details are fetched sequentially, with at least one
second after the preceding response body,
30-second deadlines and durable overload backoff. Index/XML
inputs are bounded to 1/2 MiB; XML rejects DTDs and has node/depth limits. A fully
validated replacement is bounded to 8 MiB/1,000 distinct notice/issue IDs and atomically saved with
a checksum at `<NOTAMS_STATE_DIR>/tfrs/snapshot.json`, outside weather eviction.
One kernel lock owns that directory. A separate checksummed `admission.json`
reserves the restart cooldown before every request, including a bounded dispatch
margin; incomplete attempts retain a conservative restart cooldown. A fully
committed round replaces its provisional crash margin with the next index
admission and request-spacing boundary, avoiding another three-minute wait after
successful detail work. This durable barrier is separate from the running owner's
index and detail clocks. Numeric and HTTP-date
`Retry-After`, failures and quota-write failures survive process handoff or stop
further admission. Never remove the journal/provisioning marker to repair data.
This adapter does not consume NMS credentials or reset the NMS journal.

Before each publication the bounded private `details.json` progress cache saves
the new detail and any other XML evidence newer than the committed snapshot.
That snapshot holds previously committed details. Recovery still reads older
full progress files and ignores withdrawn members. The progress cache never
becomes a national HTTP result.
After durable validation, each successful detail atomically replaces the matching
member of the published index, including new members and changed revisions. It
preserves the index check time and validated membership. A later source failure cannot hide
this independently verified progress. HTTP JSON/gzip caches follow immutable
publication identity, not index time alone. Clients accept same-index detail updates
but reject older detail evidence at that same index time, including cross-window saves.
Snapshot and progress writes are atomic and synchronized. Invalid UTF-8, truncated
responses and cache corruption cannot silently change source text. Closing the
collector directly aborts its own transport and drains writes before releasing
ownership. Normal server shutdown first quiesces it: admission closes synchronously,
the admitted request commits, and the remaining queue stays pending with explicit
coverage issues where necessary. It checkpoints the next allowed request without
advancing source times. Ownership remains held until final close; a deadline abort
preserves the conservative request reservation. See the
[server shutdown contract](../../../tools/info-server/deployment.md#shutdown-and-ownership).
An invalid, regressed or unavailable index retains the preceding snapshot and its
original `checkedAt`, with an explicit error. A revision older than published,
unresolved or privately saved detail rejects the whole index before it can
establish withdrawals; this protection survives restart. Once the complete index
validates, a failing detail becomes an explicit `issues` entry, including the
current index identity and a `detail-unavailable` or `detail-invalid` reason. Other updates and index
withdrawals can publish in the same round. Failed details may retain only their
previously published notice, with `retainedCheckedAt` equal to its original
`detailCheckedAt`. This time can be later than the index when a detail-only round
fails after an earlier successful download. Repeated failures and restarts never
renew that time. Legacy snapshots without a detail
timestamp retain unknown age (null in an issue), never inferred from `checkedAt`.
A new notice without usable detail has an issue and FAA link, but no invented
boundary. All affected notices remain
available for source review in the Layers footer; retained areas show their older
detail age and unconfirmed status in the details panel. Their old validity still
limits rendering and does not establish the changed notice's timing or geometry.

### TFR validity conflicts and health

An otherwise valid XML detail with contradictory structured/text validity remains
an issue, with both date representations and the original text preserved in
`validityConflict`. The source-review disclosure shows **FAA validity dates
disagree**, the XML interval, exact NOTAM footer and raw text. No conflicting
interval becomes confirmed activation; only previously validated geometry/timing
may remain as explicitly retained detail. This includes the captured 6/3083
source, whose `2612172400-2812172400` footer disagrees with XML
`2026-12-17T00:01:00`–`2028-12-18T00:01:00`; interpreting 24:00 as midnight
does not reconcile the two. The regression fixture retains the original FAA XML
and its digest at `test/fixtures/tfr-validity-conflict.json`.

Readiness distinguishes this documented upstream contradiction from collector
failure. When the index and all conflicting evidence are fresh, every issue has
that evidence, and unaffected notices have fresh detail, `tfrs.sourceConflictOnly`
is true and `incomplete-details` is a warning with partial coverage. The artifact
probe independently checks the same conditions. Missing/invalid detail without
proof, stale evidence, index failure and storage/admission errors remain blocking.
Conflict retries use the existing detail/index schedule and durable budget.
An index change discards the old revision's conflict qualification; an index
check cannot renew its acquisition time. Same-index responses and stored tabs
cannot replace newer conflict evidence with older conflicting/confirmed evidence.
Successful reacquisition resolves the issue normally. Schema 1 and its error
qualification stay compatible with older PWAs.

`checkedAt` identifies the successful national index check. Any nonempty issue
list also carries `error: incomplete-details`, so schema-1 clients without issue
support still qualify the snapshot. The [schema-1 codec](../../../docs/data/contracts.md#tfr-chart-snapshots)
handles post-index retained detail times in HTTP and offline storage. Older
readers see the snapshot error but lack individual issue details for this case.
Reads and health status expose
`detail-recheck-due` when any detail age is unknown or overdue and there is no
other source error, even between collector rounds. The PWA independently
qualifies old/unknown detail on its live clock while retaining its schedule colors,
and avoids an unqualified active/upcoming claim in the details panel. Detail age
appears separately from index age in the details panel and source-review disclosure. Source overload stops
further requests under
the durable backoff; remaining uncached members are accounted for as issues.
Cancellation, lost ownership, admission-write uncertainty and snapshot/progress
storage failures abort further publication; already committed index/detail evidence
remains available. Only a validated index removes absent IDs.
HTTP reads never contact FAA; a cold cache returns 503. `/info-server/healthz`
includes independent `tfrs` readiness, check time, failure state and next attempt.
HTTP serialization and gzip follow each publication and error change. The
common NOTAM delivery limit bounds slow clients.

### TFR client refresh

The PWA reads every three minutes while enabled, rejects future/regressing
snapshots, and marks source data stale after six minutes or a reported refresh
failure. After clock rollback, a valid snapshot may replace retained data with
implausibly future index/detail check times, during refresh or reactivation.
Optional validated localStorage restoration is limited by the plugin's
2 MiB record ceiling. Saves use core's coordinated record update so an older
window cannot overwrite a newer usable check; equal-check error/recovery changes
remain publishable. Restoration does not rewrite the shared snapshot. Missing
locks or failed/cancelled storage never prevent online display. This route
shares the existing `/info-server/api/notams/` service-worker exclusion and reverse proxy.
The matching info-server release must be deployed to make the new route available.

Local evidence, 2026-10-05: all 90 captured FAA detail documents normalized into
105 areas, 93 with published geometry and 105 with recognized schedules. This is
a dated source sample, not a promise about future FAA documents. Captured examples
in `test/fixtures/tfrs.json` and `test/notams-tfr.test.ts` cover identity, UTC,
recurrence, geometry bounds, cache retention and HTTP/client lifecycle.
`test/e2e/notams.spec.ts` exercises persistent solid red/yellow rendering,
details, panel independence, disable/re-enable and map reattachment. Its staggered
detail-expiry check verifies no source submissions or hide/show changes, and reads
the resulting color from the real drawing buffer. `test/notams-tfr-map.test.ts`
covers idle and refreshed-source reuse, schedule/freshness transitions, geometry
replacement, clock rollback, pending acceptance, bounded retry and cleanup.

## Plate NOTAM bar

Place a horizontal strip between the plate heading and PDF reading area, with
centered **NOTAM** text, a count, and an expand/collapse chevron. This is the middle
bar in the reader layout, not a mark drawn onto the source PDF.

When relevant notices exist, the strip is red. Clicking expands the shared entry
list inline. Use the same timing sections as the airport list, separating
**Related to this plate** from **Review applicability** within each section. This
keeps every upcoming notice after active and timing-review notices, regardless of
its matching outcome. Within each applicability group, put **FDC** notices first
so procedure amendments precede other notices; preserve newest-issued order and
the stable ID tie-breaker within FDC and other notices. Use source classification,
not mentions of FDC in a D notice's text. This plate-specific ordering leaves the
airport list and semantic flair colors unchanged.

The collapsed count includes displayed non-expired
matches and review candidates; label the review count separately when present.
Omit generic **Unconfirmed** and **Coverage limited** suffixes from the bar and
procedure-row counts. An actual unresolved source record adds **Source data needs
review**; otherwise detected incomplete content or association coverage adds
**Coverage incomplete**, so a zero match count cannot imply complete coverage.
Interpretation gaps and unmatched procedure references belong in the expanded
view. Omit **Matching incomplete** from compact summaries and do not highlight a
zero count solely because interpretation is unresolved. Both collapsed bar and procedure
rows share the same qualifiers: **Offline**, **Refresh failed**, and, for
production, **Stale** or **Feed degraded** when applicable. Unrelated source-record
issues do not degrade an otherwise complete airport query. Detailed feed status
belongs in the expanded source header; notice-specific interpretation and
applicability reasons remain with the entries. When airport notices remain outside
the displayed suggestions, the expanded bar offers **Show remaining airport NOTAMs**
with their count, using the same current airport snapshot and timing rules. Exclude
notice IDs already displayed in either applicability group; keep each displayed
notice's full content and raw text accessible. The remainder describes which notices
have not been shown, without asserting that they are irrelevant to this plate.
With zero suggestions it contains every retained airport notice; omit the disclosure
when none remain. An empty snapshot says **No retained airport NOTAMs.** Unmatched
procedure references remain listed separately, including references from notices
already shown above. The remaining list renders only when opened.
Count each source notice once even if several clauses match. Multipart groups
retain their individual parts' identities and counts.

The expanded area has a maximum height based on available reader height and its
own scrolling, with a tighter cap in short readers. Keep the collapse control,
PDF controls, and some reading area reachable on short phones. The disclosure
participates in layout rather than covering chart content. Scrolling it must not
trigger PDF pan/zoom. The strip stays
reachable while its list or the PDF scrolls.
Keep the source status spaced apart from the plate title and the first
timing-section heading so the source information and notice groups remain distinct.
Within plate results, use a compact 4 px gap before disclosures and omit trailing
notice-group padding so **Show raw** and **Show remaining airport NOTAMs** stay close.
Both use the shared compact disclosure size.
The title uses the shared 14 px heading scale. Empty, recovery and unavailable
states use the same compact status typography as airport lists; catalog retry
keeps its shared button styling. The bar label wraps beside a separate chevron,
and procedure-row counts wrap within their existing metadata layout.

| Data state | Bar behavior |
| --- | --- |
| Current matches or review candidates | Red strip with counts, timing qualifiers, and expandable entries |
| Complete, fresh query with zero matches | Neutral `NOTAM · 0 matched`, limited to the supported scope |
| Loading without a snapshot | Loading state, never a zero count |
| Saved/stale snapshot | Retain match counts with collapsed freshness, offline and failure qualifiers; show source age in the expanded header |
| Partial feed with a snapshot | Qualify counts with detected coverage/source issues; show feed status and recovery in the expanded list |
| Unresolved interpretation | Keep compact counts unchanged; show matching limits, unmatched references and all airport notices in the expanded view, including with zero matches |
| Unresolved page or failed query without data | Explicit unavailable matching state with recovery |

The expanded strip keeps every airport notice accessible either in its suggested
groups or under **Show remaining airport NOTAMs**. A notice with an unresolved
heading stays complete wherever it is shown, without appearing in both places.
Opening the remainder does not create plate matches or chart overlays. Apply the staging presentation
above; production keeps source freshness
and actual incomplete states visible. Unresolved interpretation remains explicit in
both environments, without repeating general regional/route-scope explanations.
Counts beside supported procedure rows in the Plates list use the same airport snapshot
and matcher, without a request per row.

Support both side-reader and fullscreen `PanelSurface`. Use core focus/touch
sizing, `aria-expanded`/`aria-controls`, and a labeled scroll region. Red denotes an
alert; core's danger-button variant denotes deletion and should not be repurposed.
Keep focus valid when collapsing and announce status changes without stealing
focus or repeatedly announcing each refresh.

Opening, updating, or collapsing NOTAMs must not remount/refetch the PDF, recreate
its worker, or reset scroll/zoom/rotation. Reuse existing reader height-change
handling. NOTAM loading and failure remain independent of PDF loading and failure.

### Displayed page identity

Users can navigate an entire combined TPP volume, so the original
`ProcedureSelection` cannot identify every displayed page. Plates must expose
context for the actual rendered page, tied to exact catalog identity, document
hash/URL, page index or named destination, airport, and edition.

Resolve indexed book pages through the owning catalog. Continuations share a
procedure only when publisher identity and consecutive targets establish it, as
current Plates grouping requires. Individual PDFs retain their explicit procedure
target. Shared minimums documents require airport/section context from the exact
indexed page; offer the indexed choices when more than one section shares it.
Other unresolved or ambiguous pages show matching unavailable; never carry a
previous airport's confirmed notices onto another page.

New selections pin the catalog resource alongside their document and procedure
identity. The page resolver reads that exact catalog to obtain airport FAA/ICAO IDs,
the full procedure record and amendment metadata, checking the displayed edition
and published page target. Legacy selections without the catalog pin remain
readable but cannot establish matching context; reopen the procedure from its
catalog. A failed pinned-catalog read can recover through Retry or reconnect
without replacing the PDF. No fallback silently adopts another edition.

## Normalized records

Validate the versioned delivery contract before using records in the UI.
The server sends source facts. The client derives the interpretation and
matches it against the displayed plate.

| Area | Retained meaning |
| --- | --- |
| Identity | Opaque source ID, original ID, classification, number/year/series, environment, and record revision/digest |
| Association | Location, ICAO ID, accountability, affected FIR, airport/facility references and evidence for derived associations |
| Lifecycle | Issued/updated times, replacement/cancellation information and references, preserving unknown values |
| Validity | Original and normalized start/end, estimated/permanent/unknown end kind, raw schedule and supported evaluation |
| Content | Local/ICAO translations, body, structured event/subject fields, and source-part relationships |
| Derivation | Parser version, subjects/effects, clauses, targets, unresolved interpretation, and field/text-span evidence |
| Coverage | Generation, source-check time, continuity, supported scope and processing limitations |

Keep IDs as strings: 16 digits can exceed JavaScript's safe integer range. Display
numbers alone are not durable keys. Preserve unknown enum values and source fields
needed to explain results. Validate records before application state or storage.

A safely preserved record with unsupported interpretation stays readable/raw and
unresolved. A structurally valid record with an unsupported lifecycle becomes a
source issue; preserve its evidence and qualify its airport coverage while other
IDs advance. A broken envelope, truncated load or unidentifiable record cannot be
silently discarded while claiming complete collection. Retain the prior snapshot
and expose that collection failure. Optional invalid geometry must not hide
otherwise valid text.

Separate source-check, issue/update, effective and browser retrieval times. Missing
fields cannot manufacture freshness. Matching cache identity includes generation,
parser/matcher version, airport, and exact plate/catalog context.

## Parsing and flairs

Normalize the source, parse headers and tokens, bind clauses to their targets,
then format the result. Keep each step deterministic, bounded and covered by
fixtures. Retain the raw text alongside the comparison text. Prefer qualified
structured fields and use supported grammar for missing fields. Show conflicts.

| Module | Responsibility |
| --- | --- |
| `parser.ts`, `interpretation.ts` | Source selection, bounded orchestration, shared evidence/types and interpretation coverage |
| `notice-subject.ts`, `navigation-notice.ts` | Record-bound ICAO subject evidence, explicit military envelopes, and ordered station/facility/component/effect fields |
| `source-text.ts` | Identity/interval/whole-body proof for alternate FDC renderings, shared with collection |
| `representation.ts`, `notice-evidence.ts`, `notice-comparison.ts` | Local/ICAO envelope state machines and complete source comparison, including qualified encoding and multipart evidence |
| `procedure-targets.ts`, `procedure-title.ts` | Complete headings/amendments and a state machine for facility, variant, designation and qualifications; stopped before narrative references |
| `effects.ts` | Typed, subject-bound facts and complete supporting source spans, independently of badge selection |
| `flairs.ts` | At-a-glance summaries, proven facility/effect combinations, and specific interpretation explanations |
| `clauses.ts` | Shared control lexer/transitions, sentence clauses and exact document scopes: operative, instruction, conditional, multipart |
| `multipart.ts` | Bounded ordered transport proof and offset-preserving marker masking, shared by spatial consumers and national TFR matching |
| `areas.ts`, `area-tail.ts` | Typed spatial definitions, boundary cursor and whole-suffix grammar; no geometric approximation of unknown qualifications |
| `area-geometry.ts`, `area-references.ts`, `coordinate-recovery.ts` | Geometry construction, unique navigation resolution and corroborated coordinate recovery |
| `obstacle-fields.ts` | Ordered kind/reference, coordinate, annotation and height fields shared by subject recognition and point extraction |
| `obstacles.ts`, `radials.ts`, `activity-points.ts` | Scoped point/direction interpretation; obstacle coordinate evidence retains exact source occurrences |
| `minima.ts`, `minima-row.ts` | Procedure/category scope and token-driven field/value state machine |
| `takeoff.ts`, `distances.ts` | Bounded whole-clause grammars for takeoff alternatives and declared distances |
| `presentation.ts`, `readable-text.ts` | Reading model and display wording; no source or applicability mutation |

### Tokens and subject boundaries

Small lexical patterns recognize tokens and supported headings. State machines
control interpretation: the document machine cannot leave an instruction,
condition or multipart state merely at punctuation. Instruction state takes
precedence over an earlier condition; unassembled multipart state takes precedence
over both. Numeric effect badges and geometry share these control boundaries,
as do named-procedure amendment fallbacks; an `(IF)`
fix qualifier is not a conditional `IF`.
The minima row machine moves
through field, value, separator and final-category states. Ordered `DA/HAT` or
`DA/RVR/HAT` labels establish their paired values; a slash inside a visibility
value can instead form a fraction. Only the current field determines that meaning.
Failed transitions preserve the entire clause as prose; no partial numeric result
escapes. A row accepts at most eight fields. A category on a later field cannot
retroactively scope earlier fields. Categories never carry to a later row;
the one supported shorthand is a category-only visibility row immediately after
a single explicit, non-RVR visibility row. Its units remain exactly as written.
The declared-distance machine moves through heading, runway, field, value and
unit states. A field is committed only after its own `FT` token; an unknown token,
duplicate label or unfinished transition rejects the entire clause. A declaration
may precede or follow the runway. Each later runway row must supply its own runway,
labels, values and units, even when it omits the declaration heading. The one
context transition is an immediately preceding, operative `RWY … THR DISPLACED
… FT` statement naming exactly one runway. That source statement remains visible
and supplies an independently checked evidence span for the next `DECLARED DIST`
clause. Paired runways, unknown qualifications, intervening content and control
scopes prevent the transition.
The approach-title machine consumes the prefix, facility/combined branch, runway
or bearing, then complete category qualifications. Unknown branches and unbalanced
qualifications reject the whole title. It returns recognition only; source titles
and offsets remain untouched for matching and evidence.

Recognize keywords in their subject position, not unrestricted substring searches.
Start with NMS's vocabulary: `RWY`, `TWY`, `APRON`, `AD`, `OBST`, `NAV`, `COM`, `SVC`,
`AIRSPACE`, `ODP`, `SID`, `STAR`, `CHART`, `DATA`, `DVA`, `IAP`, `VFP`, `ROUTE`,
`SPECIAL`, `SECURITY`. Preserve unknowns. A D pointer mentioning an FDC notice keeps
its original classification.
An omitted `OBST` keyword may be recognized only through the shared ordered
obstacle fields: supported kind/reference, one coordinate, optional location
annotation, and explicit height fields. Incidental tower/crane mentions and
unknown prefixes cannot supply a subject. Subject recognition does not resolve
coordinates that still require independent navigation corroboration. Those records
retain their complete source prose in the mapped reader.
Military and international subjects can also use a matching ICAO Q-code subject
pair from [FAA Appendix B](https://www.faa.gov/air_traffic/publications/atpubs/notam_html/appendix_b.html).
Every retained ICAO rendering must agree and bind the complete body, identity,
location, interval and schedule. `QXXXX`, a conflicting code or an unbound rendering
cannot supply a subject. The original body remains the reader/evidence source.
Explicit military aerodrome, ramp, ARFF, taxiway, service and airspace envelopes
can establish their own subjects without a domestic keyword. Their operating
hours, parking restrictions, construction activity and light outages retain the
whole qualification as evidence; a ramp restriction cannot close the airport.

### Navigation facilities and outages

`navigation-notice.ts` consumes heading/station, facility, optional runway and
variant, component list or named locator, effect, then qualification. It accepts
published `AZM`, `OM`/`IM`/`MM`, named `LOM`, `LOC TYPE DIRECTIONAL AID`, combined
`LOC/GP/DME` spellings, ground checkpoints and explicit radial/distance/altitude
coverage. Unknown components, repeated components and incomplete transitions
reject the form. `DECOMMISSIONED`, `NOT MNT`, `U/S` and qualified `UNUSABLE` remain
distinct. A compact source interval is retained separately and does not repair
validity metadata. Qualified runway effects produce review matches; an explicit
LOC/GP failure within a validated list can establish its own approach dependency.
Marker, DME, locator and station-to-procedure dependencies remain unconfirmed
without the chart's equipment/fix evidence. These warnings retain a fully parsed
navigation notice and must not be counted as unsupported navigation syntax.
An initial slash reference such as `/RYN/`, or a leading airport identifier bound
to the record's locations, is retained separately from an explicit station such
as `RBJ` in `/RYN/ NAV RBJ NDB U/S`; the wrapper cannot replace the station identity.

Airport-wide `AD AP RVR ALL U/S` and runway-specific `RVR`, `RVRT`, `RVRM`
and `RVRR` sensor outages retain their explicit scope. These are sensor status
facts, not visibility minima or runway closures. The complete status statement
must be consumed; an exception, condition or unknown suffix prevents an
unqualified outage fact.

Attach effects to their subject and clause. Retain exceptions, conditions, aircraft
categories, transitions and time windows. Context-specific abbreviation expansion
must preserve values, units, direction and scope. Unknown clauses stay in the
default readable body; raw disclosure is not a reason to omit qualifications there.
Surface closure facts require an affirmative primary heading and status. A Q-code
subject or a later `CLSD` mention cannot turn negated, hypothetical, past, quoted
or construction wording into a closure. Supported prose headings name a ramp,
parking spot or military taxiway directly; unknown heading/tail forms remain prose.
Conditions, aircraft limits and cross-sentence exceptions produce a cautionary
closure restriction with the complete evidence, including for tower closures.
A named spot or segment within a larger ramp cannot produce a whole-ramp closure.
Every derived fact retains supporting source-field or text-span evidence. Badge
selection is a separate pure presentation step, driven by fact kinds rather than
display-label comparisons. It cannot change procedure matching, geometry or source
content. Each displayed badge retains all of its supporting spans.

### Readable text and layout

`presentation.ts` prepares a clock-independent reading model used by both airport
and plate entries. It separates procedure/airport context, titles and amendments,
sentence paragraphs, and supported takeoff-minimums clauses. Each runway gets its
own block with an ordered list of alternatives separated by **or**. Each alternative
owns its minimums, climb gradient/altitude and any explicit visual-condition
requirement. Either alternative may contain a climb. Coded minima such as `3100-3` retain
their notation; presentation does not infer units, convert values or remove the
visual-condition requirement. Search covers the displayed labels as well as original
source text.

Both hosts use the same B612 reading hierarchy: 14px body text with 1.6 line height,
13px bold block labels, and 12px supporting context. Keep the airport, procedure
title and amendment together. Structured blocks share one left edge and quiet
horizontal separators; do not nest a border or badge around every fact. Minimums
use aligned label/value columns and tabular numerals, with categories attached to
their own row. Qualifiers sit below values in narrow cards and alongside them when
the entry has enough width. Responsive decisions use the entry's width, not the
device width: desktop airport side panels can be as narrow as phone cards.
Limit prose to 68ch in wider readers. Climb gradients/units and destination altitude
groups wrap together, and all blocks must reflow under increased text spacing.

`readable-text.ts` applies sentence casing after structural parsing, including
unstructured paragraphs, notes, missed approaches and minima conditions. Its explicit
prose vocabulary changes case only: no spelling corrections, abbreviation guesses,
new punctuation or dropped conditions. Unknown tokens and aviation contractions stay
as supplied. Navigation contexts protect English-word fixes such as WHITE and CROSS;
record location identifiers, taxiway codes and numeric/reference components also keep
their spelling. Recognized airport headings title-case the name and city separately
from the state code. Procedure titles keep their source identity. Raw text, matching
and numeric parsing never consume the cased display text.
Known apostrophe, quotation-mark and ampersand character escapes are decoded once
for plain-text display. Raw text and evidence retain the source escapes; unknown
escapes and markup are not interpreted as HTML.

### Approach and takeoff minimums

`minima.ts` recognizes complete approach-minimums clauses for LNAV, LNAV/VNAV,
LP/LPV, RNP, GLS, straight-in ILS/LOC, circling and sidestep entries. It displays
MDA/DA/RA, HAT/HAA/HAS and visibility/RVR as compact inline label/value pairs.
Visibility uses **Vis**, with the full label supplied by its abbreviation element.
Category groups sit beside each other when space permits and wrap as groups on
narrow or enlarged layouts. Use 12 px labels and categories, 13 px bold tabular
values, aligned baselines and natural spacing; category captions stay immediately
above their own values. Category scope belongs to each source row: an all-category altitude must not make a
CAT C/D visibility change apply to every category. Retain fix-minimums headings
and equipment requirements, RNP decimals, runway suffixes, fractional notation,
footnote markers and explicit trailing conditions. Do not infer omitted altitude
types, RVR labels, units or categories. Standalone minima/visibility clauses keep
their source position without borrowing scope from preceding minima. At most 16 rows
are accepted per clause; any unmatched remainder preserves the entire source clause.
Explicitly labeled `DA/RVR/HAT` triplets retain the published field order. Adjacent
explicitly labeled altitude/height/visibility values, including colon labels,
compact `FT`/`SM` units and value-before-RVR ordering, share a row only with their
published category scope. `CAT C AND D` remains that written category group.
The field state accepts the explicit plural label `MDAS` as `MDA`; category states
accept compact `ALLCATS` and `CATD` spellings, including spaced category slashes.
These aliases do not supply omitted altitude types or category labels. A semicolon
can separate complete rows under one approach scope; a new explicit approach scope
starts a separate section. Every row still owns its category and field bindings.
The observed `VISIBLITY` label is a supported visibility spelling; a repeated
slash is accepted only before another explicit field label, never inside a value
or fraction. Explicit `DME MINIMUMS` context remains attached to its own rows.
`MINIMUMS NA` retains its explicit prohibition. Multiple
explicit approach scopes separated by commas, semicolons or publisher newlines
become separate minimums sections only when
every member parses completely. `NA` in a minimums value displays **Not authorized**;
it is never zero, an absent field or a general-purpose expansion of `NA` elsewhere.

`takeoff.ts` accepts explicitly headed runway clauses, including published runway
shorthand such as `4L/R`, up to three complete alternatives and a trailing obstacle
reference. It does not borrow a preceding runway/heading, supply missing gradient
units, or carry a scope into an unheaded later clause. Explicit JETS/PROPS branches
retain separate aircraft/runway headings; every branch must name its runway.
Up to four explicitly unit-labeled climb stages retain their ordered gradients
and endpoints under **Minimum climb** and **Then minimum climb**. An explicit
`THEN 280 FT/NM TO 6300` can omit the repeated climb introduction but must still
supply the gradient unit and destination altitude. An explicit
`OR DEPARTURE NA` remains a prohibition alternative, never standard minima.
An explicit `FOR VCOA` alternative retains that source condition.
Unknown aircraft types, missing units or extra qualifications retain the whole
clause as prose. `distances.ts`
displays explicitly labeled TORA/TODA/ASDA/LDA values in feet, in source order;
missing labels are not synthesized and conflicting duplicate labels remain prose.
It accepts `DECLARED DIST: RWY 13R ...`, `RWY 13R DECLARED DIST: ...`, and
self-contained `RWY 31L TORA ...` rows, with optional label colons and compact
quantity/unit pairs. The fixed **Declared distances** display label does not imply
that any missing field or runway was supplied. A `DECLARED DIST: TORA ...` clause
without its own runway or the verified adjacent displaced-threshold context
remains prose because it does not establish that identity.

### Notes and runway clauses

Note blocks distinguish **Add note**, **Replace note**, **Change note**,
**Disregard note** and **Delete note**, along with equipment conditions, exceptions
and missed-approach instructions. Preserve the full instruction body and both old
and new wording in `CHANGE NOTE: … TO READ …` forms. Never promote numeric values
inside a disregarded/replaced note into current-minimum rows. After an instruction
or embedded editorial directive, later numeric clauses in that notice stay as
source prose: sentence punctuation alone cannot establish the end of quoted or
conditional wording. Unknown instructions and unsupported notation remain visible.
Before interpreting a complete multipart body, `multipart.ts` proves ordered,
nonempty parts, agreeing totals, every closing marker and no trailing content.
The document machine displays each original marker without changing the current
instruction/condition state. Markers never close a note; incomplete transport
still prevents numeric interpretation. Fields interrupted by a marker remain
prose unless a complete supported clause exists on its own side of that marker.
Named-procedure heading lexing keeps periods inside parenthesized route identifiers
such as `(SWFFT.SWFFT3)` within the heading. Minima narrative cannot become an
additional procedure target. An explicit `AMDT ...` with no identifier retains
`amendmentMissing` and always requires plate-applicability review; no edition is
borrowed from the catalog.

Structured runway grammar must consume the entire clause. Extra exceptions,
conditions, unfamiliar units or unsupported runway forms leave that whole clause
as source text in the main view. Paragraph splitting does not split commas,
semicolons or decimal numbers. This formatting does not resolve applicability or
remove **Interpretation Limited**. Raw text stays untouched under **Show raw**, with
redundant source bodies omitted under the [entry contract](#airport-detail-tab).
A trailing compact validity range is omitted from the
readable body only when both endpoints and its estimated/fixed qualifier agree
with the visible validity row; conflicting/unknown ranges remain visible.

### Presentation limits and fallback text

Presentation is bounded to 64 KiB, 128 blocks and 2,048 characters per structured
clause, with whole-body/whole-clause fallback when those limits are reached. The
reading model retains a source-body span for every block, including fallback prose.
These spans support independent content-preservation audits and never change raw
source strings or become operational applicability evidence. The
linear casing pass also handles unstructured fallback within the 64 KiB limit;
larger bodies remain untouched. Results are cached by record identity independently
of the current clock. This is
currently a client derivation from the version 1 API, not a server-prepared delivery
contract; it changes neither collection/reconciliation nor record identity.

The current grammar includes the D/FDC clause forms observed in the KSJC staging
snapshot: runway/taxiway/apron closures, runway and approach lighting outages,
ILS and other named navaid outages, obstacle light outages, cranes, UAS Activity
and explicit surface-to-AGL limits. Procedure summaries retain distinct
amended DA/MDA and visibility minima, sidestep/circling minima, VDP changes,
takeoff minima and climb gradients, terminal-route/transition restrictions, and
crane context. Procedure titles and conditional inoperative-lighting instructions
remain in the body. Numeric minima, aircraft categories and
their qualifications remain together in the complete body; tags do not replace
them with a single airport-wide value. A `FOR INOP ALS` note does not establish an
actual lighting outage, and an obstacle or lighting notice does not close a runway.

### Flairs and color

Flairs form an at-a-glance body, not a fixed-size selection of keywords. Preserve
separate **Minima Amended**, **Visibility Amended**, **VDP Amended**,
**Takeoff Minima Amended** and **Climb Gradient** summaries when supported; these
describe different changes even when structured values also appear below.
Do not drop operational effects to meet an arbitrary visual cap. Remove repeated
subject/identity labels instead. A proven whole-runway closure becomes
**RWY 09 · Closed**; qualified and partial closures retain **Closure Restriction**
or **Segment Closed**. Scope must be supplied by the recognizer. The first taxiway
in a compound or segment closure cannot label the entire effect; use **Taxiway
Closure** and retain the complete boundaries in the body. Source procedure names
remain in their headings/prose. Multiple names receive one **Multiple Approaches**,
**Multiple Departures** or **Multiple Arrivals** summary, without implying that an
unresolved heading set is complete. References name their target as **See NOTAM …**.

Obstacle marking and conditional lighting details remain ordinary body content.
Mapped obstacle readers always retain lighting status, marking and qualifications;
badge visibility never licenses deleting that text. Parser issues distinguish an
unclear subject, affected-procedure scope, procedure exceptions, unconfirmed
facility dependencies and bounded interpretation. Entry interpretation badges are
reserved for operational exceptions and bounded reading limits (`procedure-exceptions`,
`fact-limit`, `body-limit`). Subject, heading, target, multipart and facility-dependency
issues remain internal and qualify plate coverage; they do not add generic “unclear”
badges to correctly rendered notices. Source wording remains readable verbatim.
The expanded plate bar explains these matching limits; compact counts omit the
interpretation qualifier. These issues are separate from source-feed failures.

Color expresses the kind of information, independently of D/FDC classification:

| Color | Meaning | Examples |
| --- | --- | --- |
| Blue | Facility or subject | RWY 12R, Navigation, Obstruction |
| Purple | Procedure context | Approach, Departure, Multiple Approaches |
| Amber | Restriction, amendment, outage, activity or uncertainty | Minima Amended, ILS Unavailable, UAS Activity, Check Schedule |
| Red | Explicit unqualified closure of the identified facility | RWY 09 · Closed, Taxilane Closed |
| Neutral | Supporting information or timing | See NOTAM FDC 6/1001, Surface to 300 ft AGL, Outside Schedule |

Use the shared `surface-tag-*` / `text-tag-*` theme roles; the light palette is
generated from the dark seeds. Labels convey the meaning without color and wrap
within narrow cards. Authored flair labels use title case, preserving aviation
abbreviations, source procedure titles and unit symbols such as `ft`. Each tag's
title exposes its supporting source text. The same
entry component renders airport lists and expanded plate notices.

Illustrative fixtures, not live NOTAMs:

| Fragment | Result |
| --- | --- |
| `RWY 20 RWY END ID LGT U/S` | RWY 20 · Lighting Unavailable; no runway-closure claim |
| `RWY 09/27 CLSD EXC …` | Runway closure with the exception retained |
| `IAP … CIRCLING NA` | Circling Unavailable for that procedure, not the entire approach |
| `SID … TRANSITION … NA` | Restriction scoped to that transition |
| `SEE FDC …` | See NOTAM FDC …; the reference stays visible without following or merging it |

### Parsing limits and field evidence

Parsing is bounded to 64 KiB of body text, 320-character heading prefixes, 16
procedure targets and 20 deduplicated facts. Scan delimiters before applying
the bounded heading grammar. Each IAP heading is checked independently, with or
without an amendment; one supported heading cannot suppress another heading or
an unsupported heading's matching uncertainty. Familiar suffixes inside
unsupported prefixes/compound headings do not establish a target. Scanning
stops before narrative notes, exceptions and conditional procedure references.
If limits are reached, retain the entire body/raw text and flag
the relevant interpretation issue. Derived results are cached by
record identity for repeated airport-list and plate matching; replacement records
are parsed anew. Parser version 11 owns these derivations, not the wire schema.
Recognized headings include RNAV departures/arrivals, `DEP`/`ARR` spellings,
explicit arrival prohibitions, PRM and converging approaches, lettered variants,
parenthesized or flat CAT qualifications and copter bearing titles. These
qualifiers remain part of the procedure identity. The documented
[category spelling aliases](#procedure-title-spelling-aliases) produce comparison
keys while preserving original headings and evidence. Complete comma-separated
headings can share an amendment; per-heading amendments remain distinct. Bounded
forms include `AMT 6`, `AMDT2`, `AMDT ORIG-B`, a contiguous `. ORIG...` clause,
and omitted `RWY` only in an ILS category heading. A complete SID/STAR airport,
city and state preamble can precede a title, including periods within airport names.
Unknown prefixes and conditional/narrative references never become suffix matches.
An exact associated FAA/ICAO prefix may precede a subject; unrelated prefixes
remain unrecognized. Obstacle lighting includes plural objects and wind turbines,
with negations and conditions preventing an unconditional outage/lighting claim.
Closures qualified by aircraft type/size, exceptions or conditions receive a caution
**Closure Restriction** flair with the qualifier included in its evidence. Explicit
exceptions in a later sentence still qualify a closure. Taxiway segments can name
runways, taxilanes, ramps, gates and deice pads as endpoints. A partial runway
closure receives **Runway Segment Closed**, not an airport-wide closure claim.
Recognized COM/SVC outages retain frequencies and qualifications; a tower closure
does not mean the airport is closed. Facility-qualified `SEE` references retain
their pointer identity without following or merging another notice. Numeric
procedure flairs stop before note edits and conditional wording, so quoted values
inside a disregarded or conditional note do not look like operative amendments.

### Validity and multipart notices

Parse supported UTC validity forms and preserve `EST`/`PERM`/unknown-end meaning.
Check the source body and every retained translation for compact validity ranges,
including ranges before multipart footers, and for the C field of a complete
ICAO envelope. The existing field-state parser owns ICAO boundaries, so an isolated
`C)` fragment or incidental `EST` prose supplies no expiry. ICAO estimates require
no accompanying native start-end range. An estimated endpoint must agree with the
structured end to the published minute; conflicting evidence stays unknown. This
follows [OPADD 4.1 §2.5.1.6](https://www.eurocontrol.int/sites/default/files/2021-07/eurocontrol-guidelines-opadd-ed4-1.pdf)
for C-field estimates, with the project's existing rule for retaining uncertainty.
Estimated and unknown ends remain visible for review after the stated end. Only a fixed end
can remove a notice from the current/upcoming display.
Permanent notices do not get an invented expiry. Distinguish the effective interval
from recurring schedules, including overnight/day-boundary cases. Unsupported
schedules get **Check Schedule**, not a guessed Active/Inactive result. Retain
schedule text even after successful evaluation. Qualify estimated-end behavior
and cancellation precedence before enabling time-based removal rules.
The NMS form `Daily:1500-0500~DLY 1500-0500` is evaluated only when the two windows
agree. Conflicting windows and sunrise/sunset schedules remain **Check Schedule**.

Only verified part identifiers establish multipart groups; retain each part's raw
source and expose missing parts. Cross-format translations are representations of
one record, not additional independent notices.
An initial `PART 1 OF N` envelope may precede an explicit IAP/ODP/SID/STAR subject.
For incomplete transport, recognize that part's headings only before `END PART`,
retain a multipart coverage issue and suppress numeric minima/climb extraction.
Complete transport uses the ordered proof and document-state rules described
above. Do not infer a second part's subject or assemble numeric fields across
markers.

## Procedure matching

The parser can recover a missing FDC subject from a retained `LOCAL_FORMAT`
only when its identity, validity and complete body satisfy the same equivalence
proof used by the server's revision reconciliation (`source-text.ts`). Conflicting
translations or substantive differences prevent recovery. Both source strings
remain unchanged, and evidence offsets address the chosen original string.
SID/STAR procedure headings may follow airport context on the same line; bounded
sentence recognition stops before note, exception and incidental narrative.

Matcher version 8 is a pure function of validated notices and exact plate context. Return
source ID, applicability outcome, affected clauses, and an explainable reason.
Avoid numerical confidence scores suggesting unmeasured accuracy.

Airport-wide reference coverage is cached once per immutable catalog procedure list
and notice object, shared by plate rows and the reader across clock updates. Contexts
retain the original catalog list; the matcher excludes deleted entries. Replacing
the catalog or a notice object recomputes its coverage, including same-cycle source
replacements. Weak keys release obsolete catalogs and notices with their owners.
Time filtering and each displayed plate's match/amendment checks remain live.

1. Resolve airports through published FAA/ICAO aliases and qualified associations.
   Never manufacture IDs by adding/removing `K`, equate accountability with the
   airport, or assign a nearby coordinate to it.
2. Resolve class and procedure identity from the displayed edition's catalog.
   Use publisher IDs/computer codes and established name aliases. IDs from
   different systems need a proven mapping.
3. Normalize punctuation, whitespace, runway zero-padding and supported SID/STAR
   number-word/code aliases. Preserve subtype, Y/Z, L/R/C, revision numbers,
   `HI-`, helicopter/special qualifiers and transitions. GPS and RNP remain distinct.
   Combined ILS/LOC titles match either named branch, retaining its own variant and
   subtype: `ILS Z OR LOC Z` matches ILS Z and LOC Z, while `ILS OR LOC Z` matches
   unlettered ILS and LOC Z. Qualifiers and runway sides apply to both branches.
   Category spelling aliases use the same title grammar as target recognition;
   category lists retain explicit boundaries so `CAT I/II` cannot become `CAT III`.
   Unsupported heading prefixes remain unresolved rather than becoming a recognized
   ILS/LOC/RNAV suffix.
4. Handle multiple named procedures and explicit broad scopes such as all IAPs at
   an airport. A runway in an exception, missed approach, or obstacle narrative
   is not by itself a procedure target.
   Broad clauses with exclusions or conditions, such as `ALL IAPS EXCEPT`, require
   review for every candidate plate; an excluded title never becomes an applies match.
5. Compare amendment number/date with the displayed plate. A mismatch requires
   review when the target otherwise agrees; it alone does not prove incorporation.
   `ORIG`, `ORIG-A`, etc. compare with catalog `0`, `0A`, etc.; preserve different
   letters and unknown metadata. Check every matching heading, so a later conflicting
   amendment cannot be hidden by the first one.
6. Include D runway/facility notices when explicit runway identity or a qualified
   dependency proves relevance. Preserve their actual effects without inventing
   minima or declaring whole procedures unavailable. Incomplete dependencies must
   not imply complete facility coverage.
   Explicit `NAV ILS/LOC RWY … U/S` matches ILS or LOC approaches on that exact runway;
   `GP`/`GS` matches ILS approaches. `ILS RWY … LOC`, `GP`/`GS` and
   `LOC/GP`/`LOC/GS` identify explicit
   components. `ILS … DME/OM/IM/MM` retains its component and requires dependency
   review; it never becomes an outage of the complete ILS. `NOT MNT` is a monitoring
   restriction, distinct from `U/S`. These notices do not establish a dependency for
   RNAV approaches. Unknown or absent facility/runway dependencies remain unresolved,
   and unresolved interpretation is explained in the expanded plate bar.
   Explicit `NAV ILS RWY … [SPECIAL AUTH|SA] CAT … NA` associates only with the
   stated runway and overlapping authorization/category on a published ILS plate.
   It is not a whole-ILS outage. Coverage checks every requested category and
   authorization across related, nondeleted plates. A CAT II match cannot hide an
   absent CAT III reference: retain the valid match and list the missing category
   in the expanded bar. The same rule applies to category-qualified IAP headings;
   separate plates may together cover the requested categories.

ODP is not synonymous with SID: complete generic takeoff headings map to
`takeoff-minimums`, diverse-vector headings (including `(RADAR VECTORS)`) to
`diverse-vector-area`, and named graphical ODPs to `departure`. A named ODP may
omit the catalog's `(OBSTACLE)` suffix; its revision number stays significant.
IAP `RADAR-1`/`RADAR 1` maps to `radar-minimums`; other radar numbers are not inferred.
Unavailable amendment metadata on these minimums pages always requires review.

These kinds use the same exact edition/page checks as approach, departure and
arrival charts. On a shared minimums page, the reader offers only airport/section
choices explicitly indexed to that page. Opening a catalog entry selects that
section; paging to another shared page requires a new choice. Unindexed pages,
unresolved named destinations and ambiguous ordinary approach pages cannot inherit
the previous airport. See [Plates](../plates/README.md) for context ownership.

| Outcome | Presentation |
| --- | --- |
| Related to this plate | Unambiguous procedure/broad-scope match or proven runway/facility relationship; show reason and affected scope |
| Review applicability | Plausible association with missing context, ambiguous wording or amendment mismatch; uncertainty stays visible |
| No established match | Keep the notice in airport results; do not attach it to an unrelated plate |

Clearly incompatible runway sides or variants are not review candidates merely
because they share a substring. Conversely, unresolved airport procedure notices
cannot disappear into a false zero-match assurance: expose unresolved procedure
coverage and access to the full airport list. Matching is not a claim that every
operationally applicable notice has been found.

### Procedure-title spelling aliases

`procedure-title.ts` owns complete-title recognition and canonical comparison keys.
Only category tokens in a recognized qualification receive these equivalents:

- `SAT CAT I` matches `SA CAT I` in an ILS heading. This is an observed FAA source
  spelling, not a general `SAT` abbreviation or a fuzzy correction rule. The
  [January 2018 FAA NOTAM publication](https://www.faa.gov/air_traffic/publications/atpubs/ntap_jan_18/part1_Section2.html),
  EWR FDC 7/7214, uses both spellings for the same runway 22L procedure. KOAK
  FDC 6/6268 supplies `ILS RWY 12 (SAT CAT I), AMDT 8B`; its
  [cycle 2610 FAA plate](https://aeronav.faa.gov/d-tpp/2610/00294I12SAC1.PDF)
  is titled `ILS RWY 12 (SA CAT I)` and carries amendment 8B. The alias does not
  extend to `SAT CAT II`, arbitrary `SAT` tokens, or non-ILS headings.
- Arabic category numbers `1`, `2`, `3` match Roman `I`, `II`, `III` only after
  `CAT`. The same FAA publication includes OAK FDC 7/1264 with `SA CAT 1`.
- Category lists separated by `/`, `AND` or `&` compare as the same set;
  ascending hyphen ranges include every intervening category. Thus `CAT II-III`,
  `CAT II AND III` and `CAT II/III` agree, as do `SA CAT I-II` and
  `SA CAT I AND II`, both present in FAA source notices. A combined category
  set has a distinct identity from a single category or a different set.

Relevance is separate from identity equality: a notice for SA CAT I can address
the SA CAT I portion of a combined SA CAT I/II plate. The reason states only the
common category; authorization, PRM, facility, variant and runway must still agree.
Multiple authorization groups on one plate remain distinct. `(CLOSE PARALLEL)`
is an optional catalog spelling only within a complete PRM title, corroborated by
the [ATL PRM chart](https://aeronav.faa.gov/d-tpp/2610/00026IPRM10.PDF).

The [FAA AIM 5-4-5](https://www.faa.gov/air_traffic/publications/atpubs/aim_html/chap5_section_4.html)
documents removal of `/DME` from titles in favor of chart equipment notes. A complete
VOR/DME notice title can therefore produce a **review candidate** for a VOR catalog
title differing only in that notation. This forward transition preserves HI/COPTER,
variants, runway/circling letter and an OR TACAN branch; it does not merge identity
keys or infer that DME is optional. The reverse transition and other facility
subtypes are not generalized. The
[HUM](https://aeronav.faa.gov/d-tpp/2610/05037COPTERV12.PDF) and
[BIL](https://aeronav.faa.gov/d-tpp/2610/00048HVT28R.PDF) captured cases both show DME
requirements on the printed charts. Missing catalog amendments remain unknown.

SA remains part of the identity: [FAA category guidance](https://www.faa.gov/about/office_org/headquarters_offices/avs/offices/afx/afs/afs400/afs410/cat_ils_info)
defines it as Special Authorization. Matching retains runway side, facility,
variant, special qualifications and amendment checks. Unknown qualifiers and
malformed titles receive no inferred alias. Canonical keys never replace source
text, presentation headings, evidence offsets or server record identity; the
captured KOAK regression checks both plate matches and unchanged source wording.

## Client lifecycle and offline behavior

One stable client per workspace combines demand from airport/navaid/regional NOTAM
bodies, visible Plates lists, and open plate bars. Coalesce the same query; keep
airport, navaid and regional namespaces separate and allow different detail and reader queries
concurrently. A collapsed bar still needs count/freshness
updates while visible. Stowed/hidden consumers retain state but release demand.

Regional identity consists only of the normalized explicit ARTCC/FIR selectors,
never the airport used to open the view. For example, KOAK, KSFO and KSJC with
`artccId: ZOA` share one request/refresh schedule, one in-memory snapshot and one
saved snapshot. The server response cache uses that same regional identity.
Reopening the region through another airport reuses its snapshot and original
refresh deadline. A refresh replaces that entry rather than appending another
airport-specific copy. Different explicit selector sets remain distinct queries.

Follow the same demand-driven lifecycle as [METAR/TAF](../metar-taf/README.md#demand-refresh-and-recovery):
show saved data immediately, acquire while visible and online, release obsolete
work on hiding/stowing, and resume demand on reopening or reconnecting. Retain
usable data with its original source times and explicit errors after failed reads.
Use core `requestJson`, `OnDemandRefresh`, connectivity observation and scoped
storage. Detail demand uses zero debounce, like weather cards. Refresh demanded
snapshots on the three-minute product cadence; qualify
immediate reopen/reconnect reads against existing freshness. Browser reads never
change upstream cadence. Reopening or adding another airport preserves each
airport's next due read; the shared scheduler wakes at the earliest deadline.
Only completed reads establish throttling, so unloading during acquisition cannot
delay the first read after reactivation. Dispose timers/listeners and reject obsolete airport,
edition, page or activation completions.

Persist bounded validated airport, navaid and regional snapshots. The client targets 24 query
entries and 64 MiB in memory, protecting visible demand even above those targets.
Persistence independently limits the saved list to 24 complete snapshots and
1,900,000 UTF-16 bytes within the scoped record's 2 MiB ceiling, preferring recent
retrievals and skipping snapshots that do not fit.
The mixed-scope `query-snapshots` record uses schema-1 snapshots. Restore the legacy
`airport-snapshots` record as well, preferring the newer usable source check for
each airport. Leave that legacy record intact for older clients; new responses
write only `query-snapshots`. The count/byte caps apply to the new combined list.
Every successful response merges only that query into the latest saved
list under core's record lock. Other windows' queries survive, and an older
response cannot replace a newer usable check from the same source environment.
The recently retrieved query moves first in the saved retention order; equal
checks may update feed health. The same count/byte caps apply after the merge.
Live results publish before the optional save, and waiting for a save lock does
not delay requests for other demanded queries. Missing/denied locks skip saving;
teardown cancels queued writes and storage deadlines cannot block recovery.
Restoration and live responses require a source-check time no more than 30 seconds
ahead of the current clock. Restoration cannot replace newer usable live state;
after clock rollback, a valid snapshot may replace an implausibly future-dated
one even if its check time is earlier. Preserve original check/validity times and usable
data after refresh failure. Optional storage failure does not invalidate online
results. Re-evaluate validity/schedules over time even offline; handle clock rollback
and implausibly future timestamps.

Keep transport, source continuity and freshness separate. **Freshness policy:**
two missed three-minute checks mark data stale (six minutes since the last
successful source check). This implemented product threshold still needs
operational qualification. Offline remains explicit even within that interval.
Freshness does not establish
completeness, and neither is a regulatory guarantee.

PDF and NOTAM offline availability are separate facts. Saving a plate/region does
not promise current NOTAMs. Keep the existing PDF save indicator specific to the
document, and NOTAM status in its bar/list. Verified regional NOTAM packages and
route packing remain future work.

## Reader working set

Notice lists mount at most 50 complete entries per page in the existing timing
and applicability order. Previous/Next notices expose the full retained list;
section counts, filtering, search, matching and chart preview still cover all
records. Changing filters resets the page. Raw translations/source text mount
only while **Show raw** is open and are released on close or page change.
Unmounting an entry also releases its hover/focus chart highlight.

Temporary chart rendering retains one prepared collection per adapter. Clock
updates compare record identities, reference identity and per-notice validity
states before geometry preparation/serialization. Schedule transitions, expiry,
clock rollback and changed source/reference data invalidate that result; unchanged
validity keeps the same collection. No second national geometry cache is added.

## Open source questions

Keep these uncertainties visible until the source evidence resolves them.

1. Confirm redistribution conditions and how auth,
   content, checklist, location-series, diagnostics and failed calls consume the
   credential budget, including whether classification bulk limits aggregate.
2. Confirm 24-hour lookback, location-series defaults, delta inclusivity, source
   clocks/baseline timestamps and a gap-free bootstrap sequence.
3. Establish cancellation/replacement IDs and revision ordering, estimated/permanent
   end behavior, and same-time conflicts with authoritative fixtures.
4. Confirm completeness indicators, record limits/pagination, bulk counts, and
   malformed-record behavior in response envelopes.
5. Validate FDC airport association, multi-airport/multipart records, dependency
   coverage, and location/geometry limits for ARTCC/regional notices.
6. Qualify procedure/amendment name variation, schedules, translation availability,
   safe record sizes and supported content URL forms.

## References

- The [onboarding inventory](collection.md#nms-source-contract) records source
  discrepancies without publishing credential-bearing files.
- [FAA AIM, NOTAM classifications and keywords](https://www.faa.gov/air_traffic/publications/ATpubs/AIM_html/chap5_section_1.html)
  supplies terminology/examples; interpretation still needs qualified NMS fixtures.
- [FAA NOTAM definitions](https://www.faa.gov/about/initiatives/notam/what_is_a_notam)
  distinguishes distant dissemination in NOTAM (D) from the domestic classification name.
- [ForeFlight FDC NOTAM display](https://support.foreflight.com/hc/en-us/articles/203329009-Where-can-FDC-NOTAMs-be-viewed-in-ForeFlight-Mobile)
  describes airport lists, the red plate alert, and access to all airport notices.
- [ForeFlight 17.8](https://www.foreflight.com/releases/17-8) describes relevant
  procedure counts and Show All. These are interaction references, not documentation
  of ForeFlight's matching algorithm.
- [ForeFlight NOTAM interface improvements](https://www.foreflight.com/enhancements/notam-interface-improvements)
  provides the list/filter reference. The flair grammar and theme colors above are
  this plugin's own deterministic presentation rules.
- [NavData](../navdata/README.md), [Plates](../plates/README.md),
  [shared UI](../../../docs/features/shared-ui.md#shared-controls),
  [time formats](../../../docs/features/date-time-display.md), and
  [workspace persistence](../../../docs/architecture/workspace-persistence.md)
  own existing host contracts.
