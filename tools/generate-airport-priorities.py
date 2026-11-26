#!/usr/bin/env python3
"""Generate the PWA's airport display priorities from reviewed local source files.

Python standard library only. See src/layers/navigation/airport-priorities.md.
Normal generation is offline; --download explicitly acquires the pinned inputs.
"""
import argparse
import csv
import hashlib
from html.parser import HTMLParser
import io
import json
import math
from pathlib import Path
import re
import sqlite3
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "tools/airport-priorities"
OUTPUT = ROOT / "src/layers/navigation/airport-priorities.json"
ICAO = re.compile(r"[A-Z]{4}")
NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
AIRSPACE_POINTS = {"B": 2, "C": 1.5, "D": 1, "E": 0.5}
# Display points for missing observations, never synthetic movement counts.
# Airspace is scored separately and never supplies assumed traffic.
ROLE_POINTS = {
    ("large_airport", True): 24,
    ("large_airport", False): 12,
    ("medium_airport", True): 16,
    ("medium_airport", False): 12,
    ("small_airport", True): 12,
    ("small_airport", False): 6,
}
# A broad regional catchment includes distant city airports. Influence tapers
# smoothly to zero at its edge rather than disappearing at a distance cutoff.
URBAN_RADIUS_KM = 240


def require(condition, message):
    if not condition:
        raise ValueError(message)


def csv_rows(data):
    return list(csv.DictReader(io.StringIO(data.decode("utf-8-sig"))))


def member(data, name):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        require(archive.getinfo(name).file_size <= 32_000_000, f"Oversized member: {name}")
        return archive.read(name)


def integer(text):
    require(re.fullmatch(r"(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)", text) is not None, f"Invalid count: {text!r}")
    value = int(text.replace(",", ""))
    require(value <= 100_000_000, f"Implausible count: {value}")
    return value


