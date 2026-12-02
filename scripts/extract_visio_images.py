#!/usr/bin/env python3
"""Extract the locally supplied Visio stencil's panel images for the MVP."""

import argparse
import json
import posixpath
import re
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
VISIO = "{http://schemas.microsoft.com/office/visio/2012/main}"
OFFICE_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PACKAGE_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
TARGETS = {
    "c9300-48p-front.png": "C9300-48P Front",
    "c9300-48p-rear.png": "C9300-48P Rear",
    "c9350-24t-front.png": "C9350-24T Front",
    "c9350-24t-rear.png": "C9350-48/24 U/P/T/HX/HXN/HM Rear",
}
BROKEN_TRANSLATE = "translate(0.0000, 0.00 00)"
FIXED_TRANSLATE = "translate(0.0000, 0.0000)"


def list_masters(archive):
    root = ET.fromstring(archive.read("visio/masters/masters.xml"))
    return [
        {"id": master.get("ID"), "name": master.get("NameU")}
        for master in root.findall(VISIO + "Master")
    ]


def definition_target(path):
    definition = json.loads(path.read_text(encoding="utf-8"))
    filename = definition["image"]["file"]
    master = definition["stencil"]["master"]
    stencil = definition["stencil"]["file"]
    validate_target(filename, master)
    if not isinstance(stencil, str) or not re.fullmatch(r"[^/\\]+\.vssx", stencil, re.IGNORECASE):
        raise ValueError("Stencil file must be a VSSX basename")
    return filename, master, stencil


def validate_target(filename, master):
    if not isinstance(filename, str) or not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*\.png", filename):
        raise ValueError("Output filename must be a lowercase PNG basename, without directories")
    if not isinstance(master, str) or not master.strip():
        raise ValueError("A nonempty Visio master name is required")


def default_targets(stencil_file):
    targets = dict(TARGETS)
    for path in sorted((ROOT / "data/port-guides").glob("*.json")):
        filename, master, stencil = definition_target(path)
        if stencil != stencil_file:
            continue
        if filename in targets and targets[filename] != master:
            raise ValueError(f"{path}: conflicting master for {filename}")
        targets[filename] = master
    return targets


def resolve_relationship(archive, source, relationship_id, expected_type):
    directory, filename = posixpath.split(source)
    rels_path = posixpath.join(directory, "_rels", filename + ".rels")
    root = ET.fromstring(archive.read(rels_path))
    matches = [
        item
        for item in root.findall(PACKAGE_REL + "Relationship")
        if item.get("Id") == relationship_id
    ]
    if len(matches) != 1:
        raise ValueError(f"{source}: relationship {relationship_id} was not unique")
    relationship = matches[0]
    if relationship.get("TargetMode") == "External":
        raise ValueError(f"{source}: external relationships are not supported")
    if not relationship.get("Type", "").endswith("/" + expected_type):
        raise ValueError(f"{source}: unexpected relationship type for {relationship_id}")
    target = relationship.get("Target")
    if not target:
        raise ValueError(f"{source}: relationship {relationship_id} has no target")
    path = posixpath.normpath(
        target.lstrip("/") if target.startswith("/") else posixpath.join(directory, target)
    )
    if not path.startswith("visio/"):
        raise ValueError(f"{source}: relationship target is outside the Visio package")
    return path


def master_contents(archive, master_name):
    masters_path = "visio/masters/masters.xml"
    root = ET.fromstring(archive.read(masters_path))
    masters = [
        master for master in root.findall(VISIO + "Master")
        if master.get("NameU") == master_name
    ]
    if len(masters) != 1:
        raise ValueError(f"Expected exactly one Visio master named {master_name!r}")
    relationship = masters[0].find(VISIO + "Rel")
    if relationship is None or not relationship.get(OFFICE_REL + "id"):
        raise ValueError(f"{master_name}: missing master relationship")
    master_path = resolve_relationship(
        archive, masters_path, relationship.get(OFFICE_REL + "id"), "master"
    )
    master_root = ET.fromstring(archive.read(master_path))
    return master_path, master_root


