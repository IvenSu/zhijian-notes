"""Verify all build inputs before extracting or executing them."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ROOT / "scripts" / "dependencies"


def verify(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError(f"SHA-256 校验失败，请检查依赖来源：{path.name}")


def prepare(fetch=False):
    records = json.loads((ROOT / "dependencies.json").read_text(encoding="utf-8"))
    packages = {}
    for key, record in records.items():
        name = record["file"]
        if Path(name).name != name or not record["url"].startswith("https://"):
            raise ValueError(name)
        path = PACKAGES / name
        if path.is_file():
            verify(path, record["sha256"])
        elif fetch:
            PACKAGES.mkdir(parents=True, exist_ok=True)
            print(f"Downloading {name}", flush=True)
            with TemporaryDirectory(dir=PACKAGES) as temp:
                download = Path(temp) / name
                with urlopen(record["url"], timeout=120) as response, download.open("xb") as out:
                    for block in iter(lambda: response.read(1024 * 1024), b""):
                        out.write(block)
                verify(download, record["sha256"])
                download.rename(path)
        else:
            raise FileNotFoundError(f"缺少 {name}，可运行 pwsh -File ./build.ps1 -FetchDependencies")
        packages[key] = path
    return packages
