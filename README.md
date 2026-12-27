# 知简笔记

**Windows x64** · **版本 1.1.3** · [IvenSu](AUTHORS.md) · [GPL-3.0-only](LICENSE)

知简笔记是一款面向 Windows 的本地 Markdown 编辑与笔记管理工具。文档以普通 Markdown 文件保存。你可以用多级文件夹组织笔记，也可以直接打开任意位置的 Markdown 文件并保存回原处。

[下载 Windows 便携版](https://github.com/IvenSu/zhijian-notes/releases/latest) · [查看界面示例](#界面示例) · [使用指南](docs/USER_GUIDE.md)

![知简笔记的写作界面，左侧按文件夹整理旅行手记，右侧用表格安排拍摄路线，用任务列表勾选出发前的准备事项](docs/screenshots/library.png)

## 快速开始

1. 在仓库右侧 **Releases** 中选择 `v1.1.3`，下载 `ZhijianNotes-1.1.3-windows-x64.zip` 和 `SHA256SUMS.txt`。
2. 在 PowerShell 中执行 `Get-FileHash .\ZhijianNotes-1.1.3-windows-x64.zip -Algorithm SHA256`，与清单中同名文件的摘要比对。
3. 将压缩包完整解压到可写目录，运行 `知简笔记.exe`。首次打开请在「设置」中确认笔记库路径。无需 .NET，编辑界面依赖系统中的 [WebView2 Runtime](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/)。

[版本记录](CHANGELOG.md) · [MCP 接入](mcp-setup.md) · [构建指南](docs/BUILD.md) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md)

## 界面示例

### 在独立窗口查看流程图和代码

按 `Ctrl+O` 打开 Markdown 文件，写作模式会将 Mermaid 代码渲染为流程图。点击「编辑图」可以修改图表，按 `Ctrl+S` 保存回原文件。

![独立文档窗口中的照片归档流程，上方是带分支的 Mermaid 流程图，下方是带语法高亮的 Python 代码](docs/screenshots/diagrams.png)

### 用目录定位章节，查找并替换正文

展开左侧目录可以跳到指定章节。按 `Ctrl+H` 后，正文会高亮所有匹配项。图中找到了 4 处“旧港”，可以逐处核对，也可以一次替换为“老渔港”。

![港口散步的章节目录与查找替换栏，正文中当前匹配项以橙色突出，其余三处以黄色标记](docs/screenshots/search.png)

## 核心功能

- 点击顶部放大镜或按 Ctrl+F 查找当前文档。「Aa」区分大小写，「.*」启用正则表达式。按 Enter 或 Shift+Enter 跳到下一处或上一处，按 Esc 关闭查找。
- 按 Ctrl+H 或在查找栏展开「替换」，可替换当前匹配或全部匹配。替换框留空可删除匹配文本，正则模式支持用 `$1`、`$2` 等引用捕获组，用 `$&` 引用整个匹配。写作模式按段落、列表项和表格单元格查找，跨行或包含 Markdown 标记的替换可在源码模式完成。
- 在所见即所得和源码模式间切换。支持目录定位、文内标题和 HTML 锚点跳转、网页链接、任务列表、表格自动识别与列宽调整、代码高亮、Mermaid 图表和 LaTeX 公式。
- 在写作模式直接预览 HTML 代码块和嵌入的 HTML 区块。点击「编辑 HTML」调整代码，点击「预览界面」查看效果。支持内联 JavaScript 和点击等交互。每个交互预览在独立沙箱中运行，不能直接访问笔记库、加载外部脚本或发起网络请求。可通过相对路径引用本地 CSS，支持文档所在目录及其子目录，也可从上一级目录引用共享样式。笔记库内的笔记仅加载库内样式，单个样式文件上限为 2 MiB。PDF 导出保留静态内容。
- 管理本地笔记库。支持导入 Markdown 文件或整个文件夹、拖动排序、搜索标题、批量移动、克隆、重命名、删除和从回收站恢复。
- 双击 Markdown 文件或按 Ctrl+O 打开独立文档窗口，每个文件一个窗口，重复打开会回到已有窗口。默认进入「写作」模式，可切换到「源码」。Ctrl+S 保存回原文件，不会自动导入笔记库。另存为 Markdown 或 PDF，关闭带有未保存修改的外部文档时会提示。
- 大文件载入较慢时先显示开头，全文就绪后即可编辑。写作模式按正文区块延迟排版和绘制，表格控件、HTML 和流程图在接近可视区域时加载。查找、替换、保存和导出仍覆盖全文。
- 通过 stdio MCP 连接外部 AI 工具，访问并管理本地笔记。配置方法和工具清单见 [MCP 接入说明](mcp-setup.md)。

## 运行与构建

在 Windows x64 上运行 `知简笔记.exe`。编辑界面需要 Microsoft Edge WebView2 Runtime。窗口最小化或收至托盘时，程序会释放临时排版缓存，并在运行时支持的情况下调低 WebView2 的内存使用目标。首次启动时，程序可在可执行文件旁建立 `notes/` 和 `data/`，请将程序放在可写的目录。可以在「设置」中更改笔记库路径、设置默认应用或启用开机自启。关于软件的说明也可在设置中查看。 [Microsoft Edge WebView2](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/)

从源码构建需要 PowerShell 7、Python 3.9 或更新版本以及 Windows 自带的 tar.exe。在项目根目录运行以下命令，首次构建会下载并校验固定版本依赖，生成 `知简笔记.exe`。

```powershell
pwsh -NoProfile -File ./build.ps1 -FetchDependencies
```

离线构建、打包和源码结构见 [构建指南](docs/BUILD.md)。维护者可参阅 [发布流程](docs/PUBLISH.md)。

## 引用依赖

| 组件 | 项目中的用途 |
| --- | --- |
| Microsoft WebView2 SDK `1.0.2903.40` | C++ 桌面程序与编辑界面通信，加载系统上的 WebView2 Runtime，并使用其 PDF 导出功能。 |
| Vditor `4.0.1` 与随附的 Lute | 所见即所得的 Markdown 编辑和转换。 |
| markdown-it `14.1.0` | Markdown 的结构解析和渲染，用于表格识别、源码目录和导出。 |
| 随 Vditor 提供的 Mermaid、KaTeX 和 highlight.js | 图表渲染、公式渲染和代码高亮。 |
| nlohmann/json `3.11.3` | 处理笔记配置、桌面端消息和 stdio MCP 的 JSON 数据。 |
| miniz `3.0.2` | 读取嵌入可执行文件的离线资源。 |
| LLVM-MinGW `20250114` | 编译 C++20 Windows 程序及资源。 |

各组件使用其上游许可条款。详见 [第三方声明](THIRD_PARTY_NOTICES.md) 和 [依赖版本、下载地址与 SHA-256](dependencies.json)。

## 开源许可

Copyright © 2026 IvenSu。本项目自有内容按 [GNU GPL 第 3 版](LICENSE) 授权，仅限第 3 版。允许按协议使用、修改及再分发，分发程序时须遵守对应源码提供等要求。软件在法律允许的范围内不提供担保。每个版本的 Windows 包及对应源码包在同一 Release 提供。
