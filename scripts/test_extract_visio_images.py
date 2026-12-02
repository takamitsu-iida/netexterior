import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from extract_visio_images import convert_image, definition_target, emf_size, find_emf, resolve_relationship, validate_target


def stencil_fixture():
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr(
            "visio/masters/masters.xml",
            """<Masters xmlns="http://schemas.microsoft.com/office/visio/2012/main"
                     xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
              <Master NameU="Other Front"><Rel r:id="other"/></Master>
              <Master NameU="C9300-48P Front"><Rel r:id="chosen"/></Master>
            </Masters>""",
        )
        archive.writestr(
            "visio/masters/_rels/masters.xml.rels",
            """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="chosen" Type="http://example.test/master" Target="master17.xml"/>
              <Relationship Id="other" Type="http://example.test/master" Target="master1.xml"/>
            </Relationships>""",
        )
        archive.writestr(
            "visio/masters/master17.xml",
            """<MasterContents xmlns="http://schemas.microsoft.com/office/visio/2012/main"
                            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
              <Shapes><Shape><ForeignData ForeignType="EnhMetaFile">
                <Rel r:id="panel"/>
              </ForeignData></Shape></Shapes>
            </MasterContents>""",
        )
        archive.writestr(
            "visio/masters/_rels/master17.xml.rels",
            """<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="panel" Type="http://example.test/image" Target="../media/panel42.emf"/>
              <Relationship Id="external" Type="http://example.test/image"
                            TargetMode="External" Target="https://example.test/image.emf"/>
            </Relationships>""",
        )
        archive.writestr("visio/media/panel42.emf", b"selected image")
    buffer.seek(0)
    return buffer


def emf_header():
    header = bytearray(88)
    struct.pack_into("<I", header, 0, 1)
    struct.pack_into("<4i", header, 8, -10, -20, 90, 30)
    return bytes(header)


class VisioExtractionTests(unittest.TestCase):
    def test_lists_masters_as_json_without_a_converter(self):
        with tempfile.TemporaryDirectory() as directory:
            stencil = Path(directory) / "fixture.vssx"
            stencil.write_bytes(stencil_fixture().getvalue())
            result = subprocess.run(
                [sys.executable, str(Path(__file__).with_name("extract_visio_images.py")), "--list", "--stencil", str(stencil)],
                env={**os.environ, "PATH": ""},
                capture_output=True, text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual([entry["name"] for entry in json.loads(result.stdout)], ["Other Front", "C9300-48P Front"])

    def test_reads_extraction_targets_from_definitions_and_rejects_path_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.json"
            path.write_text(json.dumps({
                "image": {"file": "c9300-24p-front.png"},
                "stencil": {"file": "Switches - Catalyst 9000.vssx", "master": "C9300-24P Front"},
            }), encoding="utf-8")
            self.assertEqual(definition_target(path), ("c9300-24p-front.png", "C9300-24P Front", "Switches - Catalyst 9000.vssx"))
        with self.assertRaisesRegex(ValueError, "basename"):
            validate_target("../outside.png", "C9300-24P Front")

    def test_selects_named_master_and_follows_its_image_relationship(self):
        with ZipFile(stencil_fixture()) as archive:
            path, data = find_emf(archive, "C9300-48P Front")
            self.assertEqual(path, "visio/media/panel42.emf")
            self.assertEqual(data, b"selected image")
            with self.assertRaisesRegex(ValueError, "exactly one Visio master"):
                find_emf(archive, "Missing Front")

    def test_rejects_external_image_relationship(self):
        with ZipFile(stencil_fixture()) as archive:
            with self.assertRaisesRegex(ValueError, "external relationships"):
                resolve_relationship(archive, "visio/masters/master17.xml", "external", "image")

    def test_checks_emf_bounds(self):
        self.assertEqual(emf_size(emf_header()), (100, 50))
        with self.assertRaisesRegex(ValueError, "Invalid EMF header"):
            emf_size(b"not an EMF")
        invalid = bytearray(emf_header())
        struct.pack_into("<i", invalid, 16, -10)
        with self.assertRaisesRegex(ValueError, "Unexpected EMF image size"):
            emf_size(bytes(invalid))

    def test_corrects_converter_transform_and_rejects_wrong_png_size(self):
        png_size = (101, 51)

        def fake_run(command, check):
            self.assertTrue(check)
            if command[0] == "converter":
                self.assertEqual(command[-4:], ["-w", "100", "-h", "50"])
                Path(command[4]).write_text(
                    '<svg xmlns="http://www.w3.org/2000/svg">'
                    '<g transform="translate(0.0000, 0.00 00)"/></svg>',
                    encoding="utf-8",
                )
            else:
                svg = Path(command[5]).read_text(encoding="utf-8")
                self.assertIn('translate(0.0000, 0.0000)', svg)
                self.assertNotIn('translate(0.0000, 0.00 00)', svg)
                Path(command[-1]).write_bytes(
                    b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR"
                    + struct.pack(">II", *png_size)
                )

        with tempfile.TemporaryDirectory() as directory, patch(
            "extract_visio_images.subprocess.run", side_effect=fake_run
        ):
            output = Path(directory) / "panel.png"
            convert_image(emf_header(), output, "converter", "ffmpeg")
            png_size = (90, 50)
            with self.assertRaisesRegex(ValueError, "Unexpected PNG size"):
                convert_image(emf_header(), output, "converter", "ffmpeg")


if __name__ == "__main__":
    unittest.main()
