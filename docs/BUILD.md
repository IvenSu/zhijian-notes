# 从源码构建

在 Windows x64 上使用 PowerShell 7、Python 3.9+（命令名为 `python`）和系统的 `tar.exe`。构建脚本使用 Python 标准库，无需安装 npm 或 .NET。运行桌面界面时需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/)。

## 构建单个程序

解压对应版本的源码包，进入含有 `build.ps1` 的目录。建议使用路径较短的独立工作目录，避免覆盖正在使用的程序。

```powershell
pwsh -NoProfile -File ./build.ps1 -FetchDependencies
```

脚本从 [依赖清单](../dependencies.json) 中的地址下载缺失文件，先验证 SHA-256，再准备资源、展开 LLVM-MinGW 并构建 Windows x64 程序。编译成功后根目录会出现 `知简笔记.exe`。不要从不可信目录复用解压后的编译器或构建缓存。依赖包本身不随源码 ZIP 提供，各上游项目的源代码入口见 [第三方声明](../THIRD_PARTY_NOTICES.md)。

**离线构建**可将清单中的 6 个文件按 `file` 字段命名，放入 `scripts/dependencies/` 后执行 `pwsh -NoProfile -File ./build.ps1`。如校验失败，先核对来源和文件完整性，不要直接修改摘要。请在未使用过的目录重新构建正式发行版。

## 生成 GitHub 发布材料

```powershell
python -B scripts/release.py --fetch
```

已有完整本地依赖时可省略 `--fetch`。该脚本按白名单复制源码，在独立目录构建，核对嵌入资源和压缩包内容，全程不读取笔记库，也不覆盖正在使用的 EXE。缺失的构建输入只下载到临时构建目录。若 `publish/` 已存在，使用新的目录名，例如 `--dest publish-review`。

| 路径 | 内容 |
| --- | --- |
| `publish/repository/` | 可独立提交的源码、文档、技能说明、许可证和 GitHub 配置 |
| `publish/releases/v版本号/` | Windows x64、对应源码和可选技能包，以及发布说明、清单和 SHA-256 |
| `publish/PUBLISH.md` | 维护者发布流程 |

构建时间、ZIP 时间戳和工具链输出可能影响最终摘要。上传的校验清单必须来自同一次打包。CI 只生成构建附件，不会自动对外发布。

## 代码导览

| 模块 | 入口 |
| --- | --- |
| Windows 入口、独立窗口、托盘与系统设置 | `src/main.cpp`、`window.cpp`、`windows-settings.cpp`、`platform.cpp` |
| 笔记库、文件操作与 MCP | `src/notebook.cpp`、`mcp_server.cpp` |
| 编辑器和独立文档 | `src/index.html`、`ui.css`、`notes.js`、`viewer.js`、`writing.js`、`writing-worker.js` |
| 格式、查找、导航与导出 | `src/tables.js`、`list-editing.js`、`find.js`、`outline.js`、`export.js` 等 |
| 依赖校验、资源与版本信息 | `src/dependencies.py`、`prepare_assets.py`、`app.manifest` |

版本以 [应用清单](../src/app.manifest) 中四段版本号的前三段为准。升级依赖时同步核对 [第三方声明](../THIRD_PARTY_NOTICES.md)、许可原文、加载路径和发行白名单。
