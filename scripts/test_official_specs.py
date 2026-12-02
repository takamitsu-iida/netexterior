import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import official_specs


MODEL_ROWS = [
    ["Switch model", "Downlinks total 10/100/1000 or PoE+ copper ports", "Uplink configuration"],
    ["C9200-24P", "24 ports full PoE+", "Modular uplink options"],
]
DIMENSION_ROWS = [
    ["Platform physical specifications"],
    ["", "Chassis dimensions", "Chassis + FEP + Fan dimensions (HxWxD)"],
    ["Model", "Inches", "Centimeters", "Inches", "Centimeters"],
    ["C9200-24P", "1.73 x 17.5 x 13.8", "4.4 x 44.5 x 35.0", "1.73 x 17.5 x 15.4", "4.4 x 44.5 x 39.1"],
]
WEIGHT_ROWS = [
    ["Model", "Pounds", "Kilograms"],
    ["C9200-24P", "12.12", "5.5"],
]
POWER_ROWS = [
    ["", "Measured P(W)"],
    ["Half port traffic", "Full port traffic", "Weighted average Pw", "No link", "PoE test (no traffic)"],
    ["SKU", "FEP", "Uplink", "Input", "0.01% / EEE", "10%", "30%", "50%", "100%",
     "0.01% / EEE", "10%", "30%", "50%", "100%", "Weighted average Pw", "No link", "25%", "50%", "90%", "100%"],
    ["C9200- 24P", "600W (C5/C6)", "C9200-NM- 4X1G", "115VAC", "43.57", "47.37", "47.42",
     "47.47", "47.68", "46.82", "53.79", "53.91", "54.02", "54.30", "53.14", "40.75",
     "150.71", "251.67", "416.85", "457.98"],
    ["C9200- 24P", "600W (C5/C6)", "C9200-NM- 4X10G", "115VAC", "44.62", "48.49", "48.79",
     "49.11", "49.88", "47.02", "54.18", "54.77", "55.34", "56.77", "53.72", "42.55",
     "144.60", "245.42", "410.22", "451.45"],
]


def html_fixture():
    def table(rows):
        body = "".join(
            "<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>"
            for row in rows
        )
        return f"<table>{body}</table>"

    return "".join(map(table, [MODEL_ROWS, DIMENSION_ROWS, WEIGHT_ROWS, POWER_ROWS]))


