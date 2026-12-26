"""从已固定的官方包准备离线编辑器、WebView2 和 Windows 应用图标。"""
import argparse
from dependencies import prepare
from html import escape
import math
from pathlib import Path
import re
import struct
import tarfile
import zipfile
import zlib
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "src"
CACHE = ROOT / "scripts" / "build-cache"
NATIVE = CACHE / "native"
NATIVE.mkdir(parents=True, exist_ok=True)

manifest = (SOURCE / "app.manifest").read_bytes()
identity = ElementTree.fromstring(manifest).find("{urn:schemas-microsoft-com:asm.v1}assemblyIdentity")
version_parts = identity.attrib["version"].split(".")
version = ".".join(version_parts[:3])
resource_version = ",".join(version_parts)
author = "IvenSu"


def editor_asset(name):
    # We render fenced code ourselves. Avoid shipping unrelated upstream
    # preview engines, their runtimes, and demo images.
    if name.startswith("dist/js/katex/fonts/"):
        return name.endswith(".woff2")
    return name.startswith(("dist/css/content-theme/", "dist/images/emoji/")) or name in {
        "LICENSE", "dist/index.min.js", "dist/index.css", "dist/images/img-loading.svg",
        "dist/js/icons/ant.js", "dist/js/i18n/zh_CN.js", "dist/js/lute/lute.min.js",
        "dist/js/mermaid/mermaid.min.js", "dist/js/highlight.js/LICENSE",
        "dist/js/highlight.js/highlight.min.js", "dist/js/highlight.js/styles/github.min.css",
        "dist/js/katex/katex.min.js", "dist/js/katex/katex.min.css", "dist/js/katex/mhchem.min.js",
    }


def make_icon():
    segments = [((9, 7.5), (19, 7.5)), ((19, 7.5), (23, 11.5)),
                ((23, 11.5), (23, 24.5)), ((23, 24.5), (9, 24.5)),
                ((9, 24.5), (9, 7.5)), ((18.8, 8.0), (18.8, 12.0)),
                ((18.8, 12.0), (22.7, 12.0)), ((12.5, 16.2), (19.4, 16.2)),
                ((12.5, 20), (17.2, 20))]

    def ink(x, y):
        for (a, b), (c, d) in segments:
            dx, dy = c-a, d-b
            fraction = max(0, min(1, ((x-a)*dx + (y-b)*dy) / (dx*dx + dy*dy)))
            if (x-a-fraction*dx)**2 + (y-b-fraction*dy)**2 < 0.88**2:
                return True
        return False

    def chunk(tag, payload):
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", zlib.crc32(tag+payload))

    images = []
    for size in (16, 24, 32, 48, 64, 128, 256):
        raw = bytearray()
        for row in range(size):
            raw.append(0)
            for col in range(size):
                scale = 32 / size
                samples = [(col + dx, row + dy) for dx, dy in ((.25,.25),(.75,.25),(.25,.75),(.75,.75))]
                colors = []
                for sx, sy in samples:
                    x, y = sx * scale, sy * scale
                    dx, dy = max(abs(x-16)-9, 0), max(abs(y-16)-9, 0)
                    if math.hypot(dx, dy) > 6.6:
                        continue
                    colors.append((255,255,255) if ink(x,y) else (57-int(y*.32), 100-int(y*.46), 209-int(y*.51)))
                raw.extend([round(sum(c[i] for c in colors)/len(colors)) if colors else 0 for i in range(3)])
                raw.append(round(255*len(colors)/4))
        png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB",size,size,8,6,0,0,0))
        png += chunk(b"IDAT",zlib.compress(raw,9)) + chunk(b"IEND",b"")
        images.append((size,png))
    offset = 6 + len(images)*16
    directory = bytearray(struct.pack("<HHH",0,1,len(images)))
    for size, png in images:
        directory.extend(struct.pack("<BBBBHHII",size%256,size%256,0,0,1,32,len(png),offset))
        offset += len(png)
    (NATIVE/"app.ico").write_bytes(directory + b"".join(data for _,data in images))


cli = argparse.ArgumentParser()
cli.add_argument("--fetch", action="store_true")
inputs = prepare(cli.parse_args().fetch)
editor, source_parser = inputs["editor"], inputs["parser"]
sdk, json_header, miniz = inputs["sdk"], inputs["json"], inputs["miniz"]

