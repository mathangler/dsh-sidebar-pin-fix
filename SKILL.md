---
name: dsh-sidebar-pin-fix
description: 修复 DSH 左侧边栏面板“取消固定后刷新又固定”的问题。单条 Node 命令完成安装定位、状态判定、完整校验和临时补丁写入；只在已知官方版本和文件哈希匹配时生效，官方升级后可被覆盖，并保留重新分析新版的流程。应用成功后停止自动化，由用户自行检查页面。
whenToUse: 用户反馈 DSH 侧边栏里的自动化任务、代码评审或其他全局面板取消固定后刷新回弹；或 DSH 升级后需要重新检查、重新应用这类临时持久化补丁。
---

# DSH 侧边栏取消固定回弹修复

本 Skill 解决一个已知问题：`dsh-client-ui-sidebar` 把“哪些面板被取消固定”只保存在内存中，刷新页面或重新加载客户端插件后列表清空，所有面板再次显示在侧栏；而它们本来仍可由“更多”菜单打开。

目标是做一个**可丢弃的本地临时补丁**，不是长期维护一个侧栏插件。官方更新应覆盖它。

## 安全边界

- 只改 `@deepseek-ai/dsh-client-ui-sidebar` 的运行时文件 `lib/client.js`。不新增插件、不改 profile 或 `cordis.patch.yml`、不使用会随安装重放的 `pnpm patch`、不注册启动钩子。
- 只支持可写的 npm/CLI 安装（当前 `DSH_INSTALL_DIR` 指向这种安装）。Desktop 的 `app.asar` 内部文件、只读系统目录和源码 checkout 不做原地修改；告知用户这些情况需要官方更新或走源码构建，不能强行照搬。
- `apply` 内置全部校验：包版本、LF 归一化后的文件 SHA-256、原代码片段出现次数、补丁 JS 语法、补丁行为自检和写入权限。任何一项不符就返回 `NEEDS_REVIEW` 并停止，**不会写入**；不能绕过脚本手工写入。
- 不要从运行中的 DSH 任务内部终止 DSH 进程。Web 组合默认挂载 `dsh-client-hmr`：`apply` 的原子替换会被它在约 500ms 内检测到并自动热重载侧栏插件，**默认无需重启 DSH**（见“生效机制”）。只有 HMR 不可用且刷新后仍无效时，才请用户手动完全重启 DSH；不要结束当前承载会话的进程。
- 浏览器存储是**按浏览器、按访问源**保存的（协议、主机、端口都算源）。换浏览器、换端口或不同 profile 不会共享取消固定状态。
- **修改完成后不做自动验证。** `apply` 返回 `APPLIED` 或 `ALREADY_PATCHED` 就停止自动化：不要自动刷新页面、操作侧栏、取消/固定面板、读取或改写 `localStorage`，也不要等待、轮询或运行页面检查脚本。把结果、生效方式和备份路径告诉用户，由用户自行检查确认；用户反馈问题后再通过对话调整。

## 快速执行（首选一条命令）

以下命令在 Windows PowerShell/CMD、macOS、Linux 的 shell 中通用；`<本目录>` 是加载本 Skill 时给出的目录。

```text
node "<本目录>/scripts/fix.mjs" apply --json
```

`apply` 不是“盲目写入”。它在一个进程内依次完成：定位安装 → 判定状态 → 校验版本/哈希/唯一片段 → JS 语法解析 → 补丁行为自检 → 可写性预检 → 备份 → 原子替换 → 回读校验。只有 `READY_TO_PATCH` 才会写入；`PATCHED_LOCAL` 是安全空操作；`NEEDS_REVIEW` 返回退出码 2 且不写入任何文件。因此**不需要先跑 `status`**，直接运行 `apply` 即可；命令可安全重试、幂等。`APPLIED` 后也无需重启 DSH，侧栏插件会由 `client-hmr` 自动热重载（失败回退见“生效机制”）。**`APPLIED` / `ALREADY_PATCHED` 后立即停止自动化：不要刷新页面、操作侧栏、检查或写入 `localStorage`，把结果交给用户自行确认；用户反馈问题后再继续。**

`--json` 在成功和出错时都输出可解析的 JSON，主要字段：`ok`、`command`、`result`、`exitCode`、`state`、`next`、`recipeId`、`version`、`clientSha256`、`patchedSha256`、`oldOccurrences`、`issues`、`versionMismatch`、`backupPath`。`state` 是当前磁盘状态（`APPLIED` 后为 `PATCHED_LOCAL`），`result` 是本次动作的结果。

