import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "cli"))
import providers


class Providers(unittest.TestCase):
    @patch("providers.run")
    def test_azure(self, run):
        run.side_effect = ["/subscriptions/sub/resourceGroups/test",
                           [{"name":"orders","type":"app","id":"one","region":"west"}]]
        account, rows = providers.inventory("azure","sub","test","default")
        self.assertEqual(account,"sub")
        self.assertEqual(rows[0]["state"],"Unreported")

    @patch("providers.run")
    def test_aws(self, run):
        run.side_effect = ["arn:aws:cloudformation:us-west-2:123:stack/group/test",
                           [{"id":"x","type":"storage","name":"example"}]]
        account, rows = providers.inventory("aws","us-west-2","group","test")
        self.assertEqual(account,"123.us-west-2")
        self.assertEqual(rows[0]["region"],"us-west-2")

    @patch("providers.run")
    def test_gcp(self, run):
        run.return_value = [{"id":1,"name":"example","status":"RUNNING","metadata":"excluded"}]
        _, rows = providers.inventory("gcp","project","zone","default")
        self.assertNotIn("metadata",rows[0])
        run.return_value *= 2
        with self.assertRaises(ValueError):
            providers.inventory("gcp","project","zone","default")

    def test_scope(self):
        with self.assertRaises(ValueError):
            providers.inventory("azure","--invalid","group","default")


class Offline(unittest.TestCase):
    def test_summary(self):
        import tempfile
        import sqlite3
        from reports import read_summary
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.sqlite"
            conn = sqlite3.connect(path)
            conn.execute("CREATE TABLE meta (k TEXT,v TEXT)")
            conn.executemany("INSERT INTO meta VALUES(?,?)", [
                ("analyzed","true"), ("collected_at",'"2026-12-15T10:00:00Z"'),
                ("counts",'{"subscriptions":3,"other":5}'), ("private","not-json")])
            conn.commit()
            conn.close()
            stamp, rows = read_summary(path)
            self.assertEqual(stamp,"2026-12-15T10:00:00.000Z")
            self.assertEqual([r["state"] for r in rows],["3"])

    def test_inventory_projection(self):
        import tempfile
        import sqlite3
        from reports import read_inventory
        from library import edit,library
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.sqlite"
            with sqlite3.connect(path) as conn:
                conn.execute("CREATE TABLE meta(k,v)")
                conn.executemany("INSERT INTO meta VALUES(?,?)", [
                    ("analyzed","true"), ("collected_at",'"2026-12-15T10:00:00Z"'),
                    ("counts",'{"subscriptions":1}')])
                conn.execute("CREATE TABLE subs(sub,name,mg_path,env,region)")
                conn.execute("INSERT INTO subs VALUES('company','Engineering','Root / Lab','dev','West')")
                conn.execute("CREATE TABLE vnets(id,name,sub,location,role,prefixes)")
                conn.execute("INSERT INTO vnets VALUES('resource','Demo','company','West','shared','OMITTED')")
            conn.close()
            data=path.read_bytes()
            _,rows,missing=read_inventory(path)
            self.assertEqual(rows[1]["subscription"],"Engineering")
            self.assertEqual(rows[1]["management"],"Root / Lab")
            self.assertNotIn("OMITTED",str(rows))
            self.assertIn("Gateway",missing)
            self.assertEqual(data,path.read_bytes())
            conn=sqlite3.connect(":memory:")
            conn.executescript("""CREATE TABLE labels(id PRIMARY KEY,label);CREATE TABLE saved_views(source,views);
                CREATE TABLE snapshots (id,payload); INSERT INTO snapshots VALUES ('a','{}'),('b','{}');""")
            with conn:
                edit(conn,dict(action="label",id="a",label="Keep"))
            with self.assertRaises(ValueError),conn:
                edit(conn,dict(action="prune",ids=["b","a"]))
            self.assertEqual(conn.execute("SELECT count(*) FROM snapshots").fetchone()[0],2)
            with conn:
                edit(conn,dict(action="prune",ids=["b"]))
            self.assertEqual(library(conn)["labels"],{"a":"Keep"})
            conn.close()


class ProjectCoverage(unittest.TestCase):
    def test_project_no_compute(self):
        def fixture(provider, args):
            if args[0] == "run":
                return [{"metadata":{"uid":"1","name":"app","labels":{"cloud.googleapis.com/location":"west"}},
                         "status":{"conditions":[{"type":"Ready","status":"True"}]},"spec":{"secret":"omitted"}}]
            if args[0] == "sql":
                raise providers.ReadError("Permission denied")
            if args[0] == "storage":
                return [{"name":"example","location":"EU","objects":"omitted"}]
            return []
        with patch("providers.run",side_effect=fixture):
            rows,checks=providers.project_inventory("example")
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[0]["state"],"Ready")
        self.assertEqual(rows[0]["region"],"west")
        self.assertNotIn("omitted",str(rows))
        self.assertEqual(checks[0]["count"],0)
        self.assertEqual(checks[2]["error"],"Permission denied")

    @patch("providers.run",side_effect=providers.ReadError("API disabled"))
    def test_no_access(self,run):
        rows,checks=providers.project_inventory("example")
        self.assertFalse(rows)
        self.assertTrue(all("error" in c for c in checks))
