"""Offline attribution tests against the portable build and installed wheel contents."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from tools.compare_origin import compare

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "dist/orbiq-cloudtwin.pyz"


@unittest.skipUnless(APP.exists(), "Run npm run build to check packaged attribution.")
class Origin(unittest.TestCase):
    def test_build(self):
        version = json.loads((ROOT / "package.json").read_bytes())["version"]
        with ZipFile(APP) as app, ZipFile(ROOT / f"dist/orbiq_cloudtwin-{version}-py3-none-any.whl") as wheel:
            origin = json.loads(app.read("ORIGIN.json"))
            self.assertEqual(origin["version"], version)
            self.assertEqual(origin["publisher"], "ORBIQ Lab")
            self.assertEqual(wheel.read("orbiq_cloudtwin/ORIGIN.json"), app.read("ORIGIN.json"))
            for name in ("__main__.py", "azure_http.py", "assets/app.js"):
                self.assertIn(origin["project"].encode(), app.read(name))
            for name, digest in origin["sha256"].items():
                self.assertEqual(hashlib.sha256(wheel.read("orbiq_cloudtwin/"+name)).hexdigest(), digest)

    def test_renamed_code_and_forged_manifest(self):
        with TemporaryDirectory() as directory, ZipFile(APP) as app:
            candidate = Path(directory) / "other.zip"
            with ZipFile(candidate, "w") as archive:
                archive.writestr("copied/module.py", app.read("azure_http.py"))
                archive.writestr("ORIGIN.json", app.read("ORIGIN.json"))
                archive.writestr("providers.py", b"unrelated")
            self.assertEqual(compare(APP, candidate)[1], ["azure_http.py"])
            file = Path(directory) / "renamed"
            file.write_bytes(app.read("providers.py"))
            self.assertEqual(compare(APP, file)[1], ["providers.py"])
            file.write_bytes(b"!" + file.read_bytes()[1:])
            self.assertEqual(compare(APP, file)[1], [])