make_icon()
with zipfile.ZipFile(NATIVE/"app.zip","w",zipfile.ZIP_DEFLATED,compresslevel=7) as output, tarfile.open(editor) as source:
    output.write(NATIVE / "app.ico", "favicon.ico")
    output.write(ROOT / "LICENSE", "LICENSE")
    for member in source:
        if not member.isfile():
            continue
        name = member.name.removeprefix("package/")
        if editor_asset(name):
            output.writestr("vditor/" + name, source.extractfile(member).read())
    with tarfile.open(source_parser) as parser:
        for name in ("dist/markdown-it.min.js", "LICENSE"):
            output.writestr("vditor/markdown-it/" + Path(name).name, parser.extractfile("package/" + name).read())
    with zipfile.ZipFile(sdk) as source:
        output.writestr("WebView2Loader.dll", source.read("runtimes/win-x64/native/WebView2Loader.dll"))
        output.writestr("WebView2.license", source.read("LICENSE.txt"))
        header = source.read("build/native/include/WebView2.h")
        (NATIVE / "WebView2.h").write_bytes(header)
    page = (SOURCE / "index.html").read_text(encoding="utf-8")
    output.writestr("index.html", page.replace("@APP_VERSION@", escape(version)).replace("@APP_AUTHOR@", escape(author)))
    for name in ("ui.css", "preview.html", "positions.js", "find.js", "find-worker.js", "notes.js", "outline.js", "folders.js", "sidebar.js", "trash.js", "writing.js",
                 "code-math.js", "export.js", "tables.js", "viewer.js", "writing-worker.js", "html-preview.js", "diagrams.js", "list-editing.js", "text-format.js", "settings.js"):
        output.write(SOURCE / name, name)
    with zipfile.ZipFile(miniz) as source:
        for name in ("miniz.c", "miniz.h"):
            (NATIVE / name).write_bytes(source.read(name))
        output.writestr("miniz.license", source.read("LICENSE"))

# MinGW's COM headers use UUID specializations for interfaces from the WebView2 SDK.
guids = ['#pragma once', '#include "WebView2.h"']
pattern = r'MIDL_INTERFACE\("([a-fA-F0-9-]+)"\)\s+(\w+)\s*:'
for guid, interface in re.findall(pattern, header.decode("utf-8-sig")):
    parts = guid.split("-")
    fields = parts[:3] + re.findall("..", "".join(parts[3:]))
    guids.append(f"__CRT_UUID_DECL({interface}, {', '.join('0x' + field for field in fields)})")
(NATIVE / "WebView2Guids.hpp").write_text("\n".join(guids) + "\n", encoding="ascii")
(NATIVE / "nlohmann").mkdir(exist_ok=True)
(NATIVE / "nlohmann" / "json.hpp").write_bytes(json_header.read_bytes())
(NATIVE / "app.manifest").write_bytes(manifest)
(NATIVE / "app-version.hpp").write_text(
    f'#pragma once\nnamespace zb {{ inline constexpr char app_version[] = "{version}"; }}\n',
    encoding="ascii",
)
(NATIVE / "app.rc").write_text(
    '1 24 "app.manifest"\n101 ICON "app.ico"\n102 RCDATA "app.zip"\n'
    f'1 VERSIONINFO\nFILEVERSION {resource_version}\nPRODUCTVERSION {resource_version}\n'
    'FILEOS 0x40004\nFILETYPE 1\nBEGIN\nBLOCK "StringFileInfo"\nBEGIN\nBLOCK "080404B0"\nBEGIN\n'
    'VALUE "FileDescription", L"知简笔记"\nVALUE "ProductName", L"知简笔记"\n'
    'VALUE "InternalName", "zhijian-notes"\nVALUE "OriginalFilename", L"知简笔记.exe"\n'
    f'VALUE "CompanyName", "{author}"\nVALUE "Comments", L"作者 {author}"\n'
    f'VALUE "LegalCopyright", "Copyright (c) 2026 {author}"\n'
    f'VALUE "FileVersion", "{version}"\nVALUE "ProductVersion", "{version}"\n'
    'END\nEND\nBLOCK "VarFileInfo"\nBEGIN\nVALUE "Translation", 0x0804, 1200\nEND\nEND\n',
    encoding="utf-8",
)
