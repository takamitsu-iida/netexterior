#!/usr/bin/env python3
"""Acquire Cisco stencils and prepare local, unreviewed catalog candidates."""

import argparse
import hashlib
import json
import math
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

from extract_visio_images import (
    ROOT, VISIO, convert_image, find_emf, list_masters, master_contents,
)

SEED = "https://www.cisco.com/c/en/us/products/visio-stencil-listing.html"
CATALOG = ROOT / "data/catalog.json"
WORK = ROOT / "data/visio-work"
MAX_DOWNLOAD = 256 * 1024 * 1024
MAX_MEMBER = 128 * 1024 * 1024
MAX_EXPANDED = 768 * 1024 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8", delete=False) as out:
        temporary = Path(out.name)
        try:
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.write("\n")
            out.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def cisco_url(url):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.hostname not in ("www.cisco.com", "cisco.com")
            or parsed.username or parsed.password or parsed.port not in (None, 443)):
        raise ValueError(f"Only public Cisco HTTPS URLs are supported: {url}")
    return url


class CiscoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        cisco_url(new_url)
        return super().redirect_request(request, fp, code, message, headers, new_url)


def download(url, output, limit):
    opener = urllib.request.build_opener(CiscoRedirect())
    request = urllib.request.Request(cisco_url(url))
    with opener.open(request, timeout=60) as response, output.open("wb") as target:
        size = 0
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise ValueError(f"Download exceeds {limit} bytes")
            target.write(chunk)
        return {"url": response.url, "lastModified": response.headers.get("Last-Modified"),
                "etag": response.headers.get("ETag"), "bytes": size}


class ListingParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.current = None

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.current = {"href": dict(attrs).get("href", ""), "text": ""}

    def handle_data(self, data):
        if self.current is not None:
            self.current["text"] += data

    def handle_endtag(self, tag):
        if tag == "a" and self.current is not None:
            self.links.append(self.current)
            self.current = None


def discover(html):
    parser = ListingParser()
    parser.feed(html)
    matches = {
        urljoin(SEED, link["href"]): link["text"].strip()
        for link in parser.links
        if re.search(r"Catalyst\s*9000", link["text"], re.I)
        and urlsplit(urljoin(SEED, link["href"])).path.lower().endswith(".zip")
    }
    if len(matches) != 1:
        raise ValueError(f"Expected one Catalyst 9000 ZIP link, found {len(matches)}; review the listing")
    url, label = next(iter(matches.items()))
    return {"url": cisco_url(url), "label": label}


def checked_members(archive):
    entries = archive.infolist()
    if len(entries) > 20000 or sum(item.file_size for item in entries) > MAX_EXPANDED:
        raise ValueError("Archive exceeds member count or expanded-size limit")
    seen = set()
    for item in entries:
        path = PurePosixPath(item.filename)
        if (path.is_absolute() or ".." in path.parts or "\\" in item.filename
                or ":" in item.filename or item.filename in seen):
            raise ValueError(f"Unsafe or duplicate archive member: {item.filename}")
        if item.file_size > MAX_MEMBER or item.flag_bits & 1:
            raise ValueError(f"Oversized or encrypted archive member: {item.filename}")
        if (item.external_attr >> 16) & 0o170000 == 0o120000:
            raise ValueError(f"Symlinks are not supported: {item.filename}")
        seen.add(item.filename)
    return entries


def source_path(filename):
    if not isinstance(filename, str) or not re.fullmatch(r"[^/\\:]+\.vssx", filename, re.I):
        raise ValueError("Stencil must be a VSSX basename")
    return ROOT / "data/visio" / filename