安装定位顺序：`--install-dir` > 环境变量 `DSH_INSTALL_DIR` > 自动发现。自动发现不唯一时返回 `AMBIGUOUS_INSTALL`，`candidates` 列出全部候选项；从候选中明确指定一个后重跑：

```text
node "<本目录>/scripts/fix.mjs" apply --json --install-dir "<DSH 安装目录>"
```

如果 `node` 不在 PATH，可用 `DSH_NODE_EXECUTABLE` 指向的 Node。脚本只用 Node 内置模块，不依赖 PowerShell、Bash、Python 或第三方包。

其他命令只在需要时使用：

```text
node "<本目录>/scripts/fix.mjs" status --json          # 只读诊断，不写入
node "<本目录>/scripts/fix.mjs" apply --dry-run --json # 完整校验，不建备份、不写入
node "<本目录>/scripts/fix.mjs" selftest --json        # 离线检查全部配方，不读取安装
```

### 根据 result / 退出码直接决策

| 退出码 | result | 含义 | 立即执行 |
|---|---|---|---|
| 0 | `APPLIED` | 已校验、备份、原子写入并回读一致（`state` 此时为 `PATCHED_LOCAL`） | **停止自动化**；报告结果与备份路径，由用户自行检查页面（见“修改完成后：交给用户检查”） |
| 0 | `ALREADY_PATCHED` | 文件已是当前版本已知配方的完整补丁输出 | 不重复写入；同样**停止自动化**，交给用户自行检查 |
| 0 | `DRY_RUN_OK` | 仅 `--dry-run`：完整校验通过，未写入、未建备份 | 去掉 `--dry-run` 再运行 `apply` |
| 0 | `READY_TO_PATCH` / `PATCHED_LOCAL` | `status` 的只读检查结果 | READY 时运行 `apply`；PATCHED 时停止并把结果交给用户，不自动验证 |
| 2 | `NEEDS_REVIEW` | 不是已知官方原版、配方校验失败、只读安装，或版本不匹配的旧补丁残留；看 `next` 与 `issues` | **不要写入**；按 `next` 处理或进入“新版重新分析” |
| 2 | `AMBIGUOUS_INSTALL` | 自动发现多个安装 | 从 `candidates` 选一个，用 `--install-dir` 重跑 |
| 2 | `INSTALL_NOT_FOUND` | 找不到可写的 npm/CLI 安装 | 向用户确认路径；Desktop、只读系统目录、源码 checkout 不支持原地修改 |
| 2 | `SELFTEST_FAILED` | 配方自身没有通过离线自检 | 不写入；先修正配方 |
| 1 | `ERROR`、`SOURCE_CHANGED`、`BACKUP_FAILED`、`WRITE_FAILED`、`WRITE_VERIFY_FAILED` | 参数、读取、并发修改或写入错误；看 `error` | 按 `error` 修正后重试；不要绕过脚本手工写入 |

补充：

- 所有命令的退出码含义统一：`0` = 已知状态/已完成/无需操作；`2` = 需要人工分析、修正配方或选择安装；`1` = 参数或执行错误。
- `result` 为 `NEEDS_REVIEW` 且 `versionMismatch: true`：文件仍是旧配方的补丁输出但包版本已变化，说明官方文件没有被真正替换。让用户先重装官方包并确认来源，不要继续沿用旧补丁。
- 只有 `status` 会返回 `READY_TO_PATCH` / `PATCHED_LOCAL` 作为 `result`；`apply` 的 `result` 是 `APPLIED` / `ALREADY_PATCHED` / `DRY_RUN_OK` / `NEEDS_REVIEW`。
- 在 `apply` 成功前不要手工编辑 `lib/client.js`；任何手工改动都会使哈希不匹配，后续 `status` 只会报 `NEEDS_REVIEW`。
- `APPLIED` 之后的页面验证由用户完成；不要因为想确认结果而自动刷新、操作 UI 或读取浏览器存储。

### 生效机制（为什么不用重启）

- DSH 0.3.0-rc.2 与 rc.3 的 `dsh-web-app` Web 组合都挂载了 `@deepseek-ai/dsh-client-hmr`。它的 Host 端对所有 client bundle 做 stat 轮询（`pollIntervalMs` 默认 500ms）；`apply` 的原子替换会改变 `mtime`/`ctime`/`size`，因此会被识别。
- 变化后 `clientModules.rebuilt(id)` 重新读取 bundle、更新 revision 和图，并通过 `pluginEvents` 推送 `rebuilt` 帧；已打开页面的 `entries.reload(id, rev)` 会重新执行 bundle 并重挂载该插件。没有打开页面时，下次页面加载会拿到新图。
- 因此 `apply` 成功后**不需要重启 DSH**：已打开的页面会自动热重载，用户刷新页面也能加载新图。这里只说明生效机制；不要由程序自动等待或验证，验证由用户完成。
- 回退：若用户反馈在约 2 秒后刷新仍是旧行为（或 `client-hmr` 被禁用/未挂载、事件流断连），再请用户手动完全退出并重启 DSH。此时仅刷新浏览器可能不够，因为 Host 在内存里保存了 bundle 快照。

