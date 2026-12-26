# 第三方软件声明

知简笔记的自有代码由 IvenSu 按 [GPL-3.0-only](LICENSE) 提供。以下上游作品保留其版权和许可。本清单同时适用于源码发行和 Windows 便携包。请将 [licenses](licenses/) 目录随本声明保留。上游发布文件、版本与 SHA-256 记录在同版源码包根目录的 `dependencies.json`，程序内资源摘要见发行附件 `manifest.json`。

## 桌面端与运行库

| 项目与来源 | 使用范围 | 原文 |
| --- | --- | --- |
| [Microsoft.Web.WebView2 1.0.2903.40](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40) | SDK 头文件和未修改的 x64 WebView2Loader.dll。系统安装的 Microsoft Edge WebView2 Runtime 单独提供，不随包分发。 | [Microsoft 许可](licenses/WebView2.txt)、[NOTICE](licenses/WebView2Notice.txt) |
| [nlohmann/json 3.11.3](https://github.com/nlohmann/json/tree/v3.11.3) | JSON 头文件，SPDX-FileCopyrightText 2013–2023 Niels Lohmann | [MIT](licenses/Json.txt) |
| [miniz 3.0.2](https://github.com/richgel999/miniz/tree/3.0.2) | 资源解压 | [MIT](licenses/Miniz.txt) |
| [LLVM-MinGW 20250114](https://github.com/mstorsjo/llvm-mingw/releases/tag/20250114) | Windows x64 构建工具与静态运行库。编译器本体不在便携包中。 | [LLVM 及例外条款](licenses/LLVM.txt)、[MinGW](licenses/MinGW-COPYING.txt)、[MinGW-w64](licenses/MinGW-COPYING.MinGW-w64.txt)、[运行库](licenses/MinGW-COPYING.MinGW-w64-runtime.txt)、[winpthreads](licenses/MinGW-COPYING.winpthreads.txt)、[兼容库](licenses/MinGW-COPYING.winstorecompat.txt) |

## 编辑器与渲染组件

| 项目与来源 | 使用范围 | 原文 |
| --- | --- | --- |
| [Vditor 4.0.1](https://github.com/Vanessa219/vditor/tree/3a0c64cf97345c2b8a0e1d6d53abbc787d53988c) | B3log 编辑器、中文界面、样式和资源，含 [diff-match-patch](https://github.com/google/diff-match-patch) 与 [Ant 图标](https://github.com/ant-design/ant-design-icons) | [MIT](licenses/Vditor.txt)、[Apache-2.0](licenses/DiffMatchPatch.txt)、[图标](licenses/AntDesignIcons.txt) |
| [Lute 1.7.6](https://github.com/88250/lute/tree/v1.7.6) | Vditor 随附的 Markdown 转换引擎 | [木兰宽松许可证第 2 版](licenses/Lute.txt)、[Go](licenses/Go.txt)、[Go Text](licenses/GoText.txt)、[GopherJS](licenses/GopherJS.txt) |
| [markdown-it 14.1.0](https://github.com/markdown-it/markdown-it/tree/14.1.0) | Markdown 解析与导出 | [MIT](licenses/MarkdownIt.txt)、[entities](licenses/Entities.txt)、[linkify-it](licenses/Linkify.txt)、[mdurl](licenses/Mdurl.txt)、[punycode.js](licenses/Punycode.txt)、[uc.micro](licenses/Unicode.txt) |
| [Mermaid 11.17.2](https://github.com/mermaid-js/mermaid/tree/mermaid%4011.17.2) | 图表引擎，保留上游脚本自带的版权注释 | [MIT](licenses/Mermaid.txt)、[内嵌依赖声明](licenses/MermaidDependencies.txt) |
| [KaTeX 0.16.9](https://github.com/KaTeX/KaTeX/tree/v0.16.9) | 数学公式、WOFF2 字体与 mhchem 化学公式扩展 | [MIT](licenses/KaTeX.txt)、[mhchem 来源与声明](licenses/Mhchem.txt)、[Apache-2.0 全文](licenses/DiffMatchPatch.txt) |
| [highlight.js 11.7.0](https://github.com/highlightjs/highlight.js/tree/11.7.0) | 代码语法高亮与主题 | [BSD-3-Clause](licenses/Highlight.txt) |

Mermaid 内嵌依赖清单依据 [npm 发行包](https://registry.npmjs.org/mermaid/-/mermaid-11.17.2.tgz) 的 `dist/mermaid.min.js.map` 汇总。上游打包产物可能内含其他开源代码，保留其原有声明。项目名称和标识归相应权利人所有。

## 源码和构建输入

同版 Release 的 `-source.zip` 包含本项目源码、依赖清单和生成图标、离线资源及 Windows 程序的脚本。直接使用上游发布文件的部分可按清单中的 HTTPS 地址下载并校验。表中链接提供各组件的上游项目或相应版本源码。

- [Vditor 发布包](https://registry.npmjs.org/vditor/-/vditor-4.0.1.tgz) 包含编辑器的 `src/` 与 `dist/`。本项目从中按路径提取资源，具体范围见源码包中的 `src/prepare_assets.py`。
- [markdown-it 发布包](https://registry.npmjs.org/markdown-it/-/markdown-it-14.1.0.tgz) 含解析器源码和浏览器版本。Lute 的 JavaScript 入口见 [上游 javascript 目录](https://github.com/88250/lute/tree/v1.7.6/javascript)，运行支持见 [Go 1.21.13](https://github.com/golang/go/tree/go1.21.13)、[GopherJS](https://github.com/gopherjs/gopherjs) 及 [Go Text](https://github.com/golang/text)。
- Microsoft WebView2 SDK 包内的 `LICENSE.txt`、`NOTICE.txt` 在本项目中分别以 `WebView2.txt` 和 `WebView2Notice.txt` 保存。WebView2 Runtime 由用户或系统另行安装。
