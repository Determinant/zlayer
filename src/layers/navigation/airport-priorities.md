# Airport display priorities

[Navigation](README.md#interaction-efficiency) owns
[`airport-priorities.json`](airport-priorities.json), an offline lookup generated
by [`generate-airport-priorities.py`](../../../tools/generate-airport-priorities.py).
Higher values win local map space. The table ships and is precached with the PWA;
ordinary builds and deployments never regenerate it. It changes display order,
not airport identities, coordinates, search, route resolution or FAA/AWC/info-server data.

## Local visibility

At integer zooms 3–9, each world-anchored 64 CSS-pixel Web Mercator cell retains
its highest-scoring airport. Nested cells reveal more airports without removing
earlier winners; pan and rotation do not change the result. All airports and
other facility types become eligible at zoom 10. Labels still use collision placement.

There is no global top-N, country quota or absolute score cutoff. Sparse small
airports survive, and borders do not divide neighbors such as Toronto/Niagara or
Singapore/Johor. Adding a distant airport cannot change an existing score.
Navigation and METAR share the prepared thresholds and label order; runway-based
layers, TAF availability and cached weather cannot override them. Preparation is
cached per immutable collection, with no traffic fetch or city calculation during map movement.

## Score

For published annual activity `A` and each urban centre within 240 km:

```text
activity   = 4 × log2(1 + A / 1000)
airspace   = B: 2, C: 1.5, D: 1, E: 0.5, otherwise: 0
reach      = (1 - (distanceKm / 240)²)²
population = log2(1 + population2025 / 100000) × reach
gdp        = log2(1 + totalGdp2020Ppp / 1000000000) × reach
priority   = round(100 × (activity + airspace + population + gdp))
```

Choose the centre with the largest `population + gdp`, across country borders;
do not sum overlapping centres. Outside all catchments, both contributions are zero. Distance influence
reaches zero smoothly and accommodates airports outside a city core. Airspace
uses the strongest airport-linked NASR flag, never an overlying shelf or an
assertion of currently active airspace.

Traffic has the largest weight: doubling a busy airport's activity adds about
four points; doubling a large city's population or GDP adds about one before
distance attenuation. Population and economic output can change the winner,
not just break ties. These are display-policy weights, not fitted demand estimates.
Equal integer scores use published longest runway, then stable feature identity.
The runtime converts descending scores to ascending MapLibre label order.

Unknown traffic stays null and uses role-based activity points:

| OurAirports role | Scheduled | Unscheduled |
| --- | ---: | ---: |
| Large | 24 | 12 |
| Medium | 16 | 12 |
| Small | 12 | 6 |

Without role metadata, NASR public use supplies 6 points; otherwise 0. NASR
military ownership or private use suppresses this fallback to 0. Airspace remains
a separate contribution and never supplies assumed traffic. A published count
replaces the fallback; a complete annual total of zero also suppresses population
and GDP credit. Zero commercial movements alone retain that credit because GA
activity is unknown. Fallback points are not invented flight counts.

## Inputs and limits

The reviewed snapshot uses calendar 2025 traffic at **1,362 airports**. One takeoff
or landing is one movement; passenger counts are not substituted. Source definitions
remain explicit because the available statistics are not internationally uniform:

| Source | Included / reported airports | Activity used |
| --- | ---: | --- |
| [FAA ATADS](https://www.aspm.faa.gov/opsnet/sys/Airport.asp) | 527 / 527 | Itinerant movements; raw totals reconcile to 56,960,846 |
| [CAAC](https://www.caac.gov.cn/XXGK/XXGK/TJSJ/202602/t20260226_230119.html) | 266 / 267 | Current-year movements, workbook column K; raw total 12,447,526 |
| [UK CAA](https://www.caa.co.uk/data-and-analysis/uk-aviation-market/airports/uk-airport-data/uk-airport-data-2025/annual-2025/) | 55 / 57 | Total minus explicit test/training |
| [Eurostat avia_tf_apal](https://ec.europa.eu/eurostat/databrowser/view/avia_tf_apal/default/table) | 504 / 510 | Annual `MOVE`, `ACM`, airline `TOTAL`; raw total 19,990,776 |
| Reviewed operators | 10 / 10 | Published totals; Changi uses commercial movements |

[FAA itinerant operations](https://www.aspm.faa.gov/aspmhelp/index/CountOps__Definitions_of_Variables.html)
retain airline, air taxi, GA and military activity while excluding local circuits.
This keeps repetitive training from dominating the regional overview. Itinerant
means outside the airport area, not necessarily long-distance travel.
[CAA local movements](https://www.caa.co.uk/Documents/Download/3087/aa8198ce-860a-41ac-805b-580bb5506a1c/5983)
mean commercial work and remain included, as does aero-club activity. CAAC and
[Eurostat](https://ec.europa.eu/eurostat/cache/metadata/en/avia_pa_esms.htm) lack a
comparable training split; Eurostat includes non-commercial GA. Retain CAA
Statistics attribution; its terms prohibit selling statistical data to third parties.

[`traffic-supplement.json`](../../../tools/airport-priorities/traffic-supplement.json)
owns the reviewed operator counts and exact report URLs, periods, metrics and
page/column locations: six AOT airports, Guarulhos, Incheon, Changi and Pearson.
These are manual transcriptions, not automatic downloads or score overrides.
Changi's commercial-only coverage and Changi/Pearson source rounding are retained.

[`sources.json`](../../../tools/airport-priorities/sources.json) pins raw download
URLs, SHA-256 hashes and the FAA report form, captured November 25, 2026.
[OurAirports](https://github.com/davidmegginson/ourairports-data) supplies explicit
ICAO codes, coordinates and roles under the Unlicense; closed and non-airport
facilities are excluded. [NASR October 29, 2026](https://www.faa.gov/air_traffic/flight_info/aeronav/aero_data/NASR_Subscription/2026-10-29/)
provides open-airport FAA/ICAO identities, ownership/use and authoritative US
coordinates from `APT_BASE`, plus airport-linked classes from `CLS_ARSP`.

[European Commission JRC GHS-UCDB R2024A V1.2](https://data.jrc.ec.europa.eu/dataset/1a338be6-7eaf-480c-9664-3a8ade88cbcd)
provides 11,422 harmonized urban centres: `GC_POP_TOT_2025` population estimates
and `SC_GDP_SUM_2020` modeled total GDP at purchasing-power parity. GDP is dated
2020, the latest field in this release. Join centroids by `ID_UC_G0`; their LON/LAT
columns actually contain World Mollweide metres (ESRI:54009), converted by the
generator. Derived population/GDP scores retain [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
attribution in the map.

These urban footprints are not full commuting metropolitan areas. Proximity does
not model travel times, terrain or water; islands can receive economic weight
from a nearby larger island. Missing traffic and approximate airport roles remain
the main uncertainty. Comparisons such as Mitiga/Malta, Yangon/Chiang Mai and
Lettsome/Grand Case need better movement coverage before treating their ordering
as established. Extend observed coverage rather than tuning scores for individual airports.

The table has 23,333 entries including FAA aliases, about 395 KiB JSON / 112 KiB
gzip. Missing entries mean no positive scoring evidence, not airport closure.

## Identity and exceptions

[`identifiers.json`](../../../tools/airport-priorities/identifiers.json) owns
reviewed report-name/ICAO joins and exclusions. The generator rejects changed
bytes, periods, layouts, incomplete FAA/CAAC/Eurostat totals, unresolved identities
and duplicate traffic. It never guesses ICAO codes from cities, proximity or a
`K` prefix. Absent Eurostat observations remain missing, not zero.

Nine traffic rows are excluded, with original counts retained in evidence:

- CAAC 三沙/永兴 lacks a verified ICAO reference; UK Edmiston is a heliport and
  Coventry is closed in the pinned reference.
- Eurostat Ceuta, Algeciras and Værøy are heliports; Leutkirch-Unterzeil and Fagernes
  lack explicit ICAO codes in the pinned reference.
- Basel retains `CH_LFSB` (87,084) and excludes `FR_LFSB` (6,010). Its
  [2025 annual report](https://www.euroairport.com/sites/default/files/medias/file/2026/05/EuroAirport_RapportAnnuel_2025_FR_WEB.pdf)
  reports 94,509 movements. The unresolved scope discrepancy understates activity
  by about 0.47 points; reconcile it before replacing or summing observations.

FAA's 2025 `PBI` row maps to current `DJT`/`KDJT` under the
[published identifier change](https://flydjt.org/articles/post/president-donald-j-trump-international-airport-name-change-takes-effect/).
Explicit `KPBI` and `faa:PBI` aliases support older saved editions without changing route resolution.

## Regeneration and review

From the repository root, using Python 3.11+ with standard-library SQLite
deserialization and the pinned raw files in a local directory:

```sh
python3 tools/generate-airport-priorities.py /path/to/inputs --evidence /tmp/airport-priority-evidence.json
```

No external Python packages are needed. Generation is offline. `--check` compares
output without replacing it; `--download` explicitly acquires missing inputs,
including the read-only FAA report request. Downloads are bounded and checked
against hashes before saving. Keep reviewed raw inputs outside the repository:
mutable upstream exports may no longer match a pin, which stops generation.

For a refresh, acquire sources in a new directory, review periods, headers,
totals and identities, then update pins, joins and operator transcriptions.
Retain exclusion reasons and missing coverage. Keep annual periods comparable;
never substitute a partial year. Evidence records
source years, raw totals, activity metrics or null traffic, role metadata, four
score contributions, final priority and the selected city's inputs and distance.
For Changi, the raw `total` is commercial movements, not all operations.

Review actual zoom-cell winners, including busy GA versus long runways, hubs
versus training fields, civilian/military neighbors, borders and sparse regions.
[Priority regressions](../../../test/airport-display.test.ts) retain examples such
as Palo Alto/Mather, Phoenix/Deer Valley, Eppley/Offutt, Tianfu/Shuangliu and
international hub pairs, plus source immutability and camera invariants.
The map/selection cases cover the shared airport layers. Test definitions and
source review do not establish that a particular build passed verification.
