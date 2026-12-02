#!/usr/bin/env python3
"""Extract cited Catalyst 9200 rack specifications into unreviewed local drafts."""

import argparse
import hashlib
import json
import re
import sys
import tempfile
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

from stencil_catalog import CATALOG, ROOT, WORK, cisco_url, download, read_json, write_json

DATASHEET = (
    "https://www.cisco.com/c/en/us/products/collateral/switches/"
    "catalyst-9200-series-switches/nb-06-cat9200-ser-data-sheet-cte-en.html"
)
MAX_DATASHEET_BYTES = 16 * 1024 * 1024
POWER_UPLINK = "C9200-NM-4X1G"
WEIGHTED_AVERAGE_COLUMN = 14
ASSUMED_CLEARANCE_MM = {"frontCable": 80, "rearPowerCable": 100}


def normalize(value):
    return re.sub(r"\s+", " ", value.replace("\xa0", " ")).strip()


def model_key(value):
    return re.sub(r"[^A-Z0-9]", "", normalize(value).upper())


class TableParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.depth = 0
        self.tables = []
        self.rows = None
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.depth += 1
            if self.depth == 1:
                self.rows = []
        elif self.depth == 1 and tag == "tr":
            self.row = []
        elif self.depth == 1 and tag in ("td", "th") and self.row is not None:
            self.cell = []

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if self.depth == 1 and tag in ("td", "th") and self.cell is not None:
            self.row.append(normalize(" ".join(self.cell)))
            self.cell = None
        elif self.depth == 1 and tag == "tr" and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None
        elif tag == "table" and self.depth:
            if self.depth == 1:
                self.tables.append(self.rows)
            self.depth -= 1


def parse_tables(html):
    parser = TableParser()
    parser.feed(html)
    return parser.tables


def table_text(table):
    return " ".join(cell for row in table for cell in row).casefold()


def matching_row(tables, model, predicate, label):
    key = model_key(model)
    matches = [
        row for table in tables if predicate(table_text(table))
        for row in table if row and model_key(row[0]) == key
    ]
    if len(matches) != 1:
        raise ValueError(f"{model}: expected one matching {label} row, found {len(matches)}")
    return matches[0]


def number(value, field):
    match = re.fullmatch(r"\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*", value)
    if not match:
        raise ValueError(f"Expected a numeric {field}, got {value!r}")
    return float(match.group(1).replace(",", ""))


def parse_ports(tables, model):
    row = matching_row(
        tables,
        model,
        lambda value: "downlinks total" in value and "switch model" in value,
        "downlink specification",
    )
    if len(row) < 2:
        raise ValueError(f"{model}: malformed downlink specification row")
    match = re.search(r"\b(\d+)\s+ports?\b", row[1], re.I)
    if not match:
        raise ValueError(f"{model}: cannot determine downlink count from {row[1]!r}")
    return {
        "value": int(match.group(1)),
        "unit": "ports",
        "table": "Table 2",
        "row": row,
    }


def parse_dimensions(tables, model):
    row = matching_row(
        tables,
        model,
        lambda value: "chassis + fep + fan dimensions" in value and "centimeters" in value,
        "chassis + FEP + fan dimensions",
    )
    if len(row) < 5:
        raise ValueError(f"{model}: malformed dimensions row")
    raw = row[4]
    parts = re.split(r"\s*[x×]\s*", raw, flags=re.I)
    if len(parts) != 3:
        raise ValueError(f"{model}: expected H x W x D dimensions, got {raw!r}")
    height_cm, width_cm, depth_cm = (number(part, "dimension") for part in parts)
    return {
        "value": {
            "width": round(width_cm * 10, 1),
            "height": round(height_cm * 10, 1),
            "depth": round(depth_cm * 10, 1),
        },
        "unit": "mm",
        "raw": raw,
        "basis": "Chassis + FEP + Fan (HxWxD)",
        "table": "Table 10",
        "row": row,
    }


def parse_weight(tables, model):
    row = matching_row(
        tables,
        model,
        lambda value: "kilograms" in value and "pounds" in value and "model" in value,
        "weight",
    )
    if len(row) < 3:
        raise ValueError(f"{model}: malformed weight row")
    return {
        "value": number(row[2], "weight"),
        "unit": "kg",
        "raw": row[2],
        "table": "Table 11",
        "row": row,
    }