## 修改完成后：交给用户检查（不要自动验证）

`apply` 返回 `APPLIED` 或 `ALREADY_PATCHED` 后，Skill 的自动流程到此结束。**不要自动刷新页面、操作侧栏、取消/固定面板、读取或改写浏览器 `localStorage`，也不要等待 HMR、轮询或运行任何页面验证脚本。** 直接向用户报告：

- 修改结果与 `recipeId`（若为 `APPLIED`，同时给出 `backupPath`）。
- 无需重启 DSH；`client-hmr` 会自动热重载该插件，用户刷新页面也可生效（见“生效机制”）。
- 请用户自行检查页面效果；如有问题，再通过对话继续调整。

然后结束本轮，等用户确认或反馈。

以下是**用户自行检查时**可以参考的步骤，不是程序要自动执行的步骤：

1. 修改完成后等待约 1 秒，或刷新一次 DSH Web 页面，让新代码生效。
2. 首次生效时 `localStorage` 还没有记录，所以第一次仍显示旧的固定状态。重新取消固定“自动化任务”和“代码评审”等需要的面板各一次；此时它们应在“更多”菜单里。
3. 刷新页面：它们应留在“更多”菜单，侧栏不显示。再从“更多”固定一个并刷新，应继续显示在侧栏。
4. 浏览器控制台当前站点的 `localStorage` 中，键 `dsh.local-fix.sidebar-unpinned.v1` 应包含未固定的面板 ID（当前为 `schedules`、`forge-review`）。可运行：

   ```js
   JSON.parse(localStorage.getItem("dsh.local-fix.sidebar-unpinned.v1") || "[]")
   ```

   值为无法解析的数据或存储被禁用时，补丁会退回内存模式，不阻断使用。

5. 若等待约 2 秒并刷新一次后仍是旧行为，再考虑手动完全退出并重启 DSH（见“生效机制”的回退）；不要结束当前承载本会话的 DSH 进程。

`apply` 已把原文件备份在同一个 `lib` 目录，名为 `client.js.local-pin-fix-<版本>-<时间>.bak`；输出中的 `backupPath` 是实际路径。

## 官方升级后如何退场

正常升级或重装 `@deepseek-ai/dsh` 会替换安装目录中的 `lib/client.js`，所以本地补丁和它旁边的备份通常一起消失，无需执行撤销脚本。

1. 升级后先实际复现用户的问题，再运行 `status --json`（或 `apply --dry-run --json`）；不要因为新版本号就自动再次 `apply`。
2. 如果取消固定后刷新已能保持：官方已修复。不要再应用本 Skill 的补丁。确认官方自己的持久化工作正常后，可在当前站点控制台只清除本方案的过期键：

   ```js
   localStorage.removeItem("dsh.local-fix.sidebar-unpinned.v1")
   ```

   不要调用 `localStorage.clear()`，那会删除其他偏好。
3. 如果脚本报 `NEEDS_REVIEW` 且 `versionMismatch: true`（文件还是旧配方的补丁输出，但包版本已经变了）：官方文件没有真正替换，先重装官方包并确认来源，再重新判断；不要继续沿用旧补丁。
4. 如果新版仍未修复：按下面流程生成新配方，再应用。旧配方保留用于同版本/同哈希重装。

## 新版重新分析（仅 NEEDS_REVIEW）

`status --json` 会给出侧栏包目录、`clientPath`、`sourceFile` 路径和 LF 归一化哈希，以实际输出为准。先分清是被测安装不可写、旧补丁残留，还是官方构建确实变了（看 `issues`、`versionMismatch`、`next`）。

1. **先判断是否已修。** 实际从侧栏取消固定“自动化任务”或“代码评审”，刷新 DSH 页面，看是否仍回弹。仅“版本或哈希变化”不能证明有 bug，`NEEDS_REVIEW` 也不代表未修。
2. 检查当前官方源码：
   - `src/client/panel-pins.ts`：`createPanelPins` 是否仍用空数组初始化，`setPinned` 是否只改内存。
   - `src/client/index.ts`：`createPanelPins`、`entryPins`、`setPinned` 的接线。
   - `SidebarRoot.tsx` 中对 `unpinned.includes(id)` 和“更多”菜单的过滤。
   - README 中关于固定选择重置或持久化的说明。
   - 搜索 `localStorage`、`unpinned`、`entryPins`、持久化 store。必须确认读写的是**侧栏固定状态本身**；不要看到任意一个 `localStorage` 就认定已经修复。需要 DSH API 事实时可加载 `dsh-doc` Skill。
