# 知简笔记 GitHub 发布手册

## 1. 首发信息

| 项目 | 内容 |
| --- | --- |
| 仓库建议名 | `zhijian-notes`，归属使用实际有权发布的 GitHub 账号或组织 |
| 项目名与作者 | 知简笔记 · Zhijian Notes · IvenSu |
| 首发标签与标题 | `v1.1.3` · 知简笔记 v1.1.3 |
| 默认分支 | `main` |
| 简介 | 面向 Windows 的本地 Markdown 笔记与编辑工具，支持独立文档窗口、目录、图表、公式、PDF 导出和 stdio MCP。 |
| Topics | `windows`、`cpp`、`webview2`、`markdown-editor`、`note-taking`、`mermaid`、`mcp-server` |
| 许可 | GNU GPL 第 3 版，仅限该版本，SPDX 标识 `GPL-3.0-only` |

所有命令在包含 `repository/` 与 `releases/` 的发布目录中开始执行。若从源码仓库阅读本手册，请先按 `docs/BUILD.md` 打包。**仅将 repository 作为 Git 根目录**，其上级目录、程序工作目录和笔记库都不应提交。

## 2. 公开前核对

- [ ] 确认作者署名、代码及图标权属，有权将自有部分按 GPL-3.0-only 发布。核查雇佣、委托开发或合作协议中的成果归属。
- [ ] 按目标市场核查「知简笔记」「知简」及图标的在先商标和名称使用情况。开源许可与商标授权分开处理。
- [ ] 核对第三方声明、上游标识与表情图片使用范围，以及 WebView2 Loader 和预编译前端资源的再分发及对应源码范围。有未解决的权利疑问时先保留草稿，补齐授权或替换材料。
- [ ] 检查源代码、示例、截图、提交者邮箱与 Git 历史。不得包含真实笔记、密钥、个人目录、回收站、公司内部资料或旧构建缓存。
- [ ] 在独立的可写目录解压便携包，使用示例笔记验证启动、编辑保存、再次打开、搜索替换、图表公式、导出、回收站、托盘退出及可选 MCP。使用另一目录中的源码包按构建指南复核构建。
- [ ] EXE 未签名。如准备签名，先签名，再重新打包并更新程序摘要及全部受影响的校验文件。不得上传证书私钥。

## 3. 首次提交

在 GitHub 新建空仓库。建议先设为私有且不初始化 README、许可证或 .gitignore。检查 Git 用户名和邮箱，按需使用 GitHub 提供的 noreply 地址。以下示例只适用于首次发布。

```powershell
$tag = 'v1.1.3'
$assets = (Resolve-Path "./releases/$tag").Path
$remote = Read-Host '输入已创建空仓库的 Git 地址'
Set-Location ./repository
git init -b main
git config --get user.name
git config --get user.email
git add -- .
git diff --cached --stat
git status --short
```

检查暂存文件后，在同一个 PowerShell 会话中执行以下命令。任一步失败请先停止并确认原因。

```powershell
git commit -m "Release Zhijian Notes 1.1.3"
git remote add origin $remote
git push -u origin main
```

在 Actions 确认 Windows x64 构建成功。检查项目主页的简介和 Topics，确认已设置私密漏洞反馈入口，必要时启用分支保护。确认公开范围后再将仓库设为公开。首次提交后继续在同一个 Git 仓库维护，后续版本不要重新初始化。

## 4. 源码对应与附件校验

在刚提交的仓库中运行。按清单核对实际发布文件。标签应指向对应源代码的提交。不要用另一轮构建的校验文件替换当前文件。

```powershell
if (git status --porcelain) { throw '工作区仍有改动' }
$manifest = Get-Content "$assets/manifest.json" -Raw -Encoding utf8 | ConvertFrom-Json
if ("v$($manifest.version)" -ne $tag) { throw '版本不一致' }
foreach ($entry in $manifest.source.PSObject.Properties) {
    if ((Get-FileHash -LiteralPath $entry.Name -Algorithm SHA256).Hash -ne $entry.Value) { throw $entry.Name }
}
foreach ($line in Get-Content "$assets/SHA256SUMS.txt") {
    $hash, $name = $line -split '  ', 2
    if ((Get-FileHash -LiteralPath (Join-Path $assets $name) -Algorithm SHA256).Hash -ne $hash) { throw $name }
}
git tag -a $tag -m "知简笔记 $tag"
git push origin $tag
```

## 5. 创建 Release 草稿

打开仓库 **Releases → Draft a new release**，选择已推送的 `v1.1.3` 标签，标题填写「知简笔记 v1.1.3」，正文粘贴 `release-notes.md`。上传同一目录内以下 6 份附件并先保存草稿。

| 文件 | 用途 |
| --- | --- |
| `ZhijianNotes-1.1.3-windows-x64.zip` | 便携版及配套文档和许可 |
| `ZhijianNotes-1.1.3-source.zip` | 对应源码、构建脚本、依赖锁定清单、文档和许可 |
| `ZhijianNotes-1.1.3-skill.zip` | 可选 MCP 技能包 |
| `manifest.json` | 源码、程序与嵌入资源摘要 |
| `release-notes.md` | 本次发布说明 |
| `SHA256SUMS.txt` | 其余五个附件的校验值 |

也可在已安装并登录 GitHub CLI 的环境中，用下面的命令代替网页创建草稿。

```powershell
$files = @(Get-Content "$assets/SHA256SUMS.txt" | ForEach-Object { Join-Path $assets (($_ -split '  ',2)[1]) })
$files += "$assets/SHA256SUMS.txt"
gh release create $tag @files --verify-tag --draft --title "知简笔记 $tag" --notes-file "$assets/release-notes.md"
```

确认草稿中的附件可下载、版本与校验一致，再点击 **Publish release**。正式发布后，使用未登录状态复核源码和成品包均可访问，确认仓库许可证和安全反馈入口。按 [GPLv3 第 6 条](https://gcc.gnu.org/onlinedocs/libstdc%2B%2B/manual/appendix_gpl.html) 维护对应源码的可获取性。参阅 [GitHub Releases 说明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)。

## 6. 后续版本

从原仓库更新版本清单、README、CHANGELOG、对应标签的发布说明及必要的许可材料。用新目录重新打包。若已发布版本有误，标明已知问题并发布更高版本，避免改写既有标签。保留旧版本对应源码。涉及隐私泄露时先限制访问、撤销泄露的凭据，再按平台流程处置历史记录。