def parse_reference_power(tables, model):
    power_tables = [
        table for table in tables
        if "measured p(w)" in table_text(table)
        and "weighted average pw" in table_text(table)
        and any(row and row[0].casefold() == "sku" for row in table)
    ]
    if not power_tables:
        raise ValueError("Could not identify the measured power table or weighted-average column")
    matches = [
        row for table in power_tables for row in table
        if row and model_key(row[0]) == model_key(model)
        and len(row) > WEIGHTED_AVERAGE_COLUMN
        and model_key(row[2]) == model_key(POWER_UPLINK)
        and model_key(row[3]) == "115VAC"
    ]
    if len(matches) != 1:
        raise ValueError(
            f"{model}: expected one 115VAC / {POWER_UPLINK} power row, found {len(matches)}"
        )
    row = matches[0]
    value = number(row[WEIGHTED_AVERAGE_COLUMN], "weighted-average power")
    return {
        "value": value,
        "unit": "W",
        "raw": row[WEIGHTED_AVERAGE_COLUMN],
        "table": "Table 17",
        "column": "Weighted average Pw",
        "row": row,
        "conditions": {
            "input": "115VAC, 60Hz",
            "fep": row[1],
            "uplink": POWER_UPLINK,
            "traffic": "ATIS IMIX; weighted average Pw",
            "poeLoad": "none",
            "scope": "standalone switch; table values are maxima under the respective test scenario",
        },
    }


def extract_model(tables, model):
    return {
        "model": model,
        "facts": {
            "ports": parse_ports(tables, model),
            "dimensionsMm": parse_dimensions(tables, model),
            "weightKg": parse_weight(tables, model),
            "referencePowerW": parse_reference_power(tables, model),
        },
    }


def load_selected_models(catalog_path, requested_model=None):
    catalog = read_json(catalog_path)
    entries = catalog.get("entries")
    if catalog.get("version") != 1 or not isinstance(entries, list):
        raise ValueError("Invalid catalog.json")
    selected = [
        entry for entry in entries
        if entry.get("include", {}).get("rack") is True
        and entry.get("available") is True
        and entry.get("kind") == "front"
    ]
    if requested_model:
        selected = [entry for entry in selected if entry.get("id") == requested_model]
        if not selected:
            raise ValueError(f"{requested_model}: model is not selected for the rack SPA")
    supported = []
    unsupported = []
    for entry in selected:
        model = re.sub(r"\s+Front$", "", entry.get("name", ""), flags=re.I)
        if re.fullmatch(r"C9200-(?:24|48)[PT]", model, re.I):
            supported.append((entry, model))
        else:
            unsupported.append(entry.get("id", "unknown"))
    if requested_model and unsupported:
        raise ValueError(
            "Official specification extraction currently supports selected C9200 24/48-port "
            f"models only; unsupported rack model: {', '.join(unsupported)}"
        )
    if not supported:
        raise ValueError("No selected C9200 24/48-port rack models were found")
    return supported, unsupported


def source_report(models, source_hash, retrieved_at, response):
    return {
        "version": 1,
        "reviewStatus": "needs-review",
        "source": {
            "url": DATASHEET,
            "sha256": source_hash,
            "retrievedAt": retrieved_at,
            "lastModified": response.get("lastModified"),
            "etag": response.get("etag"),
            "bytes": response.get("bytes"),
        },
        "extractor": "scripts/official_specs.py",
        "models": models,
        "assumptions": [
            "Rack cable clearances use existing reviewed values when present; otherwise the application defaults of 80mm front and 100mm rear are marked as assumptions.",
            "Rack panel width comes from the Visio drawing and can include rack ears; it is not the chassis width.",
            "Power is the data-sheet weighted-average test value under the recorded conditions, not PSU capacity or PoE-loaded maximum.",
        ],
    }


def facts_hash(model_data):
    canonical = json.dumps(model_data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def archive_source(work_dir, source_hash, html_bytes):
    archive = work_dir / "official-source" / f"{source_hash}.html"
    if archive.exists():
        if hashlib.sha256(archive.read_bytes()).hexdigest() != source_hash:
            raise ValueError(f"Official source archive hash mismatch: {archive}")
        return
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=archive.parent, delete=False) as out:
        temporary = Path(out.name)
        try:
            out.write(html_bytes)
            temporary.replace(archive)
        finally:
            temporary.unlink(missing_ok=True)