def master_metadata(archive, name):
    path, root = master_contents(archive, name)
    shape = root.find(f"{VISIO}Shapes/{VISIO}Shape")
    properties = {}
    dimensions = {}
    if shape is not None:
        for row in shape.findall(f"{VISIO}Section[@N='Property']/{VISIO}Row"):
            cell = row.find(f"{VISIO}Cell[@N='Value']")
            if cell is not None and cell.get("V"):
                properties[row.get("N")] = cell.get("V")
        for axis in ("Width", "Height"):
            cell = shape.find(f"{VISIO}Cell[@N='{axis}']")
            if cell is not None:
                try:
                    value = float(cell.get("V", ""))
                except ValueError:
                    continue
                if math.isfinite(value) and value > 0:
                    dimensions[axis.lower()] = round(value * 25.4, 4)
    return {
        "masterPath": path,
        "properties": properties,
        "drawingDimensionsMm": dimensions,
        "physicalDimensionsMm": None,
        "dimensionNote": "Visio shape dimensions, possibly including rack ears; not chassis dimensions. Depth is unknown.",
    }


def is_device_front(name):
    match = re.fullmatch(r"(C9\d{3}[a-z0-9]*(?:-[a-z0-9]+)*)\s+Front", name, re.I)
    if not match:
        return False
    component_codes = {"FAN", "NM", "LC", "SUP", "PWR", "PSU", "STACK"}
    return not any(part.upper() in component_codes for part in match.group(1).split("-")[1:])


def rear_master_candidates(front_name, master_names):
    model = re.sub(r"\s+Front$", "", front_name, flags=re.I)
    rears = [(name, re.sub(r"\s+Rear$", "", name, flags=re.I))
             for name in master_names if name.lower().endswith(" rear")]
    exact = [name for name, rear_model in rears if rear_model.casefold() == model.casefold()]
    if exact:
        return sorted(exact)
    candidates = []
    for name, rear_model in rears:
        # Only lowercase trailing x/xx denotes a shared model, not the X in a SKU.
        wildcard = re.fullmatch(r"(C9\d{3}[A-Za-z0-9]*)-(\d*)x+", rear_model)
        if wildcard and re.fullmatch(
            re.escape(wildcard[1] + "-" + wildcard[2]) + r"[A-Za-z0-9-]+", model, re.I
        ):
            candidates.append(name)
            continue
        group = re.fullmatch(r"(C9\d{3}[A-Za-z0-9]*)-(\d+(?:/\d+)*)\s+([A-Za-z0-9]+(?:/[A-Za-z0-9]+)*)", rear_model)
        if group and any(
            model.casefold() == f"{group[1]}-{count}{suffix}".casefold()
            for count in group[2].split("/") for suffix in group[3].split("/")
        ):
            candidates.append(name)
    return sorted(candidates)


def infer_rear_master(front_name, master_names, identifier):
    recipe_path = ROOT / f"data/rack-devices/{identifier}.json"
    if recipe_path.exists():
        stencil = read_json(recipe_path)["stencil"]
        if stencil["front"] == front_name and master_names.count(stencil["rear"]) == 1:
            return stencil["rear"]
    candidates = rear_master_candidates(front_name, master_names)
    return candidates[0] if len(candidates) == 1 else None


def inventory(stencils, previous, acquisition):
    if previous and previous.get("version") != 1:
        raise ValueError("Unsupported catalog version")
    old_entries = previous.get("entries", []) if previous else []
    old = {entry["key"]: entry for entry in old_entries}
    if len(old) != len(old_entries):
        raise ValueError("Duplicate catalog keys")
    entries = []
    for stencil in stencils:
        filename = stencil["file"]
        with ZipFile(source_path(filename)) as archive:
            checked_members(archive)
            master_names = [master["name"] for master in list_masters(archive)]
            if any(not isinstance(name, str) or not name.strip() for name in master_names):
                raise ValueError(f"{filename}: master has no name")
            for name in master_names:
                if not is_device_front(name):
                    continue
                key = f'{stencil["originalFile"]}::{name}'
                model = re.sub(r"\s+Front$", "", name, flags=re.I)
                identifier = re.sub(r"[^a-z0-9]+", "-", model.lower()).strip("-")
                prior = old.pop(key, {})
                metadata = master_metadata(archive, name)
                rear = prior.get("rearMaster")
                if rear is None:
                    rear = infer_rear_master(name, master_names, identifier)
                entries.append({
                    "key": key, "id": prior.get("id", identifier), "name": name,
                    "kind": "front",
                    "available": True,
                    "include": prior.get("include", {
                        "rack": (ROOT / f"data/rack-devices/{identifier}.json").exists(),
                        "ports": (ROOT / f"data/port-guides/{identifier}.json").exists(),
                    }),
                    "rearMaster": rear,
                    "stencil": {"file": filename, "master": name, "sha256": stencil["sha256"]},
                    "metadata": metadata,
                })
    for entry in old.values():
        if is_device_front(entry["name"]):
            entries.append({**entry, "available": False})
    if len({entry["key"] for entry in entries}) != len(entries):
        raise ValueError("Duplicate master identities across stencils; inventory not updated")
    return {"version": 1, "acquisition": acquisition, "entries": sorted(entries, key=lambda e: e["key"])}


