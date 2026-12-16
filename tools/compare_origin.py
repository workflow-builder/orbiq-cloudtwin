"""Compare a file or ZIP with a trusted CloudTwin release without executing either."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, is_zipfile

ROOT = Path(__file__).resolve().parents[1]


def compare(reference, candidate):
    with ZipFile(reference) as app:
        origin = json.loads(app.read("ORIGIN.json"))
        known = {}
        sizes = set()
        for name, digest in origin["sha256"].items():
            raw = app.read(name)
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError("Reference does not match its manifest.")
            known[digest] = name
            sizes.add(len(raw))

    # Ignore names and any claimed provenance in the candidate. Read only
    # potential matches, with a budget for repeated compressed entries.
    matches = set()
    def check(raw):
        name = known.get(hashlib.sha256(raw).hexdigest())
        if name:
            matches.add(name)

    if is_zipfile(candidate):
        budget = 64 * 1024 * 1024
        with ZipFile(candidate) as archive:
            for entry in archive.infolist():
                if entry.file_size in sizes and not entry.is_dir():
                    budget -= entry.file_size
                    if budget < 0:
                        raise ValueError("Too many candidate files. Compare individual files instead.")
                    check(archive.read(entry))
    elif candidate.stat().st_size in sizes:
        check(candidate.read_bytes())
    return origin["version"], sorted(matches)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--reference", type=Path, default=ROOT / "dist/orbiq-cloudtwin.pyz")
    args = parser.parse_args()
    version, matches = compare(args.reference, args.candidate)
    print(f"{len(matches)} exact file matches with CloudTwin {version}")
    for name in matches:
        print(name)
