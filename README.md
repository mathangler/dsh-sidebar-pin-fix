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

也可以在同一份 Skill 目录中直接运行。**首选一条命令**：

```sh
node scripts/fix.mjs apply --json
```

`apply` 内部依次完成安装定位、状态判定、版本/哈希/唯一片段校验、JS 语法检查、补丁行为自检、可写性预检、备份、原子替换和回读校验；不需要先跑 `status`。只有已知官方原版（`READY_TO_PATCH`）才会写入，已打补丁（`PATCHED_LOCAL`）是空操作，未知构建（`NEEDS_REVIEW`）返回退出码 2 且不写入。它不会增加插件、修改 DSH profile 或注册自动重放钩子。

只读诊断、完整试运行和离线配方自检分别是：

```sh
node scripts/fix.mjs status --json
node scripts/fix.mjs apply --dry-run --json
node scripts/fix.mjs selftest --json
```

安装定位顺序是 `--install-dir` > `DSH_INSTALL_DIR` > 自动发现；自动发现多个安装时会拒绝猜测并列出候选项。退出码统一为：`0` 已知状态/已完成/无需操作，`2` 需要人工分析或选择安装，`1` 参数或执行错误。完整的 `result` 决策表和 `--json` 字段见 [SKILL.md](SKILL.md)。

应用补丁后**不需要重启 DSH**：默认 Web 组合挂载的 `dsh-client-hmr` 会在约 500ms 内检测到 `lib/client.js` 变化并自动热重载侧栏插件，也可以直接刷新页面。Skill 在 `apply` 成功（`APPLIED` / `ALREADY_PATCHED`）后会立即停止自动化，不会自动刷新页面、操作侧栏或检查浏览器存储；验证由你自行完成，有问题再通过对话调整。

用户自行检查时：首次生效后请重新取消固定一次，让此前从未持久化的状态写入浏览器 `localStorage`；刷新页面应保持。若 HMR 被禁用且刷新仍无效，再手动完全重启 DSH。

## 官方升级

正常升级或重装 `@deepseek-ai/dsh` 会替换侧栏运行文件，本地临时补丁通常随之消失。升级后先复现问题并运行 `status --json`：

- 官方已经修复：不要重新应用本 Skill 的补丁；验证后可删除临时键 `dsh.local-fix.sidebar-unpinned.v1`。
- 新版仍未修复：脚本会返回 `NEEDS_REVIEW`，Skill 说明了如何核对新源码并更新版本配方，然后再次安全应用。
- 仍返回 `NEEDS_REVIEW` 且 `versionMismatch: true`：文件还是旧补丁，但包版本已变化，先重装官方包确认来源。

详细步骤、安全边界、验证清单和配方格式见 [SKILL.md](SKILL.md)。

## 校验与测试

```sh
node --test tests
node scripts/fix.mjs selftest --json
```

测试只使用 Node 内置模块和临时 fixture，不会读取或修改真实 DSH 安装。

## 目录

| 文件 | 作用 |
|---|---|
| `SKILL.md` | DSH 工作流、决策表与官方升级退场说明 |
| `scripts/fix.mjs` | 三平台共用的发现、检测、校验、备份、应用脚本 |
| `recipes/*.json` | 已验证的官方版本配方；每个版本对应其运行时文件哈希 |
| `tests/fix.test.mjs` | 使用 `node:test` 的回归测试 |
