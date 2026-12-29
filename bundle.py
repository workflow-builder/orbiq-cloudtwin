"""Reproducible release with an explicit allowlist. Never traverse user data."""
import base64
import hashlib
import json
from pathlib import Path
from build_proxy import add_proxy
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

# Deterministic project metadata. No machine, user, Git or cloud session data.
version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
origin = {
    "project": "5faf8d1b-e4c5-42d0-9610-096a2c8a0d1c",
    "publisher": "ORBIQ Lab",
    "repository": "https://github.com/workflow-builder/orbiq-cloudtwin",
    "version": version,
    "sha256": {},
}

with ZipFile("dist/orbiq-cloudtwin.pyz", "w") as archive:
    for name, path in {
        "__main__.py": "nm/__main__.py", "providers.py": "nm/providers.py", "reports.py": "nm/reports.py", "library.py":"nm/library.py",
        "organization.py":"nm/organization.py",
        "machine.py": "nm/machine.py", "machine_events.py": "nm/machine_events.py",
        "machine_windows.py": "nm/machine_windows.py",
        **{f"{m}.py":f"nm/{m}.py" for m in ("server","store","history","azure","collect","scope","tables","details","presets","export_xlsx","diff","azure_http","analyze","queries","deepscan","assessment","activity","scoring","policies","networks","facts","graph","views","cloudnet")},
        "assets/scoring.json":"config/scoring.json",
        "assets/network-drift.json":"config/network-drift.json",
        "assets/presets.json":"config/presets.json",
        "assets/selection.json":"config/selection.json",
        "assets/review-drift.json":"config/review-drift.json",
        "assets/__init__.py": None, "assets/index.html": "web/index.html",
        "assets/app.js": "web/app.js", "assets/app.css": "web/app.css",
        "assets/favicon.svg":"web/favicon.svg", "assets/demo.json": "config/demo.json",
        "LICENSE": "LICENSE", "THIRD-PARTY-NOTICES.md": "THIRD-PARTY-NOTICES.md",
        "NOTICE.txt": "dist/NOTICE.txt"
    }.items():
        raw = Path(path).read_bytes() if path else b""
        archive.writestr(ZipInfo(name), raw, ZIP_DEFLATED)
        if path and name.endswith((".py", ".js", ".css", ".html")):
            origin["sha256"][name] = hashlib.sha256(raw).hexdigest()
    archive.writestr(ZipInfo("ORIGIN.json"), json.dumps(origin, sort_keys=True, indent=2) + "\n", ZIP_DEFLATED)

    add_proxy(archive)

# A pure-Python wheel for pipx. Package the same assets as the zip application.
meta = f"orbiq_cloudtwin-{version}.dist-info/"
with ZipFile(f"dist/orbiq_cloudtwin-{version}-py3-none-any.whl", "w") as wheel:
    records = []

    def add(name, data):
        raw = data if isinstance(data, bytes) else data.encode()
        digest = base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).rstrip(b"=").decode()
        records.append(f"{name},sha256={digest},{len(raw)}")
        wheel.writestr(ZipInfo(name), raw, ZIP_DEFLATED)

    add(meta+"LICENSE", Path("LICENSE").read_bytes())
    add(meta+"WHEEL", "Wheel-Version: 1.0\nGenerator: orbiq\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
    add(meta+"METADATA", f"Metadata-Version: 2.1\nName: orbiq-cloudtwin\nVersion: {version}\nLicense: MIT\nRequires-Python: >=3.10\nRequires-Dist: urllib3==2.8.1\n")
    add(meta+"entry_points.txt", "[console_scripts]\norbiq-cloudtwin = orbiq_cloudtwin.__main__:entry\n")
    add("orbiq_cloudtwin/__init__.py", "")
    with ZipFile("dist/orbiq-cloudtwin.pyz") as app:
        for name in app.namelist():
            if not name.startswith(("urllib3/", "licenses/urllib3-")):
                add("orbiq_cloudtwin/"+name,app.read(name))
    wheel.writestr(ZipInfo(meta+"RECORD"), "\n".join([*records,meta+"RECORD,,",""]))