def rack_draft(entry, extracted, prepared_model, source_url):
    model = extracted["model"]
    facts = extracted["facts"]
    metadata = entry.get("metadata", {})
    properties = metadata.get("properties", {})
    drawing = metadata.get("drawingDimensionsMm", {})
    try:
        u_height = int(properties.get("RackUnits"))
    except (TypeError, ValueError):
        u_height = None
    try:
        panel_width = float(drawing["width"])
    except (KeyError, TypeError, ValueError):
        panel_width = None
    clearance = dict(ASSUMED_CLEARANCE_MM)
    active_recipe = ROOT / "data/rack-devices" / f'{entry["id"]}.json'
    if active_recipe.exists():
        existing = read_json(active_recipe).get("device", {}).get("clearanceMm", {})
        if all(isinstance(existing.get(key), (int, float)) for key in clearance):
            clearance = {key: existing[key] for key in clearance}
    images = prepared_model.get("images", {})
    if not all(view in images for view in ("front", "rear")):
        raise ValueError(f'{entry["id"]}: run catalog prepare to create front/rear images first')
    return {
        "version": 1,
        "device": {
            "id": entry["id"],
            "model": model,
            "ports": facts["ports"]["value"],
            "uHeight": u_height,
            "dimensionsMm": facts["dimensionsMm"]["value"],
            "panelWidthMm": panel_width,
            "clearanceMm": clearance,
            "weightKg": facts["weightKg"]["value"],
            "referencePowerW": facts["referencePowerW"]["value"],
            "powerCondition": (
                "Cisco Table 17: "
                f'{facts["referencePowerW"]["conditions"]["input"]}, '
                f'{facts["referencePowerW"]["conditions"]["fep"]} PSU, '
                f'{facts["referencePowerW"]["conditions"]["uplink"]}, no PoE load, '
                "ATIS IMIX weighted average Pw; not PSU capacity."
            ),
            "depthCondition": (
                "Cisco Table 10: chassis + FEP + fan dimensions; "
                "cable clearance is accounted separately."
            ),
            "appearanceNote": (
                "Review Visio front/rear images against the installed chassis, network-module, "
                "and power-supply configuration; image correspondence is not verified."
            ),
            "sourceUrl": source_url,
        },
        "stencil": {
            "file": entry["stencil"]["file"],
            "sha256": entry["stencil"]["sha256"],
            "front": entry["name"],
            "rear": entry.get("rearMaster"),
        },
        "images": {
            view: {
                key: identity[key]
                for key in ("file", "width", "height", "sha256")
            }
            for view, identity in images.items()
        },
        "review": {
            "status": "needs-review",
            "note": (
                "Automatically extracted from Cisco official datasheet; verify source rows and conditions, "
                "Visio image configuration, and clearance assumptions before promotion."
            ),
        },
    }


def snapshot_exists_unchanged(path, value):
    if path.exists():
        previous = json.loads(path.read_text(encoding="utf-8"))
        comparison = dict(previous)
        candidate = dict(value)
        if isinstance(comparison.get("source"), dict):
            comparison["source"] = dict(comparison["source"])
            for key in ("sha256", "retrievedAt", "lastModified", "etag", "bytes"):
                comparison["source"].pop(key, None)
        if isinstance(candidate.get("source"), dict):
            candidate["source"] = dict(candidate["source"])
            for key in ("sha256", "retrievedAt", "lastModified", "etag", "bytes"):
                candidate["source"].pop(key, None)
        if comparison == candidate:
            if "source" not in previous:
                return True
            old_source = previous["source"]
            old_hash = old_source.get("sha256") if isinstance(old_source, dict) else None
            archive = path.parent.parent / "official-source" / f"{old_hash}.html"
            archive_is_valid = (
                isinstance(old_hash, str)
                and re.fullmatch(r"[a-f0-9]{64}", old_hash)
                and archive.exists()
                and hashlib.sha256(archive.read_bytes()).hexdigest() == old_hash
            )
            if archive_is_valid:
                return True
        raise ValueError(f"Refusing to overwrite existing review draft: {path}")
    return False