class OfficialSpecsTests(unittest.TestCase):
    def test_extracts_cited_model_values_and_selects_the_documented_power_configuration(self):
        tables = official_specs.parse_tables(html_fixture())
        extracted = official_specs.extract_model(tables, "C9200-24P")
        facts = extracted["facts"]
        self.assertEqual(facts["ports"]["value"], 24)
        self.assertEqual(facts["dimensionsMm"]["value"], {"width": 445.0, "height": 44.0, "depth": 391.0})
        self.assertEqual(facts["dimensionsMm"]["basis"], "Chassis + FEP + Fan (HxWxD)")
        self.assertEqual(facts["weightKg"]["value"], 5.5)
        self.assertEqual(facts["referencePowerW"]["value"], 53.14)
        self.assertEqual(facts["referencePowerW"]["conditions"]["uplink"], "C9200-NM-4X1G")
        self.assertEqual(facts["referencePowerW"]["conditions"]["poeLoad"], "none")
        self.assertEqual(facts["referencePowerW"]["table"], "Table 17")
        self.assertEqual(facts["referencePowerW"]["column"], "Weighted average Pw")

    def test_fails_closed_when_required_tables_or_power_rows_are_ambiguous(self):
        tables = official_specs.parse_tables(html_fixture())
        with self.assertRaisesRegex(ValueError, "weight row"):
            official_specs.parse_weight(tables[:2], "C9200-24P")
        duplicate = tables[1] + [tables[1][-1]]
        with self.assertRaisesRegex(ValueError, "dimensions row, found 2"):
            official_specs.parse_dimensions([*tables[:1], duplicate, *tables[2:]], "C9200-24P")
        duplicate = tables[-1] + [tables[-1][3]]
        with self.assertRaisesRegex(ValueError, "found 2"):
            official_specs.parse_reference_power([*tables[:-1], duplicate], "C9200-24P")
        broken = html_fixture().replace("4.4 x 44.5 x 39.1", "unknown")
        with self.assertRaisesRegex(ValueError, "H x W x D"):
            official_specs.parse_dimensions(official_specs.parse_tables(broken), "C9200-24P")

    def test_only_selects_supported_rack_models_and_requires_explicit_selection(self):
        catalog = {
            "version": 1,
            "entries": [
                {"id": "c9200-24p", "name": "C9200-24P Front", "include": {"rack": True},
                 "available": True, "kind": "front"},
                {"id": "c9300-48p", "name": "C9300-48P Front", "include": {"rack": True},
                 "available": True, "kind": "front"},
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "catalog.json"
            path.write_text(json.dumps(catalog), encoding="utf-8")
            supported, skipped = official_specs.load_selected_models(path)
            self.assertEqual([model for _, model in supported], ["C9200-24P"])
            self.assertEqual(skipped, ["c9300-48p"])
            with self.assertRaisesRegex(ValueError, "unsupported rack model"):
                official_specs.load_selected_models(path, "c9300-48p")

    def test_refuses_to_overwrite_a_manually_edited_draft(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rack.official-draft.json"
            path.write_text('{"review":"in progress"}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Refusing to overwrite"):
                official_specs.write_snapshot(path, {"review": "needs-review"})
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"review": "in progress"})

    def test_reuses_an_unchanged_snapshot_without_replacing_it(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rack.official-draft.json"
            value = {"review": "needs-review"}
            path.write_text(json.dumps(value), encoding="utf-8")
            with patch.object(Path, "replace", side_effect=AssertionError("unexpected replacement")):
                official_specs.write_snapshot(path, value)

    def test_generates_unreviewed_drafts_without_touching_active_catalog(self):
        source = html_fixture().encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            catalog_path = root / "data/catalog.json"
            work = root / "data/visio-work"
            images = {
                view: {"file": f"c9200-24p-{view}.png", "width": 100, "height": 50, "sha256": "a" * 64}
                for view in ("front", "rear")
            }
            entry = {
                "id": "c9200-24p", "name": "C9200-24P Front", "kind": "front", "available": True,
                "include": {"rack": True}, "rearMaster": "C9200-24x Rear",
                "stencil": {"file": "fixture.vssx", "sha256": "b" * 64},
                "metadata": {"properties": {"RackUnits": "1"}, "drawingDimensionsMm": {"width": 482.6}},
            }
            catalog_path.parent.mkdir(parents=True)
            catalog = {"version": 1, "entries": [entry]}
            catalog_bytes = json.dumps(catalog).encode("utf-8")
            catalog_path.write_bytes(catalog_bytes)
            (work / "c9200-24p").mkdir(parents=True)
            (work / "prepared.json").write_text(json.dumps({
                "catalogSha256": hashlib.sha256(catalog_bytes).hexdigest(),
                "models": [{
                    "id": "c9200-24p",
                    "stencil": entry["stencil"],
                    "images": {
                        "front": {**images["front"], "master": entry["name"]},
                        "rear": {**images["rear"], "master": entry["rearMaster"]},
                    },
                }],
            }), encoding="utf-8")
            active = root / "data/rack-devices/c9200-24p.json"
            active.parent.mkdir(parents=True)
            active.write_text('{"untouched":true}', encoding="utf-8")

            def fake_download(url, output, limit):
                output.write_bytes(source)
                return {"url": url}

            with patch.object(official_specs, "ROOT", root), patch.object(
                official_specs, "download", side_effect=fake_download
            ), patch("sys.stdout"):
                official_specs.prepare_official_specs(catalog_path, work)

            fingerprint = official_specs.facts_hash(
                official_specs.extract_model(official_specs.parse_tables(html_fixture()), "C9200-24P")
            )[:12]
            folder = work / "c9200-24p"
            report_path = folder / f"official-specs-{fingerprint}.json"
            draft_path = folder / f"rack.official-draft-{fingerprint}.json"
            report = json.loads(report_path.read_text(encoding="utf-8"))
            draft = json.loads(draft_path.read_text(encoding="utf-8"))
            self.assertEqual(report["reviewStatus"], "needs-review")
            self.assertEqual(report["models"][0]["facts"]["referencePowerW"]["value"], 53.14)
            source_hash = hashlib.sha256(source).hexdigest()
            archived = work / "official-source" / f"{source_hash}.html"
            self.assertEqual(hashlib.sha256(archived.read_bytes()).hexdigest(), source_hash)
            self.assertEqual(draft["device"]["dimensionsMm"]["depth"], 391.0)
            self.assertEqual(draft["device"]["panelWidthMm"], 482.6)
            self.assertEqual(draft["device"]["clearanceMm"], {"frontCable": 80, "rearPowerCable": 100})
            self.assertEqual(draft["review"]["status"], "needs-review")
            self.assertEqual(json.loads(active.read_text(encoding="utf-8")), {"untouched": True})

            def dynamic_download(url, output, limit):
                output.write_bytes(source + b"<!-- dynamic page metadata -->")
                return {"url": url}

            with patch.object(official_specs, "ROOT", root), patch.object(
                official_specs, "download", side_effect=dynamic_download
            ), patch("sys.stdout"):
                official_specs.prepare_official_specs(catalog_path, work)
            self.assertEqual(json.loads(report_path.read_text(encoding="utf-8"))["reviewStatus"], "needs-review")
            self.assertEqual(list((work / "official-source").iterdir()), [archived])


if __name__ == "__main__":
    unittest.main()
