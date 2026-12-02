import copy
import io
import json
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

from extract_visio_images import VISIO
from stencil_catalog import (
    checked_members, digest, discover, draft_recipes, grid_candidate, infer_rear_master, inventory,
    is_device_front, master_metadata, prepare, rear_master_candidates, selected_entries,
    socket_candidates, svg_text_candidates, write_json,
)
from test_extract_visio_images import stencil_fixture
from xml.etree import ElementTree as ET


class StencilCatalogTests(unittest.TestCase):
    def test_discovers_current_link_and_rejects_ambiguous_or_external_links(self):
        html = '<a href="/new.zip"><b>Switches-Catalyst 9000 / Cisco C9000</b></a>'
        self.assertEqual(discover(html)["url"], "https://www.cisco.com/new.zip")
        for invalid in (
            '<a href="/old.zip">Catalyst 9300</a>',
            html + '<a href="/another.zip">Catalyst9000</a>',
            '<a href="https://other.example/new.zip">Catalyst 9000</a>',
        ):
            with self.assertRaises(ValueError):
                discover(invalid)

    def test_archive_rejects_path_escape_symlink_and_expanded_size(self):
        for name in ("../escape.vssx", "/absolute.vssx", "dir\\escape.vssx", "C:/escape.vssx"):
            buffer = io.BytesIO()
            with ZipFile(buffer, "w") as archive:
                archive.writestr(name, b"data")
            with ZipFile(buffer) as archive, self.assertRaisesRegex(ValueError, "Unsafe"):
                checked_members(archive)
        buffer = io.BytesIO()
        with ZipFile(buffer, "w") as archive:
            info = ZipInfo("link.vssx")
            info.external_attr = 0o120777 << 16
            archive.writestr(info, "target")
        with ZipFile(buffer) as archive, self.assertRaisesRegex(ValueError, "Symlinks"):
            checked_members(archive)
        with ZipFile(stencil_fixture()) as archive, patch("stencil_catalog.MAX_EXPANDED", 1):
            with self.assertRaisesRegex(ValueError, "expanded-size"):
                checked_members(archive)

    def test_refresh_preserves_selection_and_marks_missing_masters_unavailable(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.vssx"
            path.write_bytes(stencil_fixture().getvalue())
            stencils = [{"file": "fixture.vssx", "originalFile": "fixture.vssx", "sha256": "a" * 64}]
            # The fixture contains one deliberately unresolved master; use the supported one.
            with patch("stencil_catalog.source_path", return_value=path), patch(
                "stencil_catalog.list_masters", return_value=[{"name": "C9300-48P Front"}]
            ):
                initial = inventory(stencils, None, {})
                initial["entries"][0]["include"] = {"rack": False, "ports": True}
                initial["entries"][0]["rearMaster"] = "Shared Rear"
                refreshed = inventory(stencils, initial, {})
                self.assertEqual(refreshed["entries"][0]["include"], {"rack": False, "ports": True})
                self.assertEqual(refreshed["entries"][0]["rearMaster"], "Shared Rear")
                missing = inventory([], refreshed, {})
                self.assertFalse(missing["entries"][0]["available"])
                with self.assertRaisesRegex(ValueError, "available front"):
                    selected_entries(missing)
                malformed = copy.deepcopy(refreshed)
                malformed["entries"][0]["include"]["ports"] = "false"
                with self.assertRaisesRegex(ValueError, "booleans"):
                    selected_entries(malformed)

    def test_device_front_excludes_rear_components_and_racks(self):
        for name in (
            "C9200-24P Front", "C9200CX-8P-2X2G Front", "C9404R Front",
            "C9500X-28C8D Front", "C9610R Front",
        ):
            with self.subTest(name=name):
                self.assertTrue(is_device_front(name))
        for name in (
            "C9200-24x Rear", "C9300-NM-8X Front", "C9400-LC-48HX Front",
            "C9606-FAN Front", "R42610 Front", "C9K-PWR-750WAC Front",
        ):
            with self.subTest(name=name):
                self.assertFalse(is_device_front(name))

    def test_rear_matching_handles_exact_shared_and_ambiguous_names(self):
        names = [
            "C9200-24x Rear", "C9200-48x Rear", "C9200L-24P-4X Front",
            "C9300L-xx Rear", "C9300X-xx Rear", "C9300X-48HX Rear",
            "C9350-48 HX/TX Rear", "C9350-48/24 U/P/T/HX/HXN/HM Rear",
            "C9350-48/24/12 S/Y Rear", "C9500-16X Rear",
        ]
        for model in ("C9200-24P", "C9200-24T"):
            self.assertEqual(rear_master_candidates(f"{model} Front", names), ["C9200-24x Rear"])
        self.assertEqual(rear_master_candidates("C9200-48P Front", names), ["C9200-48x Rear"])
        self.assertEqual(rear_master_candidates("C9300L-24P-4X Front", names), ["C9300L-xx Rear"])
        self.assertEqual(rear_master_candidates("C9300X-48HX Front", names), ["C9300X-48HX Rear"])
        self.assertEqual(rear_master_candidates("C9350-24T Front", names), ["C9350-48/24 U/P/T/HX/HXN/HM Rear"])
        self.assertEqual(rear_master_candidates("C9350-12Y Front", names), ["C9350-48/24/12 S/Y Rear"])
        self.assertEqual(len(rear_master_candidates("C9350-48HX Front", names)), 2)
        for model in ("C9200CX-24P", "C9200L-24P-4X", "C9500-16P", "C9350-48HXG"):
            self.assertEqual(rear_master_candidates(f"{model} Front", names), [])
        with tempfile.TemporaryDirectory() as directory, patch("stencil_catalog.ROOT", Path(directory)):
            self.assertIsNone(infer_rear_master("C9350-48HX Front", names, "c9350-48hx"))
            write_json(Path(directory) / "data/rack-devices/c9350-48hx.json", {
                "stencil": {"front": "C9350-48HX Front", "rear": "C9350-48 HX/TX Rear"},
            })
            self.assertEqual(infer_rear_master("C9350-48HX Front", names, "c9350-48hx"), "C9350-48 HX/TX Rear")

    def test_inventory_fills_null_rear_and_retains_explicit_override(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.vssx"
            path.write_bytes(stencil_fixture().getvalue())
            stencils = [{"file": "fixture.vssx", "originalFile": "fixture.vssx", "sha256": "a" * 64}]
            masters = [{"name": name} for name in ("C9200-24T Front", "C9200-24x Rear")]
            with patch("stencil_catalog.ROOT", Path(directory)), patch(
                "stencil_catalog.source_path", return_value=path
            ), patch("stencil_catalog.list_masters", return_value=masters), patch(
                "stencil_catalog.master_metadata", return_value={}
            ):
                initial = inventory(stencils, None, {})
                self.assertEqual(initial["entries"][0]["rearMaster"], "C9200-24x Rear")
                initial["entries"][0]["rearMaster"] = None
                initial["entries"][0]["include"] = {"rack": True, "ports": False}
                updated = inventory(stencils, initial, {})
                self.assertEqual(updated["entries"][0]["rearMaster"], "C9200-24x Rear")
                self.assertEqual(updated["entries"][0]["include"], {"rack": True, "ports": False})
                updated["entries"][0]["rearMaster"] = "Custom Rear"
                self.assertEqual(inventory(stencils, updated, {})["entries"][0]["rearMaster"], "Custom Rear")

    def test_prepare_persists_inferred_rear_but_rejects_missing_explicit_rear(self):
        def fake_convert(data, output, converter, ffmpeg):
            output.write_bytes(b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 200, 100))
            output.with_suffix(".svg").write_text('<svg xmlns="http://www.w3.org/2000/svg"/>')

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stencil = root / "fixture.vssx"
            stencil.write_bytes(stencil_fixture().getvalue())
            path = root / "catalog.json"
            catalog = {"version": 1, "entries": [{
                "key": "fixture::C9200-24T Front", "id": "c9200-24t", "name": "C9200-24T Front",
                "kind": "front", "available": True, "include": {"rack": True, "ports": False},
                "rearMaster": None, "metadata": {},
                "stencil": {"file": "fixture.vssx", "master": "C9200-24T Front", "sha256": digest(stencil.read_bytes())},
            }]}
            write_json(path, catalog)
            with patch("stencil_catalog.ROOT", root), patch("stencil_catalog.CATALOG", path), patch(
                "stencil_catalog.WORK", root / "work"
            ), patch("stencil_catalog.source_path", return_value=stencil), patch(
                "stencil_catalog.shutil.which", return_value="/test/tool"
            ), patch("stencil_catalog.list_masters", return_value=[
                {"name": "C9200-24T Front"}, {"name": "C9200-24x Rear"},
            ]), patch("stencil_catalog.find_emf", return_value=("visio/media/image.emf", b"emf")), patch(
                "stencil_catalog.convert_image", side_effect=fake_convert
            ), patch("sys.stdout", new_callable=io.StringIO), patch("sys.stderr", new_callable=io.StringIO):
                prepare()
                saved = json.loads(path.read_text())
                self.assertEqual(saved["entries"][0]["rearMaster"], "C9200-24x Rear")
                index = root / "work/prepared.json"
                original_index = index.read_bytes()
                prepared = json.loads(original_index)
                self.assertEqual(prepared["catalogSha256"], digest(path.read_bytes()))
                self.assertEqual(prepared["models"][0]["images"]["rear"]["master"], "C9200-24x Rear")
                saved["entries"][0]["rearMaster"] = "Deleted Rear"
                write_json(path, saved)
                with self.assertRaisesRegex(ValueError, "missing or duplicated"):
                    prepare()
                self.assertEqual(json.loads(path.read_text())["entries"][0]["rearMaster"], "Deleted Rear")
                self.assertEqual(index.read_bytes(), original_index)

    def test_refresh_removes_legacy_nondevices_but_preserves_device_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "fixture.vssx"
            path.write_bytes(stencil_fixture().getvalue())
            stencils = [{"file": "fixture.vssx", "originalFile": "fixture.vssx", "sha256": "a" * 64}]
            masters = [{"name": name} for name in (
                "C9300-48P Front", "C9200-24T Front", "C9200-24x Rear",
                "C9606-FAN Front", "R42610 Front",
            )]
            with patch("stencil_catalog.source_path", return_value=path), patch(
                "stencil_catalog.list_masters", return_value=masters
            ), patch("stencil_catalog.master_metadata", return_value={}):
                initial = inventory(stencils, None, {})
                self.assertEqual([entry["name"] for entry in initial["entries"]], [
                    "C9200-24T Front", "C9300-48P Front",
                ])
                selected = initial["entries"][1]
                selected["id"] = "custom-device"
                selected["include"] = {"rack": True, "ports": True}
                selected["rearMaster"] = "C9300-48P Rear"
                initial["entries"].extend([
                    {"key": "fixture.vssx::C9200-24x Rear", "name": "C9200-24x Rear",
                     "kind": "rear-or-component", "include": {"rack": True, "ports": True}},
                    {"key": "fixture.vssx::C9606-FAN Front", "name": "C9606-FAN Front",
                     "kind": "front", "include": {"rack": True, "ports": True}},
                    {"key": "fixture.vssx::C9200-48T Front", "name": "C9200-48T Front",
                     "kind": "front", "include": {"rack": False, "ports": True}, "available": True},
                ])
                refreshed = inventory(stencils, initial, {})
                self.assertEqual([entry["name"] for entry in refreshed["entries"]], [
                    "C9200-24T Front", "C9200-48T Front", "C9300-48P Front",
                ])
                missing = refreshed["entries"][1]
                self.assertFalse(missing["available"])
                self.assertTrue(missing["include"]["ports"])
                retained = refreshed["entries"][2]
                self.assertEqual(retained["id"], "custom-device")
                self.assertEqual(retained["include"], {"rack": True, "ports": True})
                self.assertEqual(retained["rearMaster"], "C9300-48P Rear")
                self.assertEqual(inventory(stencils, refreshed, {}), refreshed)

    def test_drawing_dimensions_are_not_chassis_dimensions(self):
        root = ET.fromstring(f'''<MasterContents xmlns="{VISIO[1:-1]}"><Shapes><Shape>
          <Cell N="Width" V="19"/><Cell N="Height" V="1.75"/>
          <Section N="Property"><Row N="RackUnits"><Cell N="Value" V="1"/></Row></Section>
        </Shape></Shapes></MasterContents>''')
        with patch("stencil_catalog.master_contents", return_value=("master.xml", root)):
            metadata = master_metadata(None, "Fixture")
        self.assertEqual(metadata["drawingDimensionsMm"], {"width": 482.6, "height": 44.45})
        self.assertIsNone(metadata["physicalDimensionsMm"])
        self.assertEqual(metadata["properties"]["RackUnits"], "1")

    def test_auto_scan_finds_grid_but_does_not_invent_port_numbers(self):
        width, height = 140, 70
        pixels = bytearray(b"\xff" * width * height * 3)
        for y in (5, 40):
            for x in (10, 80):
                for row in range(y, y + 15):
                    start = (row * width + x) * 3
                    pixels[start:start + 30 * 3] = bytes(30 * 3)
        result = subprocess.CompletedProcess([], 0, stdout=bytes(pixels))
        with patch("stencil_catalog.subprocess.run", return_value=result):
            boxes = socket_candidates(Path("fixture.png"), width, height)
        self.assertEqual(len(boxes), 4)
        grid = grid_candidate(boxes)
        self.assertEqual(grid["columnX"], [10, 80])
        self.assertEqual(grid["rows"], [{"y": 5, "portNumbers": [None, None]}, {"y": 40, "portNumbers": [None, None]}])
        self.assertIsNone(grid_candidate(boxes[:-1]))
        svg = ET.fromstring('<svg xmlns="http://www.w3.org/2000/svg"><g transform="translate(20,30)"><text x="0" y="0">12X</text></g></svg>')
        self.assertEqual(svg_text_candidates(svg)[0]["ancestorTransforms"], ["translate(20,30)"])

    def test_draft_is_unreviewed_and_never_overwrites_review_work(self):
        entry = {
            "id": "test-model", "name": "Test Model Front", "include": {"ports": True, "rack": False},
            "stencil": {"file": "fixture.vssx", "master": "Test Model Front", "sha256": "a" * 64},
        }
        candidate = {
            "images": {"front": {"file": "test-model-front.png", "width": 200, "height": 100, "sha256": "a" * 64}},
            "socketCandidates": [],
        }
        with tempfile.TemporaryDirectory() as directory, patch("stencil_catalog.WORK", Path(directory)):
            draft_recipes(entry, candidate)
            path = Path(directory) / "test-model/ports.recipe.json"
            draft = json.loads(path.read_text())
            self.assertEqual(draft["evidence"]["status"], "needs-review")
            self.assertIsNone(draft["naming"]["type"])
            path.write_text('{"work":"in progress"}')
            draft_recipes(entry, candidate)
            self.assertEqual(json.loads(path.read_text()), {"work": "in progress"})


if __name__ == "__main__":
    unittest.main()