def write_snapshot(path, value):
    if snapshot_exists_unchanged(path, value):
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temporary = Path(out.name)
        try:
            out.write(encoded)
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def prepare_official_specs(catalog_path=CATALOG, work_dir=WORK, requested_model=None):
    selected, skipped = load_selected_models(catalog_path, requested_model)
    prepared_path = work_dir / "prepared.json"
    if not prepared_path.exists():
        raise ValueError("Run catalog prepare before official-spec extraction")
    prepared_index = read_json(prepared_path)
    catalog_hash = hashlib.sha256(Path(catalog_path).read_bytes()).hexdigest()
    if prepared_index.get("catalogSha256") != catalog_hash:
        raise ValueError("Catalog changed since preparation; run catalog prepare before official-spec extraction")
    prepared_models = {
        model.get("id"): model for model in prepared_index.get("models", [])
    }
    for entry, _ in selected:
        prepared_model = prepared_models.get(entry["id"])
        if not prepared_model or prepared_model.get("stencil") != entry["stencil"]:
            raise ValueError(f'{entry["id"]}: prepared source differs from catalog; run catalog prepare')
        images = prepared_model.get("images", {})
        if any(images.get(view, {}).get("master") != master for view, master in (
            ("front", entry["name"]), ("rear", entry.get("rearMaster")),
        )):
            raise ValueError(f'{entry["id"]}: prepared images differ from catalog; run catalog prepare')
    with tempfile.TemporaryDirectory(prefix="netexterior-specs-") as directory:
        html_path = Path(directory) / "datasheet.html"
        response = download(DATASHEET, html_path, MAX_DATASHEET_BYTES)
        html_bytes = html_path.read_bytes()
    html = html_bytes.decode("utf-8", errors="replace")
    tables = parse_tables(html)
    extracted = [extract_model(tables, model) for _, model in selected]
    source_hash = hashlib.sha256(html_bytes).hexdigest()
    retrieved_at = datetime.now(timezone.utc).isoformat()
    report = source_report(extracted, source_hash, retrieved_at, response)
    spec_paths = {}
    artifacts = []
    for model_data in extracted:
        spec_paths[model_data["model"]] = facts_hash(model_data)[:12]
    for entry, model_data in zip((entry for entry, _ in selected), extracted):
        identifier = entry["id"]
        prepared_model = prepared_models.get(identifier)
        draft = rack_draft(
            entry,
            model_data,
            prepared_model,
            DATASHEET,
        )
        folder = work_dir / identifier
        fingerprint = spec_paths[model_data["model"]]
        artifacts.append((
            folder / f"official-specs-{fingerprint}.json",
            {
                **report,
                "models": [model_data],
            },
        ))
        artifacts.append((folder / f"rack.official-draft-{fingerprint}.json", draft))
    for path, value in artifacts:
        snapshot_exists_unchanged(path, value)
    if any(
        not path.name.startswith("rack.official-draft-") and not path.exists()
        for path, _ in artifacts
    ):
        archive_source(work_dir, source_hash, html_bytes)
    for path, value in artifacts:
        write_snapshot(path, value)
    existing_reports = {
        entry["id"]: read_json(
            work_dir / entry["id"] / f"official-specs-{spec_paths[model_data['model']]}.json"
        )
        for (entry, _), model_data in zip(selected, extracted)
    }
    print(json.dumps({
        "models": [entry["id"] for entry, _ in selected],
        "sourceUrl": response["url"],
        "retrievedPageSha256": source_hash,
        "retrievedAt": retrieved_at,
        "drafts": [
            {
                "model": entry["id"],
                "specifications": str(work_dir / entry["id"] / f"official-specs-{spec_paths[model_data['model']]}.json"),
                "rackRecipe": str(work_dir / entry["id"] / f"rack.official-draft-{spec_paths[model_data['model']]}.json"),
                "sourceSha256": existing_reports[entry["id"]]["source"]["sha256"],
            }
            for (entry, _), model_data in zip(selected, extracted)
        ],
        "skippedModels": [
            {"id": identifier, "reason": "series/model is not supported by this extractor"}
            for identifier in skipped
        ],
        "reviewRequired": True,
    }, ensure_ascii=False, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--work-dir", type=Path, default=WORK)
    parser.add_argument("--model", help="Only process this selected catalog model id")
    args = parser.parse_args()
    prepare_official_specs(args.catalog, args.work_dir, args.model)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, json.JSONDecodeError) as error:
        print(f"Official specification error: {error}", file=sys.stderr)
        sys.exit(1)