def find_emf(archive, master_name):
    master_path, master_root = master_contents(archive, master_name)
    foreign = [
        item
        for item in master_root.iter(VISIO + "ForeignData")
        if item.get("ForeignType") == "EnhMetaFile"
    ]
    if len(foreign) != 1:
        raise ValueError(f"{master_name}: expected exactly one embedded EMF image")
    image_rel = foreign[0].find(VISIO + "Rel")
    if image_rel is None or not image_rel.get(OFFICE_REL + "id"):
        raise ValueError(f"{master_name}: missing image relationship")
    image_path = resolve_relationship(
        archive, master_path, image_rel.get(OFFICE_REL + "id"), "image"
    )
    if not image_path.startswith("visio/media/") or not image_path.lower().endswith(".emf"):
        raise ValueError(f"{master_name}: unexpected image path {image_path}")
    return image_path, archive.read(image_path)


def emf_size(data):
    if len(data) < 88 or struct.unpack_from("<I", data)[0] != 1:
        raise ValueError("Invalid EMF header")
    left, top, right, bottom = struct.unpack_from("<4i", data, 8)
    width, height = right - left, bottom - top
    if not 0 < width <= 8192 or not 0 < height <= 8192:
        raise ValueError(f"Unexpected EMF image size: {width} x {height}")
    return width, height


def convert_image(data, output, converter, ffmpeg):
    width, height = emf_size(data)
    emf_path = output.with_suffix(".emf")
    svg_path = output.with_suffix(".svg")
    emf_path.write_bytes(data)
    subprocess.run(
        [converter, "-i", str(emf_path), "-o", str(svg_path), "-w", str(width), "-h", str(height)],
        check=True,
    )
    svg = svg_path.read_text(encoding="utf-8")
    # libemf2svg 1.8.1 emits this invalid transform for inverted Y coordinates.
    svg = svg.replace(BROKEN_TRANSLATE, FIXED_TRANSLATE)
    ET.fromstring(svg)
    svg_path.write_text(svg, encoding="utf-8")
    subprocess.run(
        [ffmpeg, "-v", "error", "-y", "-i", str(svg_path), "-frames:v", "1", str(output)],
        check=True,
    )
    with output.open("rb") as image:
        header = image.read(24)
    if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Unexpected PNG output for {output.name}")
    png_size = struct.unpack_from(">II", header, 16)
    # The same converter branch adds one pixel to both canvas dimensions.
    if png_size not in ((width, height), (width + 1, height + 1)):
        raise ValueError(f"Unexpected PNG size for {output.name}: {png_size}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--stencil",
        type=Path,
    )
    parser.add_argument("--converter", default="emf2svg-conv")
    parser.add_argument("--output", type=Path, default=ROOT / "public/visio-textures")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--list", action="store_true", help="List master names as JSON; no converter needed")
    selection.add_argument("--master", help="Extract one exact NameU from the stencil")
    selection.add_argument("--definition", type=Path, help="Extract the front image declared in a port-guide definition")
    parser.add_argument("--filename", help="Output PNG basename, required with --master")
    args = parser.parse_args()
    stencil_path = args.stencil or ROOT / "data/visio/Switches - Catalyst 9000.vssx"
    if bool(args.master) != bool(args.filename):
        parser.error("--master and --filename must be supplied together")
    if args.list:
        with ZipFile(stencil_path) as archive:
            print(json.dumps(list_masters(archive), ensure_ascii=False, indent=2))
        return
    if args.master:
        validate_target(args.filename, args.master)
        targets = {args.filename: args.master}
    elif args.definition:
        filename, master, stencil_file = definition_target(args.definition)
        stencil_path = args.stencil or ROOT / "data/visio" / stencil_file
        targets = {filename: master}
    else:
        targets = default_targets(stencil_path.name)
    converter = shutil.which(args.converter)
    local_converter = ROOT / ".tools/libemf2svg/build/emf2svg-conv"
    if converter is None and args.converter == "emf2svg-conv":
        converter = shutil.which(str(local_converter))
    ffmpeg = shutil.which("ffmpeg")
    if converter is None:
        parser.error("emf2svg-conv was not found; supply its path with --converter")
    if ffmpeg is None:
        parser.error("ffmpeg was not found")

    with tempfile.TemporaryDirectory(prefix="netexterior-visio-") as directory, ZipFile(
        stencil_path
    ) as archive:
        temporary = Path(directory)
        for filename, master_name in targets.items():
            image_path, data = find_emf(archive, master_name)
            convert_image(data, temporary / filename, converter, ffmpeg)
            print(f"{master_name}: {image_path} -> {filename}")
        args.output.mkdir(parents=True, exist_ok=True)
        for filename in targets:
            shutil.copyfile(temporary / filename, args.output / filename)
    print(f"Images written to {args.output}")


if __name__ == "__main__":
    main()