class Table(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows, self.row, self.cell = [], [], None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        if tag in ("td", "th"):
            self.cell = ""

    def handle_data(self, data):
        if self.cell is not None:
            self.cell += data

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self.cell is not None:
            self.row.append(self.cell.strip())
            self.cell = None
        if tag == "tr":
            self.rows.append(self.row)


def caac_rows(data):
    strings = ["".join(item.itertext()) for item in ET.fromstring(member(data, "xl/sharedStrings.xml"))]
    rows = []
    for row in ET.fromstring(member(data, "xl/worksheets/sheet1.xml")).findall(".//s:row", NS):
        fields = {}
        for cell in row:
            value = cell.find("s:v", NS)
            if value is not None:
                fields[re.sub(r"\d", "", cell.attrib["r"])] = (
                    strings[int(value.text)] if cell.get("t") == "s" else value.text)
        rows.append(fields)
    require(rows[0]["A"] == "2025年全国民用运输机场吞吐量排名" and
            rows[2]["J"] == "起降架次（架次）" and rows[3]["K"] == "本期完成",
            "CAAC report year or movement-column layout changed")
    airports = [row for row in rows[5:] if row.get("A") and "K" in row]
    require(sum(integer(row["K"]) for row in airports) == integer(rows[4]["K"]), "Incomplete CAAC report")
    return airports


def eurostat_rows(data):
    report = json.loads(data)
    require(report["source"] == "ESTAT" and report["extension"]["id"] == "AVIA_TF_APAL",
            "Eurostat dataset changed")
    require(report["id"] == ["freq", "unit", "tra_meas", "airline", "rep_airp", "time"],
            "Eurostat dimension order changed")
    for name, code in {"freq": "A", "unit": "MOVE", "tra_meas": "ACM", "airline": "TOTAL", "time": "2025"}.items():
        require(report["dimension"][name]["category"]["index"] == {code: 0}, f"Eurostat {name} changed")
    airports = report["dimension"]["rep_airp"]["category"]
    require(report["size"] == [1, 1, 1, 1, len(airports["index"]), 1], "Eurostat layout changed")
    values = report["value"]
    require(len(values) == 510 and sum(values.values()) == 19_990_776, "Incomplete Eurostat report")
    rows = []
    for code, index in airports["index"].items():
        if str(index) not in values:  # Absent observations are not zero movements.
            continue
        require(re.fullmatch(r"[A-Z]{2}_[A-Z]{4}", code), f"Invalid Eurostat airport code: {code}")
        rows.append((code, str(values[str(index)]), airports["label"][code]))
    require(len(rows) == len(values), "Unresolved Eurostat observations")
    return rows


def distance(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 6371.0088 * 2 * math.asin(math.sqrt(min(1, h)))


def read_airports(inputs):
    airports, faa_ids, faa_codes = {}, {}, set()
    for row in csv_rows(inputs["airports.csv"]):
        code = row["icao_code"]
        if row["type"] not in ("small_airport", "medium_airport", "large_airport") or not ICAO.fullmatch(code):
            continue
        require(code not in airports, f"Duplicate ICAO reference: {code}")
        require(row["scheduled_service"] in ("yes", "no"), f"Invalid scheduled service: {code}")
        airports[code] = {"name": row["name"], "position": (float(row["latitude_deg"]), float(row["longitude_deg"])),
                          "type": row["type"], "scheduled": row["scheduled_service"] == "yes"}
    # NASR supplies explicit FAA/ICAO pairs and owns US airport coordinates.
    for row in csv_rows(member(inputs["faa-airports.zip"], "APT_BASE.csv")):
        if row["SITE_TYPE_CODE"] != "A" or row["ARPT_STATUS"] != "O":
            continue
        code = row["ICAO_ID"] or "faa:" + row["ARPT_ID"]
        require(code.startswith("faa:") or ICAO.fullmatch(code), f"Invalid NASR ICAO: {code}")
        require(row["ARPT_ID"] not in faa_ids, f"Duplicate FAA identifier: {row['ARPT_ID']}")
        require(code not in faa_codes, f"Duplicate NASR airport identity: {code}")
        faa_codes.add(code)
        faa_ids[row["ARPT_ID"]] = code
        airports.setdefault(code, {}).update({"name": row["ARPT_NAME"],
            "position": (float(row["LAT_DECIMAL"]), float(row["LONG_DECIMAL"])),
            "use": row["FACILITY_USE_CODE"], "military": row["OWNERSHIP_TYPE_CODE"].startswith("M")})
    for code, airport in airports.items():
        lat, lon = airport["position"]
        require(math.isfinite(lat) and abs(lat) <= 90 and math.isfinite(lon) and abs(lon) <= 180,
                f"Invalid airport position: {code}")
    return airports, faa_ids


def read_traffic(inputs, aliases, airports, faa_ids, supplements):
    movements, excluded = {}, []

    def traffic(code, value, source, name, *, activity=None, metric="total"):
        count = integer(value)
        activity = count if activity is None else activity
        require(0 <= activity <= count, f"Invalid activity count: {source}: {name}")
        if code is None:
            excluded.append({"source": source, "name": name, "movements": count})
            return
        require(code in airports, f"Unresolved traffic identity: {source}: {name}: {code}")
        require(code not in movements, f"Duplicate traffic count: {code}")
        movements[code] = {"total": count, "activity": activity, "metric": metric, "source": source}

    html = inputs["faa-movements-2025.html"].decode("utf-8")
    require("Calendar Year From 2025 To 2025" in html and "Ranked by : Total Operations" in html,
            "FAA report year or metric changed")
    table = Table()
    table.feed(html)
    require(table.rows[1:3] == [["", "", "Itinerant", "Local", ""],
            ["#", "Facility", "AirCarrier", "AirTaxi", "GeneralAviation", "Military", "Total",
             "Civil", "Military", "Total", "TotalOperations"]], "FAA movement-column layout changed")
    rows = [row for row in table.rows if len(row) == 11 and row[0].isdigit()]
    require([int(row[0]) for row in rows] == list(range(1, 528)), "Incomplete FAA ranking report")
    totals = [row for row in table.rows if row and row[0] == "Total:"]
    require(len(totals) == 1 and sum(integer(row[-1]) for row in rows) == integer(totals[0][-1]),
            "FAA airport counts do not match the report total")
    for row in rows:
        faa_id = aliases["faa"].get(row[1], row[1])
        require(faa_id in faa_ids, f"Unknown FAA report identifier: {row[1]}")
        require(sum(integer(value) for value in row[2:6]) == integer(row[6]) and
                sum(integer(value) for value in row[7:9]) == integer(row[9]), f"Invalid FAA subtotals: {row[1]}")
        require(integer(row[6]) + integer(row[9]) == integer(row[10]), f"Invalid FAA total: {row[1]}")
        traffic(faa_ids[faa_id], row[-1], "faa", row[1], activity=integer(row[6]), metric="itinerant")

    china = caac_rows(inputs["caac-2025.xlsx"])
    require(len(china) == len(aliases["caac"]) and {row["A"] for row in china} == set(aliases["caac"]),
            "CAAC identity mapping needs review")
    for row in china:
        traffic(aliases["caac"][row["A"]], row["K"], "caac", row["A"])
    uk = csv_rows(inputs["uk-movements-2025.csv"])
    require(len(uk) == len(aliases["uk"]) and {row["rpt_apt_name"] for row in uk} == set(aliases["uk"]),
            "CAA identity mapping needs review")
    for row in uk:
        require(row["report_period"] == "2025", "CAA report year changed")
        # CAA local_movements are commercial work, not FAA-style circuits.
        # Keep them and aero-club activity; subtract only explicit test/training.
        activity = integer(row["grand_total"]) - integer(row["test_and_training"])
        traffic(aliases["uk"][row["rpt_apt_name"]], row["grand_total"], "uk", row["rpt_apt_name"],
                activity=activity, metric="total-minus-test-training")

    europe = eurostat_rows(inputs["eurostat-movements-2025.json"])
    require({code for code, _, _ in europe if code[3:] not in airports} <= set(aliases["eurostat"]) and
            set(aliases["eurostat"]) <= {code for code, _, _ in europe},
            "Eurostat identity exclusions need review")
    for code, value, name in europe:
        traffic(aliases["eurostat"].get(code, code[3:]), value, "eurostat", f"{code}: {name}")
    # Small operator tables are reviewed transcriptions with exact page/column
    # provenance. They supply movements, never hand-picked display scores.
    for report in supplements["reports"]:
        require(report["year"] == 2025 and report["metric"] in ("total", "commercial") and
                report["url"].startswith("https://") and report["location"], "Invalid reviewed traffic report")
        for row in report["airports"]:
            require(ICAO.fullmatch(row["icao"]), f"Invalid reviewed ICAO: {row['icao']}")
            traffic(row["icao"], str(row["movements"]), report["id"], row["name"], metric=report["metric"])
    return movements, excluded


def read_airspace(inputs, faa_ids):
    airspace = {}
    for row in csv_rows(member(inputs["faa-airspace.zip"], "CLS_ARSP.csv")):
        require(row["EFF_DATE"] == "2026/10/29", "NASR airspace cycle changed")
        if row["COUNTRY_CODE"] != "US" or row["ARPT_ID"] not in faa_ids:
            continue
        code = faa_ids[row["ARPT_ID"]]
        value = max((points for name, points in AIRSPACE_POINTS.items() if row[f"CLASS_{name}_AIRSPACE"] == "Y"), default=0)
        airspace[code] = max(airspace.get(code, 0), value)
    return airspace


def read_cities(inputs):
    """Harmonized urban population and GDP, joined to the release's own centroids."""
    data = member(inputs["ucdb-socioeconomic.zip"], "GHS_UCDB_THEME_SOCIOECONOMIC_GLOBE_R2024A.gpkg")
    db = sqlite3.connect(":memory:")
    try:
        db.deserialize(data)
        db.execute("PRAGMA trusted_schema=OFF")
        require(db.execute("SELECT srs_id FROM gpkg_geometry_columns WHERE table_name='UC_centroids'").fetchone() == (54009,),
                "Urban centroid projection changed")
        rows = db.execute("""SELECT a.ID_UC_G0, GC_UCN_MAI_2025, GC_POP_TOT_2025, SC_GDP_SUM_2020,
                             c.GC_UCC_LON_2025, c.GC_UCC_LAT_2025
                             FROM GHSL_UCDB_THEME_SOCIOECONOMIC_GLOBE_R2024A a
                             JOIN UC_centroids c ON a.ID_UC_G0=c.ID_UC_G0""").fetchall()
    finally:
        db.close()
    require(len(rows) == len({row[0] for row in rows}) == 11_422, "Incomplete or duplicate urban centres")
    cities = {}
    for city_id, name, population, gdp, x, y in rows:
        require(all(isinstance(v, (float, int)) and math.isfinite(v) for v in (population, gdp, x, y)) and
                population > 0 and gdp >= 0, f"Invalid urban statistics: {city_id}")
        # Despite their LON/LAT names, these fields contain World Mollweide metres.
        # Inverse ESRI:54009, WGS84 sphere radius 6,378,137 m; no GIS dependency.
        theta = math.asin(y / (math.sqrt(2) * 6_378_137))
        latitude = math.degrees(math.asin((2 * theta + math.sin(2 * theta)) / math.pi))
        longitude = math.degrees(math.pi * x / (2 * math.sqrt(2) * 6_378_137 * math.cos(theta)))
        require(abs(latitude) <= 90 and abs(longitude) <= 180, f"Invalid urban centroid: {city_id}")
        # Compute urban base points once, then only attenuate them per airport.
        city = {"id": city_id, "name": name, "position": (latitude, longitude),
                "population": population, "gdpPpp": gdp,
                "populationPoints": math.log2(1 + population / 100_000),
                "gdpPoints": math.log2(1 + gdp / 1_000_000_000)}
        cities.setdefault(math.floor(latitude), []).append(city)
    return cities


def regional_importance(position, cities):
    """Population and economic output contribute independently to local importance."""
    best, region = 0, None
    # A conservative latitude span; keep the index tied to the catchment radius.
    span = math.ceil(URBAN_RADIUS_KM / 110)
    latitude = math.floor(position[0])
    for bucket in range(latitude - span, latitude + span + 1):
        for city in cities.get(bucket, []):
            km = distance(position, city["position"])
            if km > URBAN_RADIUS_KM:
                continue
            reach = (1 - (km / URBAN_RADIUS_KM) ** 2) ** 2
            population_points = city["populationPoints"] * reach
            gdp_points = city["gdpPoints"] * reach
            score = population_points + gdp_points
            if score > best:
                best = score
                region = {**city, "distanceKm": round(km, 1),
                          "populationPoints": population_points, "gdpPoints": gdp_points}
    return region


def airport_priority(airport, movement, airspace, region):
    """Stable display points, not a worldwide ordinal or a predicted flight count."""
    if movement is not None:
        activity = 4 * math.log2(1 + movement["activity"] / 1_000)
    elif airport.get("military") or airport.get("use") == "PR":
        activity = 0
    else:
        activity = ROLE_POINTS.get((airport.get("type"), airport.get("scheduled")), 6 if airport.get("use") == "PU" else 0)
    # Only a complete annual total establishes inactivity; commercial omits GA.
    if movement is not None and movement["total"] == 0 and movement["metric"] != "commercial":
        region = None
    points = {"activity": activity, "airspace": airspace,
              "population": region["populationPoints"] if region else 0,
              "gdp": region["gdpPoints"] if region else 0}
    # Round after combining contributions; evidence rounding cannot change scores.
    return round(100 * sum(points.values())), {key: round(value, 3) for key, value in points.items()}


def generate(inputs, aliases, supplements):
    airports, faa_ids = read_airports(inputs)
    movements, excluded = read_traffic(inputs, aliases, airports, faa_ids, supplements)
    airspace, cities = read_airspace(inputs, faa_ids), read_cities(inputs)
    priorities, evidence = {}, {}
    for code, airport in sorted(airports.items()):
        movement = movements.get(code)
        region = regional_importance(airport["position"], cities)
        priority, parts = airport_priority(airport, movement, airspace.get(code, 0), region)
        if priority:
            priorities[code] = priority
        evidence[code] = {**airport, "traffic": movement, "priority": priority, "points": parts, "city": region}
    # Preserve exact FAA aliases; never synthesize a K-prefixed ICAO identifier.
    for faa_id, code in faa_ids.items():
        if code in priorities:
            priorities["faa:" + faa_id] = priorities[code]
    for old, current in aliases["retired"].items():
        require(old not in priorities and current in priorities, f"Retired identity needs review: {old}")
        priorities[old] = priorities[current]
    return dict(sorted(priorities.items())), {"trafficYear": 2025, "populationYear": 2025, "gdpYear": 2020,
                                            "airports": evidence, "excludedTraffic": excluded}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("--download", action="store_true", help="Download missing raw inputs; hashes still must match")
    parser.add_argument("--check", action="store_true", help="Compare with the generated table without replacing it")
    parser.add_argument("--evidence", type=Path, help="Write per-airport inputs for source/ranking review")
    args = parser.parse_args()
    manifest = json.loads((CONFIG / "sources.json").read_text())
    inputs = {}
    for name, source in manifest["sources"].items():
        path = args.inputs / name
        limit = source.get("maxBytes", 20_000_000)
        download = args.download and not path.exists()
        if download:
            args.inputs.mkdir(parents=True, exist_ok=True)
            form = urllib.parse.urlencode(source["form"]).encode() if "form" in source else None
            request = urllib.request.Request(source["url"], data=form, headers={"User-Agent": "ZLayer airport priority generator"})
            with urllib.request.urlopen(request, timeout=30) as response:
                data = response.read(limit + 1)
        else:
            with path.open("rb") as file:
                data = file.read(limit + 1)
        require(len(data) <= limit, f"Oversized source: {name}")
        require(hashlib.sha256(data).hexdigest() == source["sha256"], f"Source changed; review before repinning: {name}")
        if download:
            path.write_bytes(data)
        inputs[name] = data
    priorities, evidence = generate(inputs, json.loads((CONFIG / "identifiers.json").read_text()),
                                   json.loads((CONFIG / "traffic-supplement.json").read_text()))
    output = json.dumps(priorities, indent=2) + "\n"
    if args.check:
        require(OUTPUT.read_text() == output, "Airport priority table needs regeneration")
    else:
        OUTPUT.write_text(output)
    if args.evidence:
        args.evidence.write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
    print(f"{'Checked' if args.check else 'Wrote'} {len(priorities)} airport priority entries; {len(evidence['excludedTraffic'])} excluded traffic rows.")


if __name__ == "__main__":
    main()
