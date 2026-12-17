"""Create and open the local snapshot library."""
import sqlite3
if __package__:
    from .views import schema
else:
    from views import schema

def connect(home):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    conn = sqlite3.connect(home / "history.sqlite")
    conn.execute("CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, captured TEXT, payload TEXT)")
    conn.execute("CREATE INDEX IF NOT EXISTS snapshot_dates ON snapshots(captured)")
    conn.execute("CREATE TABLE IF NOT EXISTS catalog (id TEXT PRIMARY KEY, summary BLOB NOT NULL)")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS forget_summary AFTER DELETE ON snapshots
                    BEGIN DELETE FROM catalog WHERE id = OLD.id; END""")
    conn.execute("CREATE TABLE IF NOT EXISTS labels (id TEXT PRIMARY KEY, label TEXT)")
    conn.execute("CREATE TABLE IF NOT EXISTS saved_views (source TEXT PRIMARY KEY, views TEXT)")
    schema(conn)
    return conn
