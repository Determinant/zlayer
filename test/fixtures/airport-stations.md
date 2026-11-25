# AWC airport-station examples

`airport-stations.json` retains nine unmodified records from the public
[AWC worldwide station cache](https://aviationweather.gov/data/cache/stations.cache.json.gz),
retrieved November 25, 2026. The source's `Last-Modified` was
`2026-11-25T00:15:06Z`; SHA-256 of the 1,957,645 uncompressed JSON bytes:
`7cb7df1fb88a290cef57d83ba9ca17ea8eafc380ec90163ebcb696a65eb230a8`.

The examples cover China, Canada, the UK, the Netherlands, an existing US airport,
a non-airport buoy and two explicitly unlocated stations. HERT and MMGA retain
their invalid `-99.99` latitude, which must not become a map point. EHAM retains
its below-sea-level station elevation. These are public US government reference
facts. They establish weather-station identity and position, not runway data or
airport reference points.

The complete captured source contained 9,961 records; 4,961 international
METAR/TAF stations had usable coordinates. Six eligible records were unlocated:
HERT, HTJN, MMGA, OERS, VEHO and WAFB. Production refreshes this reference through
the server; this small fixture is retained for source-adapter regressions.
