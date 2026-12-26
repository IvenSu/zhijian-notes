# 知简笔记 AI 接入

MCP 为可选功能。客户端可以读取正文、修改和删除笔记。请只连接可信客户端，首次接入可用 `--library` 指向单独的示例库。若客户端将内容发送给远程模型，请先核对其数据处理规则。不要将私有路径、令牌或笔记内容提交到公开仓库。

知简笔记通过标准输入和标准输出提供 MCP 服务。桌面端与 MCP 使用同一份本地 Markdown 笔记库，并共享手动排序。请将下方示例中的程序路径替换为知简笔记在你电脑上的实际位置。

```text
"C:\Apps\ZhijianNotes\知简笔记.exe" --mcp
```

首次调用工具时，服务器会读取知简笔记保存的笔记库设置。要绑定另一个已存在的笔记库，可在参数中添加 `--library` 和笔记库的绝对路径。调用 `library_info` 可以确认当前连接的路径。

## 支持 `mcpServers` 的客户端

```json
{
  "mcpServers": {
    "zhijian-notes": {
      "command": "C:\\Apps\\ZhijianNotes\\知简笔记.exe",
      "args": ["--mcp"]
    }
  }
}
```

## Codex

```toml
[mcp_servers.zhijian-notes]
command = 'C:\Apps\ZhijianNotes\知简笔记.exe'
args = ['--mcp']
```

将 [zhijian-notes](skills/zhijian-notes/) 整个目录放到客户端的技能目录，即可使用对应的操作指南。MCP 连接和技能包可分别配置。

## 笔记操作

| 需求 | MCP 工具 |
| --- | --- |
| 确认笔记库、查看目录和清单 | `library_info`、`list_notes` |
| 按关键词搜索，读取 Markdown 正文 | `search_notes`、`read_note` |
| 新建、更新、移动、排序和删除笔记 | `create_note`、`update_note`、`move_note`、`delete_note` |
| 新建、移动、重命名、排序和删除空文件夹 | `create_folder`、`move_folder`、`remove_empty_folder` |

更新、移动或删除笔记前，先用 `read_note` 获取它的 `key` 和 `version`。默认以创建时间显示笔记和文件夹，同级文件夹排在笔记之前。将 `position` 设为 `first`、`last`、`before` 或 `after` 可设置优先显示的手动位置。`before` 和 `after` 同时需要目标同级项目的 `anchor`。

删除的笔记保存在程序目录的 `data/trash`。每份副本附带 `original-location.json`，记录原笔记库和文件路径。桌面端可通过左下角的「回收站」按钮查看和恢复这些笔记。