def acquire():
    with tempfile.TemporaryDirectory(prefix="netexterior-acquire-") as directory:
        temporary = Path(directory)
        listing = temporary / "listing.html"
        download(SEED, listing, 4 * 1024 * 1024)
        discovered = discover(listing.read_text(encoding="utf-8"))
        print(f'Downloading {discovered["url"]}', file=sys.stderr)
        bundle = temporary / "catalyst9000.zip"
        response = download(discovered["url"], bundle, MAX_DOWNLOAD)
        zip_hash = digest(bundle.read_bytes())
        cache = ROOT / "data/visio/downloads" / zip_hash
        stencils = []
        with ZipFile(bundle) as archive:
            for item in checked_members(archive):
                if not item.is_dir() and item.filename.lower().endswith(".vssx"):
                    data = archive.read(item)
                    sha = digest(data)
                    original = PurePosixPath(item.filename).name
                    filename = f"{sha[:16]}-{original}"
                    target = source_path(filename)
                    if target.exists() and digest(target.read_bytes()) != sha:
                        raise ValueError(f"Immutable stencil collision: {filename}")
                    if not target.exists():
                        target.parent.mkdir(parents=True, exist_ok=True)
                        target.write_bytes(data)
                    if any(s["file"] == filename for s in stencils):
                        raise ValueError(f"Duplicate VSSX in download: {original}")
                    stencils.append({"file": filename, "originalFile": original, "sha256": sha})
        if not stencils:
            raise ValueError("Download contains no VSSX files; legacy VSS is not supported")
        cache.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(bundle, cache / "catalyst9000.zip")
        shutil.copyfile(listing, cache / "listing.html")
        acquisition = {
            "seedUrl": SEED, "listingSha256": digest(listing.read_bytes()),
            "download": {**discovered, **response, "sha256": zip_hash},
            "retrievedAt": datetime.now(timezone.utc).isoformat(),
            "stencils": stencils,
        }
        previous = read_json(CATALOG) if CATALOG.exists() else None
        result = inventory(stencils, previous, acquisition)
        write_json(CATALOG, result)
        print(json.dumps({"catalog": str(CATALOG), "deviceEntries": len(result["entries"]),
                          "downloadSha256": zip_hash}, indent=2))


def selected_entries(catalog):
    if catalog.get("version") != 1:
        raise ValueError("Unsupported catalog version")
    selected = []
    ids = set()
    for entry in catalog["entries"]:
        flags = entry["include"]
        if set(flags) != {"rack", "ports"} or any(type(v) is not bool for v in flags.values()):
            raise ValueError(f'{entry["key"]}: include.rack/ports must be booleans')
        if not any(flags.values()):
            continue
        if not entry["available"] or entry["kind"] != "front":
            raise ValueError(f'{entry["key"]}: select an available front master')
        identifier = entry["id"]
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", identifier) or identifier in ids:
            raise ValueError(f"Invalid or duplicate selected id: {identifier}")
        ids.add(identifier)
        selected.append(entry)
    return selected