3. 如果官方已修：停止，不写补丁；按“官方升级后如何退场”清理即可。
4. 如果官方仍未修：新增一个配方，不改写旧配方。复制现有配方（例如 `recipes/0.3.0-rc.3.json`）为新文件并更新：
   - `id`：唯一、可读，例如 `sidebar-pins-0.4.0`。
   - `packageVersion`：当前 `package.json` 的版本，必须完全一致。
   - `clientSha256`：`status` 输出的、**LF 归一化后**的 SHA-256。
   - `old`：当前官方 `lib/client.js` 中对应的原始片段，必须完整且恰好出现一次。
   - `patched`：替换后的片段。保持最小改动：初始状态安全读取浏览器存储；`setPinned` 只在有效变化时更新内存并把 `unpinned` 写回；`plugins` 永远不写入；解析或存储失败时退回空数组。必须保留专用键常量和 `readLocalPins`、`writeLocalPins` 函数名，脚本会用它们做行为自检。
   - 配方格式是 JSON，换行在 JSON 字符串里写 `\n`；`old`、`patched` 中的其它代码照常使用反引号。不要改官方包版本号。

   继续使用专用键 `dsh.local-fix.sidebar-unpinned.v1`，不要模拟或复用官方可能的存储键；这样官方修复接管时不会读到本方案的旧状态。
5. 添加配方后先做离线自检和无写入的全量校验：

   ```text
   node "<本目录>/scripts/fix.mjs" selftest --json
   node "<本目录>/scripts/fix.mjs" apply --dry-run --json
   ```

   两者都为退出码 0 后再 `apply`；`apply` 成功后立即停止自动化，把结果与备份路径交给用户自行检查（见“修改完成后：交给用户检查”），不要自动等待、刷新页面或验证。若官方新实现需要不同的持久化机制或需要改多个文件，不要把复杂改动硬塞进这个仅替换单片段脚本；应停下来说明需要新的方案。

### 状态是怎么判定的

- `READY_TO_PATCH`：包版本与 `packageVersion` 相同、LF 归一化哈希等于 `clientSha256`，并且 `old` 恰好出现一次、补丁可通过 JS 解析、补丁行为自检通过、安装可写。
- `PATCHED_LOCAL`：把当前文件中的 `patched` 片段反向替换回 `old` 后，重新计算的 SHA-256 必须等于该版本配方的 `clientSha256`。这是整段补丁输出的精确匹配，不依赖零散字符串标记；任何手工改动都会变成 `NEEDS_REVIEW`。
- `NEEDS_REVIEW`：以上都不满足。

## 配方字段

`recipes/*.json` 是一个数组式目录，每个文件一项。脚本会读取全部 JSON 并检查必填字段、哈希格式、`id` 唯一、“版本 + 原始文件哈希”唯一、`old` 与 `patched` 不同、`patched` 使用专用键并包含 `readLocalPins`/`writeLocalPins`。

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一配方标识。 |
| `packageVersion` | 是 | 精确匹配侧栏包版本。 |
| `clientSha256` | 是 | 官方 `lib/client.js` 转为 LF 后的 SHA-256，小写十六进制。 |
| `old` | 是 | 官方原版 `lib/client.js` 中的精确片段。 |
| `patched` | 是 | 替换后的精确片段。 |
| `description` | 建议 | 面向人阅读的简短说明，不参与匹配。 |

当前已带 `sidebar-pins-0.3.0-rc.2`、`sidebar-pins-0.3.0-rc.3` 两个配方，均可通过 `selftest --json`。

## 校验与测试

修改脚本或配方后运行（只依赖 Node）：

```text
node "<本目录>/scripts/fix.mjs" selftest --json
node --test "<本目录>/tests"
```

`selftest` 会编译每个配方的 `patched` 并用最小 mock 执行：取消固定写入、重新加载恢复、重新固定写回、`plugins` 过滤、无效存储回退、存储异常回退。`tests/` 使用临时 fixture 覆盖 `READY_TO_PATCH`、`PATCHED_LOCAL`、`NEEDS_REVIEW`、dry-run、重复 apply、片段不唯一、只读目录、符号链接、CRLF、安装定位优先级与 JSON 错误输出。
