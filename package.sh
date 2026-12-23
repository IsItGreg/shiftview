#!/bin/sh
# Rebuild the store upload from an explicit file list. Never zip the working tree.
set -eu
cd "$(dirname "$0")"
python3 - <<'PY'
import hashlib
import io
import json
import re
import struct
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

manifest = json.loads(Path("manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]
if not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){0,3}", version):
    raise SystemExit("Invalid extension version")
parts = [int(part) for part in version.split(".")]
if max(parts) > 65535 or not any(parts):
    raise SystemExit("Extension version out of range")
if manifest["manifest_version"] != 3 or not 0 < len(manifest["description"]) <= 132:
    raise SystemExit("Check the manifest version and description")

names = ["manifest.json", "background.js", "shared.js", "rules.js", "content.js",
         "preview.html", "preview.js", "popup.html", "popup.css", "popup.js", "LICENSE"]
icons = {str(n): f"icons/icon{n}.png" for n in (16, 32, 48, 128)}
if manifest["icons"] != icons or manifest["action"]["default_icon"] != icons:
    raise SystemExit("Review the icon list in the manifest and package script")
for size, name in icons.items():
    header = Path(name).read_bytes()[:24]
    if header[:8] != b"\x89PNG\r\n\x1a\n" or struct.unpack(">II", header[16:24]) != (int(size), int(size)):
        raise SystemExit(f"Wrong PNG size or format for {name}")
    names.append(name)

# Fixed dates and file modes keep builds reproducible across checkouts.
data = io.BytesIO()
with ZipFile(data, "w") as archive:
    for name in names:
        path = Path(name)
        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(Path.cwd()):
            raise SystemExit(f"Missing or non-local package file: {name}")
        info = ZipInfo(name)
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
with ZipFile(data) as archive:
    if archive.testzip() is not None or archive.namelist() != names:
        raise SystemExit("Package verification failed")

out = Path("dist") / f"shiftview-{version}.zip"
out.parent.mkdir(exist_ok=True)
out.write_bytes(data.getvalue())
print(f"Packaged {out} ({len(names)} files)")
print("SHA-256", hashlib.sha256(data.getvalue()).hexdigest())
PY
