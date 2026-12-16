#!/usr/bin/env python3
"""Start ORBIQ CloudTwin from a source checkout."""
import sys
from pathlib import Path

# Source builds reuse the proxy transport bundled by npm run build.
sys.path.append(str(Path(__file__).resolve().parent / "dist" / "orbiq-cloudtwin.pyz"))
from nm.__main__ import entry

if __name__ == "__main__":
    entry()
