"""Pin and verify the pure-Python proxy transport at build time."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

URL = "https://files.pythonhosted.org/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl"
DIGEST = "12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435"


def add_proxy(archive):
    cache = Path("dist") / URL.split("/")[-1]
    if cache.exists():
        data = cache.read_bytes()
    else:
        with urlopen(URL, timeout=45) as response:
            data = response.read()
    if sha256(data).hexdigest() != DIGEST:
        raise ValueError("Invalid urllib3 checksum. Clear the build cache and retry.")
    if not cache.exists():
        cache.write_bytes(data)
    with ZipFile(BytesIO(data)) as wheel:
        for name in sorted(wheel.namelist()):
            if name.startswith("urllib3/") and name.endswith(".py"):
                archive.writestr(ZipInfo(name), wheel.read(name), ZIP_DEFLATED)
        license_text = wheel.read("urllib3-2.8.1.dist-info/licenses/LICENSE.txt")
        archive.writestr(ZipInfo("licenses/urllib3-LICENSE.txt"), license_text, ZIP_DEFLATED)