def socket_candidates(path, width, height):
    decoded = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        check=True, capture_output=True,
    ).stdout
    if len(decoded) != width * height * 3:
        raise ValueError("Unexpected decoded image size")
    rectangles = []
    active = {}
    for y in range(height + 1):
        spans = set()
        start = None
        for x in range(width + 1):
            offset = (y * width + x) * 3
            dark = y < height and x < width and max(decoded[offset:offset + 3]) < 48
            if dark and start is None:
                start = x
            if not dark and start is not None:
                if 20 <= x - start <= 100:
                    spans.add((start, x - start))
                start = None
        for span in active.keys() - spans:
            top = active[span]
            if 12 <= y - top <= 100:
                rectangles.append({"x": span[0], "y": top, "width": span[1], "height": y - top})
        active = {span: active.get(span, y) for span in spans}
    return sorted(rectangles, key=lambda box: (box["y"], box["x"]))


def grid_candidate(boxes):
    rows = {}
    for box in boxes:
        rows.setdefault(box["y"], []).append(box)
    if not rows:
        return None
    columns = [box["x"] for box in next(iter(rows.values()))]
    if any([box["x"] for box in row] != columns for row in rows.values()):
        return None
    if any(max(box[axis] for box in boxes) - min(box[axis] for box in boxes) > 2
           for axis in ("width", "height")):
        return None
    return {
        "columnX": columns,
        "rows": [{"y": y, "portNumbers": [None] * len(columns)} for y in sorted(rows)],
        "width": min(box["width"] for box in boxes),
        "height": min(box["height"] for box in boxes),
    }


def svg_text_candidates(root):
    labels = []

    def visit(node, transforms):
        if "transform" in node.attrib:
            transforms = [*transforms, node.attrib["transform"]]
        if node.tag == "{http://www.w3.org/2000/svg}text":
            labels.append({"text": "".join(node.itertext()).strip(), "attributes": node.attrib,
                           "ancestorTransforms": transforms})
        for child in node:
            visit(child, transforms)

    visit(root, [])
    return labels


def draft_recipes(entry, candidate):
    identifier = entry["id"]
    front = candidate["images"]["front"]
    image = {key: front[key] for key in ("file", "width", "height", "sha256")}
    folder = WORK / identifier
    if entry["include"]["ports"] and not (ROOT / f"data/port-guides/{identifier}.json").exists():
        path = folder / "ports.recipe.json"
        if not path.exists():
            layout = grid_candidate(candidate["socketCandidates"])
            write_json(path, {
                "version": 2, "id": identifier, "model": re.sub(r"\s+Front$", "", entry["name"], flags=re.I),
                "stencil": entry["stencil"],
                "image": image,
                "portCount": len(candidate["socketCandidates"]) if layout else None,
                "naming": {"type": None, "alias": None, "slot": None, "memberMax": None},
                "layout": layout,
                "evidence": {"status": "needs-review", "note": "", "sources": []},
            })
    if entry["include"]["rack"] and not (ROOT / f"data/rack-devices/{identifier}.json").exists():
        path = folder / "rack.recipe.json"
        if not path.exists():
            write_json(path, {
                "version": 1,
                "device": {
                    "id": identifier, "model": re.sub(r"\s+Front$", "", entry["name"], flags=re.I),
                    "ports": None, "uHeight": None,
                    "dimensionsMm": {"width": None, "height": None, "depth": None},
                    "panelWidthMm": None, "clearanceMm": {"frontCable": None, "rearPowerCable": None},
                    "weightKg": None, "referencePowerW": None, "powerCondition": "",
                    "depthCondition": "", "appearanceNote": "", "sourceUrl": "",
                },
                "stencil": {"file": entry["stencil"]["file"], "sha256": entry["stencil"]["sha256"],
                            "front": entry["name"], "rear": entry["rearMaster"]},
                "images": {view: {key: identity[key] for key in ("file", "width", "height", "sha256")}
                           for view, identity in candidate["images"].items()},
                "review": {"status": "needs-review", "note": ""},
            })


