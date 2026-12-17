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

在 DSH 中执行 `/dsh-sidebar-pin-fix`；Skill 只需运行一条命令：

```sh
node scripts/fix.mjs apply --json
```

**用户主动调用本 Skill 就表示问题仍存在**，所以不需要再做 UI 复现、页面操作或其他自动验证。`apply` 一次完成安装定位、状态判定和完整校验（版本、哈希、原片段唯一性、JS 语法、补丁行为自检、可写性预检），只有已知的官方未修原版才会备份、原子写入并回读校验。

- `APPLIED` / `ALREADY_PATCHED`：已修复或补丁已生效。无需重启 DSH（`dsh-client-hmr` 会自动热重载，刷新页面也可生效）；请刷新页面验证，有问题再反馈。Skill 到此停止，不自动刷新页面、不操作侧栏、不读写 `localStorage`，也不再运行任何额外验证。
- `NEEDS_REVIEW`：只读检查当前侧栏包源码是否仍为纯内存固定；官方已修则停止，仍是旧问题则新增版本配方后重跑一次 `apply --json`。
- `AMBIGUOUS_INSTALL`：从 `candidates` 取路径，用 `--install-dir "<路径>"` 重跑一次。
- `INSTALL_NOT_FOUND`：仅支持可写 npm/CLI 安装；Desktop `app.asar`、只读系统目录、源码 checkout 不做原地修改。

安装定位顺序：`--install-dir` > `DSH_INSTALL_DIR` > 自动发现；自动发现多个安装时拒绝猜测。`node` 不在 PATH 时用 `DSH_NODE_EXECUTABLE`。脚本的 `status`、`--dry-run`、`selftest` 命令仅用于脚本开发或事故排查，日常修复不需要运行。

当前仓库带有 `0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4` 三个配方。完整流程、配方字段与安全边界见 [SKILL.md](SKILL.md)。

## 官方升级

正常升级或重装 `@deepseek-ai/dsh` 会替换侧栏运行文件 `lib/client.js`，本地补丁和 `.bak` 备份通常随之消失。若升级后问题再次出现，再次执行 `/dsh-sidebar-pin-fix` 即可：已知版本会直接应用；新版本由 Skill 只读检查源码，确认官方尚未修复后新增配方并应用。

若源码确认官方已修复，不要应用补丁；可让用户自行在当前站点控制台只删除专用键（不要 `localStorage.clear()`）：

```js
localStorage.removeItem("dsh.local-fix.sidebar-unpinned.v1")
```

## 开发测试

仅修改 `scripts/fix.mjs` 本身时需要运行开发回归测试（Node 内置模块 + 临时 fixture，不读取或修改真实安装）：

```sh
node --test tests/
```

## 目录

| 文件 | 作用 |
|---|---|
| `SKILL.md` | 精简执行流程、配方生成与安全边界 |
| `scripts/fix.mjs` | 三平台共用的发现、检测、校验、备份、应用脚本 |
| `recipes/*.json` | 已验证的官方版本配方；每个版本对应其运行时文件哈希 |
| `tests/fix.test.mjs` | 使用 `node:test` 的回归测试 |
