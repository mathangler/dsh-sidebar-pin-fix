# DSH Sidebar Pin Fix

DeepSeek Harness 的侧边栏全局面板（例如“自动化任务”“代码评审”）在取消固定后刷新会回弹的已知问题，有一个可被官方升级覆盖的临时修复 Skill。

## 安装到 DSH

Skill 使用 Node 内置模块，不依赖 PowerShell、Bash 或 Python，支持 Windows、macOS 和 Linux 的可写 npm/CLI 安装。

### Windows PowerShell

```powershell
git clone https://github.com/mathangler/dsh-sidebar-pin-fix.git "$HOME\.dsh\skills\dsh-sidebar-pin-fix"
```

### macOS / Linux

```sh
git clone https://github.com/mathangler/dsh-sidebar-pin-fix.git ~/.dsh/skills/dsh-sidebar-pin-fix
```

如果自定义过 `DSH_HOME`，把仓库放到 `$DSH_HOME/skills/dsh-sidebar-pin-fix`。仓库的根目录必须保持目录名 `dsh-sidebar-pin-fix`，因为 DSH 只发现 `<技能根>/<name>/SKILL.md` 这一层。

## 使用

在 DSH 对话中直接说：

> 使用 `dsh-sidebar-pin-fix` Skill 检查并修复侧栏固定回弹问题。

也可以在同一份 Skill 目录中直接运行脚本：

```sh
node scripts/fix.mjs status
node scripts/fix.mjs apply
```

`status` 只读检查；`apply` 仅在侧栏包版本、LF 归一化后的 `lib/client.js` SHA-256 和原片段都匹配时才会打补丁。它不会增加插件、修改 DSH profile 或注册自动重放钩子。

应用补丁后需要**完全重启 DSH**，再刷新页面；首次请重新取消固定一次，让此前从未持久化的状态写入浏览器 `localStorage`。

## 官方升级

正常升级或重装 `@deepseek-ai/dsh` 会替换侧栏运行文件，本地临时补丁通常随之消失。升级后先复现问题并运行 `status`：

- 官方已经修复：不要重新应用本 Skill 的补丁；验证后可删除临时键 `dsh.local-fix.sidebar-unpinned.v1`。
- 新版仍未修复：脚本会返回 `NEEDS_REVIEW`，Skill 说明了如何核对新源码并更新版本配方，然后再次安全应用。

详细步骤、安全边界、验证清单和配方格式见 [SKILL.md](SKILL.md)。

## 目录

| 文件 | 作用 |
|---|---|
| `SKILL.md` | DSH 工作流与官方升级退场说明 |
| `scripts/fix.mjs` | 三平台共用的发现、检测、校验、备份、应用脚本 |
| `recipes/*.json` | 已验证的官方版本配方；每个版本对应其运行时文件哈希 |