def prepare():
    original_catalog = CATALOG.read_bytes()
    catalog = json.loads(original_catalog)
    catalog_changed = False
    selected = selected_entries(catalog)
    converter = shutil.which("emf2svg-conv") or shutil.which(str(ROOT / ".tools/libemf2svg/build/emf2svg-conv"))
    ffmpeg = shutil.which("ffmpeg")
    if selected and (not converter or not ffmpeg):
        raise ValueError("emf2svg-conv and ffmpeg are required")
    results = []
    for entry in selected:
        identifier = entry["id"]
        stencil = source_path(entry["stencil"]["file"])
        if digest(stencil.read_bytes()) != entry["stencil"]["sha256"]:
            raise ValueError(f"{identifier}: stencil changed; run sync and review again")
        with tempfile.TemporaryDirectory(prefix="netexterior-prepare-") as directory, ZipFile(stencil) as archive:
            checked_members(archive)
            targets = {"front": entry["name"]}
            if entry["include"]["rack"]:
                master_names = [master["name"] for master in list_masters(archive)]
                if entry.get("rearMaster") is None:
                    rear = infer_rear_master(entry["name"], master_names, identifier)
                    if rear is None:
                        candidates = rear_master_candidates(entry["name"], master_names)
                        detail = " | ".join(candidates) if candidates else "no matching rear master"
                        raise ValueError(f"{identifier}: cannot determine rearMaster uniquely ({detail}); specify it once in the catalog")
                    entry["rearMaster"] = rear
                    catalog_changed = True
                    print(f"{identifier}: rearMaster automatically set to {rear}", file=sys.stderr)
                if master_names.count(entry["rearMaster"]) != 1:
                    raise ValueError(f"{identifier}: configured rearMaster {entry['rearMaster']!r} is missing or duplicated; review it instead of replacing it automatically")
                targets["rear"] = entry["rearMaster"]
            images = {}
            for view, master in targets.items():
                image_path, data = find_emf(archive, master)
                output = Path(directory) / f"{identifier}-{view}.png"
                convert_image(data, output, converter, ffmpeg)
                png = output.read_bytes()
                width, height = struct.unpack_from(">II", png, 16)
                images[view] = {
                    "file": output.name, "width": width, "height": height, "sha256": digest(png),
                    "master": master, "mediaPath": image_path, "emfSha256": digest(data),
                }
            front = images["front"]
            svg = ET.parse(Path(directory) / f"{identifier}-front.svg")
            labels = svg_text_candidates(svg.getroot())
            candidate = {
                "id": identifier, "stencil": entry["stencil"], "images": images,
                "metadata": entry["metadata"],
                "socketCandidates": socket_candidates(Path(directory) / front["file"], front["width"], front["height"])
                if entry["include"]["ports"] else [],
                "textCandidates": labels,
                "reviewRequired": [
                    "Socket rectangles and SVG-local text positions are candidates, not port numbering.",
                    "Confirm port numbers, interface type/slot/member limits with official documentation.",
                    "Confirm chassis width/height/depth, weight and power separately; drawing dimensions are not physical dimensions.",
                ],
            }
            destination = WORK / identifier
            destination.mkdir(parents=True, exist_ok=True)
            for path in Path(directory).iterdir():
                shutil.copyfile(path, destination / path.name)
            write_json(destination / "candidate.json", candidate)
            draft_recipes(entry, candidate)
            results.append(candidate)
            print(f"{identifier}: prepared {len(images)} images, {len(candidate['socketCandidates'])} socket candidates", file=sys.stderr)
    if CATALOG.read_bytes() != original_catalog:
        raise ValueError("Catalog changed during preparation; no catalog settings or prepared index were updated. Retry prepare.")
    if catalog_changed:
        write_json(CATALOG, catalog)
    write_json(WORK / "prepared.json", {"version": 1, "catalogSha256": digest(CATALOG.read_bytes()), "models": results})
    print(json.dumps({"prepared": [entry["id"] for entry in results], "directory": str(WORK)}, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["sync", "prepare", "specs"])
    parser.add_argument("--model", help="Limit official-spec extraction to one selected model id")
    args = parser.parse_args()
    if args.command == "sync":
        if args.model:
            parser.error("--model is only valid with specs")
        acquire()
    elif args.command == "prepare":
        if args.model:
            parser.error("--model is only valid with specs")
        prepare()
    else:
        from official_specs import prepare_official_specs
        prepare_official_specs(requested_model=args.model)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, KeyError, BadZipFile, ET.ParseError, subprocess.CalledProcessError) as error:
        print(f"Catalog error: {error}", file=sys.stderr)
        sys.exit(1)
