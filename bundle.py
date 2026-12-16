"""Reproducible release with an explicit allowlist. Never traverse user data."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

with ZipFile("dist/orbiq-cloudtwin.pyz", "w") as archive:
    for name, path in {
        "__main__.py": "nm/__main__.py", "providers.py": "nm/providers.py", "reports.py": "nm/reports.py", "library.py":"nm/library.py",
        "organization.py":"nm/organization.py",
        **{f"{m}.py":f"nm/{m}.py" for m in ("azure_http","analyze","queries","deepscan","assessment","activity","scoring","policies","networks")},
        "assets/scoring.json":"config/scoring.json",
        "assets/__init__.py": None, "assets/index.html": "web/index.html",
        "assets/app.js": "web/app.js", "assets/app.css": "web/app.css",
        "assets/favicon.svg":"web/favicon.svg", "assets/demo.json": "config/demo.json",
        "LICENSE": "LICENSE", "THIRD-PARTY-NOTICES.md": "THIRD-PARTY-NOTICES.md",
        "NOTICE.txt": "dist/NOTICE.txt"
    }.items():
        archive.writestr(ZipInfo(name), Path(path).read_bytes() if path else b"", ZIP_DEFLATED)

# A pure-Python wheel for pipx. Package the same assets as the zip application.
import base64
import hashlib

meta = "orbiq_cloudtwin-0.11.0.dist-info/"
with ZipFile("dist/orbiq_cloudtwin-0.11.0-py3-none-any.whl", "w") as wheel:
    records = []

    def add(name, data):
        raw = data if isinstance(data, bytes) else data.encode()
        digest = base64.urlsafe_b64encode(hashlib.sha256(raw).digest()).rstrip(b"=").decode()
        records.append(f"{name},sha256={digest},{len(raw)}")
        wheel.writestr(ZipInfo(name), raw, ZIP_DEFLATED)

    add(meta+"LICENSE", Path("LICENSE").read_bytes())
    add(meta+"WHEEL", "Wheel-Version: 1.0\nGenerator: orbiq\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
    add(meta+"METADATA", "Metadata-Version: 2.1\nName: orbiq-cloudtwin\nVersion: 0.11.0\nLicense: MIT\nRequires-Python: >=3.10\n")
    add(meta+"entry_points.txt", "[console_scripts]\norbiq-cloudtwin = orbiq_cloudtwin.__main__:entry\n")
    add("orbiq_cloudtwin/__init__.py", "")
    with ZipFile("dist/orbiq-cloudtwin.pyz") as app:
        for name in app.namelist():
            add("orbiq_cloudtwin/"+name,app.read(name))
    wheel.writestr(ZipInfo(meta+"RECORD"), "\n".join([*records,meta+"RECORD,,",""]))
