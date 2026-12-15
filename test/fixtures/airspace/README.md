# Published airspace fixtures

The original FAA captures and parser regressions live in the publisher's
`faa-downloader/test/fixtures/airspace/` and `test/airspace.test.ts`.
This directory retains the immutable published output used by consumer tests;
`tools/verify-publisher-contracts.mjs` reads raw inputs from the publisher checkout.

The publisher captured the source samples on 2026-12-14 from the public FAA ArcGIS services:

- `class.json`: `Class_Airspace/FeatureServer/0/query`
- `sua.json`: `Special_Use_Airspace/FeatureServer/0/query`

Root: `https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/ArcGIS/rest/services`.
Both used `f=json`, `outFields=*`, `returnGeometry=true`,
`geometry=-123,36,-120,39`, `geometryType=esriGeometryEnvelope`, `inSR=4326`,
`outSR=4326`, `resultRecordCount=5`. The class predicate was
`CLASS IN ('B','C','D')`; SUA used `1=1`.
Those five-feature source responses retain their truncation flags. They are
parser evidence, not complete regional airspace data.

The publisher's `class-exclusion.json` and `sua-exclusion.json` were captured the same day from
the respective query endpoints using `OBJECTID = 281` and `OBJECTID = 43`, with
`f=json`, `outFields=*`, `returnGeometry=true` and `outSR=4326`. They retain the
San Diego VFR corridor's SFC–3,300 ft volume and the Brady Low MOA exclusion
sector's 1,500 ft AGL–6,000 ft MSL volume. These are published remaining airspace
limits, not altitude intervals to subtract from another record.

The samples retain San Francisco shelves, an alert area, MOA AGL offsets,
exclusive FL180 ceilings and raw published schedules. Source interpretation and
remaining qualification live in the [airspace guide](../../../src/layers/routes/airspace.md).

`published/` contains the schema-1 manifest and immutable gzip files produced by
`faa-downloader/build-airspace.ts` from its `class.json` and `sua.json`, with capture
check time `2026-12-14T00:00:00.000Z` and source update `1793274474770`.
They are small compatibility fixtures, not a complete national publication.
FAA parser tests now live with the publisher. The consumer tests authenticate
these exact compressed bytes and validate the publisher-to-profile contract.

`bay-area-overlap.json.gz` retains six complete normalized source volumes from
the December 14 publication (manifest SHA-256
`6232d8269b5d345fdae537b60353d623efaabf424313bbd9a660e2abc7a2d05a`).
Its source identity, original rings/attributes and a representative direct
KOAK–KSJC–KSFO path are included. Airport coordinates are rounded for this geometry
regression. It reproduces Oakland C/SFO B and Moffett D/San Jose C overlaps in the
published records before display composition. These are selected samples, not a
complete airspace publication. The class-precedence rule is
[14 CFR 71.9](https://www.ecfr.gov/current/title-14/section-71.9).
