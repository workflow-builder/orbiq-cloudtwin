import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from nm import __main__ as cli


class Connections(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        patcher = patch.object(cli, "HOME", Path(home.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.rows = [dict(id=i, name=i, region="West", type="Example", state="Ready") for i in ("a", "b")]

    def test_link_copy_preserves_original(self):
        original = cli.save("azure", "example", "sample", self.rows)
        links = [dict(source="a", target="b", kind="attachment")]
        cli.save("azure", "example", "sample", self.rows, original["capturedAt"], connections=links)
        new, old = cli.history()
        self.assertEqual(old, original)
        self.assertEqual(new["connections"], links)
        self.assertNotEqual(old["id"], new["id"])

    def test_reject_invalid_links(self):
        valid = dict(source="a", target="b", kind="peering")
        for bad in ([dict(valid, target="missing")], [dict(valid, source="b")],
                    [valid, valid], [dict(valid, token="extra")], [dict(valid, kind="other")]):
            with self.assertRaises(ValueError):
                cli.save("azure", "example", "sample", self.rows, connections=bad)
        self.assertEqual(cli.history(), [])
