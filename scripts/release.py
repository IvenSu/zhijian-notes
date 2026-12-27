"""Create an isolated GitHub tree and Windows release from named source inputs."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from xml.etree import ElementTree
import zipfile

ROOT = Path(__file__).resolve().parents[1]
EXE = "知简笔记.exe"
SKILL = "skills/zhijian-notes/SKILL.md"
LIBRARIES = """
AntDesignIcons DiffMatchPatch Entities Go GoText GopherJS Highlight Json KaTeX LLVM
Linkify Lute MarkdownIt Mdurl Mermaid MermaidDependencies Mhchem Miniz Punycode
Unicode Vditor WebView2 WebView2Notice MinGW-COPYING MinGW-COPYING.MinGW-w64
MinGW-COPYING.MinGW-w64-runtime MinGW-COPYING.winpthreads MinGW-COPYING.winstorecompat
""".split()
LEGAL = ["LICENSE", "AUTHORS.md", "THIRD_PARTY_NOTICES.md"] + [
    f"licenses/{name}.txt" for name in LIBRARIES
]
SHARED = LEGAL + ["CHANGELOG.md", "mcp-setup.md", SKILL, "SECURITY.md"]
SOURCES = """
app.manifest code-math.js dependencies.py diagrams.js export.js find-worker.js find.js
folders.js html-preview.js index.html list-editing.js main.cpp mcp_server.cpp mcp_server.hpp
notebook.cpp notebook.hpp notes.js outline.js platform.cpp platform.hpp positions.js
prepare_assets.py preview.html settings.js sidebar.js tables.js text-format.js trash.js
ui.css viewer.js window.cpp window.hpp windows-settings.cpp windows-settings.hpp
writing-worker.js writing.js
""".split()
SCREENSHOTS = ["docs/screenshots/" + name for name in ("library.png", "diagrams.png", "search.png")]
REPO = SHARED + SCREENSHOTS + [f"src/{name}" for name in SOURCES] + """
.gitignore .gitattributes README.md CONTRIBUTING.md build.ps1 dependencies.json
scripts/release.py docs/BUILD.md docs/USER_GUIDE.md docs/PUBLISH.md
.github/workflows/build.yml .github/ISSUE_TEMPLATE/bug_report.md
.github/ISSUE_TEMPLATE/feature_request.md .github/pull_request_template.md
""".split()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def stage(repo, paths):
    for name in paths:
        source = ROOT / name
        if source.resolve() != source or not source.is_file():
            raise ValueError(name)
        content = source.read_bytes()
        if name in SCREENSHOTS and not content.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError(f"无效的截图文件 {name}")
        if re.search(rb"(?i)[a-z]:[\\/](?:users|iven)[\\/]|-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----|github_pat_\w{25,}|gh[pousr]_\w{32,}", content):
            raise ValueError(f"请检查潜在隐私信息 {name}")
        target = repo / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)


def archive(path, prefix, files):
    with zipfile.ZipFile(path, "x", zipfile.ZIP_DEFLATED, compresslevel=9) as package:
        for name, source in sorted(files.items()):
            package.write(source, prefix + "/" + name)
    with zipfile.ZipFile(path) as package:
        if set(package.namelist()) != {prefix + "/" + name for name in files}:
            raise ValueError(path)
        for name, source in files.items():
            if package.read(prefix + "/" + name) != source.read_bytes():
                raise ValueError(name)


def build(repo, work, fetch, version):
    shutil.copytree(repo, work)
    inputs = json.loads((work / "dependencies.json").read_text("utf-8"))
    packages = work / "scripts/dependencies"
    packages.mkdir()
    for record in inputs.values():
        name = record["file"]
        if Path(name).name != name:
            raise ValueError(name)
        cached = ROOT / "scripts/dependencies" / name
        if cached.is_file():
            shutil.copyfile(cached, packages / name)
    args = ["pwsh", "-NoProfile", "-File", "./build.ps1"]
    subprocess.run(args + (["-FetchDependencies"] if fetch else []), cwd=work, check=True)
    program = work / EXE
    embedded = work / "scripts/build-cache/native/app.zip"
    binary = program.read_bytes()
    if embedded.read_bytes() not in binary:
        raise ValueError("EXE 与本次资源包不一致")
    for path in (str(ROOT), str(Path.home())):
        for variant in (path, path.replace("\\", "/")):
            if any(variant.encode(encoding) in binary for encoding in ("utf-8", "utf-16-le")):
                raise ValueError("EXE 含本地路径")
    with zipfile.ZipFile(embedded) as assets:
        if assets.read("LICENSE") != (repo / "LICENSE").read_bytes():
            raise ValueError("嵌入许可与仓库不一致")
        page = assets.read("index.html").decode()
        if version not in page or "IvenSu" not in page or "GPL-3.0-only" not in page or "@APP_" in page:
            raise ValueError("版本或作者未正确写入")
        for name in SOURCES:
            if name.endswith((".js", ".css")) or name == "preview.html":
                if assets.read(name) != (repo / "src" / name).read_bytes():
                    raise ValueError(name)
        for name in ("LICENSE", "WebView2Loader.dll", "vditor/dist/js/i18n/zh_CN.js",
                     "vditor/dist/js/lute/lute.min.js", "vditor/dist/js/mermaid/mermaid.min.js",
                     "vditor/dist/js/katex/katex.min.js", "vditor/markdown-it/markdown-it.min.js"):
            if not assets.read(name):
                raise ValueError(name)
        inventory = {name: hashlib.sha256(assets.read(name)).hexdigest() for name in assets.namelist()}
    return program, inventory


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--fetch", action="store_true", help="download missing pinned inputs")
    parser.add_argument("--dest", default="publish", help="unused output directory under project root")
    args = parser.parse_args()
    dest = (ROOT / args.dest).resolve()
    if dest.parent != ROOT or dest.exists() or not re.fullmatch(r"publish(?:-[\w.-]+)?", dest.name):
        parser.error("目标应为未使用的 publish 或 publish-版本号 目录")
    identity = ElementTree.parse(ROOT / "src/app.manifest").find("{urn:schemas-microsoft-com:asm.v1}assemblyIdentity")
    version = ".".join(identity.attrib["version"].split(".")[:3])
    tag = "v" + version
    stem = "ZhijianNotes-" + version
    note = f"docs/releases/{tag}.md"
    paths = REPO + [note]
    for name in ["README.md", "CHANGELOG.md", note]:
        if version not in (ROOT / name).read_text("utf-8"):
            raise ValueError(f"版本不一致 {name}")
    cache = ROOT / "scripts/build-cache"
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache, prefix="release-") as temp:
        stage_dir = Path(temp) / "publish"
        repo = stage_dir / "repository"
        release = stage_dir / "releases" / tag
        release.mkdir(parents=True)
        stage(repo, paths)
        program, resources = build(repo, Path(temp) / "compile", args.fetch, version)
        source = {name: repo / name for name in paths}
        portable = {name: repo / name for name in SHARED}
        portable.update({EXE: program, "README.md": repo / "docs/USER_GUIDE.md"})
        archive(release / f"{stem}-source.zip", stem, source)
        archive(release / f"{stem}-windows-x64.zip", "ZhijianNotes", portable)
        archive(release / f"{stem}-skill.zip", "zhijian-notes",
                {"SKILL.md": repo / SKILL, "LICENSE": repo / "LICENSE"})
        manifest = {"version": version, "author": "IvenSu", "license": "GPL-3.0-only", "platform": "windows-x64",
                    "exe": {EXE: sha(program)}, "source": {n: sha(f) for n, f in sorted(source.items())},
                    "resources": resources}
        (release / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        shutil.copyfile(repo / note, release / "release-notes.md")
        checks = "".join(f"{sha(f)}  {f.name}\n" for f in sorted(release.iterdir()))
        (release / "SHA256SUMS.txt").write_bytes(checks.encode("ascii"))
        shutil.copyfile(repo / "docs/PUBLISH.md", stage_dir / "PUBLISH.md")
        stage_dir.rename(dest)
    print(dest)


if __name__ == "__main__":
    main()
