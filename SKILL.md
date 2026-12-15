---
name: dsh-sidebar-pin-fix
description: 修复 DSH 左侧边栏面板“取消固定后刷新又固定”的问题。脚本用 Node 编写，支持 Windows、macOS、Linux；仅在已知官方版本和文件哈希匹配时打一次性临时补丁，官方升级后可被覆盖，并保留重新分析新版的流程。
whenToUse: 用户反馈 DSH 侧边栏里的自动化任务、代码评审或其他全局面板取消固定后刷新回弹；或 DSH 升级后需要重新检查、重新应用这类临时持久化补丁。
---

# DSH 侧边栏取消固定回弹修复

本 Skill 解决一个已知问题：`dsh-client-ui-sidebar` 把“哪些面板被取消固定”只保存在内存中，刷新页面或重新加载客户端插件后列表清空，所有面板再次显示在侧栏；而它们本来仍可由“更多”菜单打开。

目标是做一个**可丢弃的本地临时补丁**，不是长期维护一个侧栏插件。官方更新应覆盖它。

## 安全边界

- 只改 `@deepseek-ai/dsh-client-ui-sidebar` 的运行时文件 `lib/client.js`。不新增插件、不改 profile 或 `cordis.patch.yml`、不使用会随安装重放的 `pnpm patch`、不注册启动钩子。
- 只支持可写的 npm/CLI 安装（当前 `DSH_INSTALL_DIR` 指向这种安装）。Desktop 的 `app.asar` 内部文件、只读系统目录和源码 checkout 不做原地修改；告知用户这些情况需要官方更新或走源码构建，不能强行照搬。
- `apply` 前必须核对包版本、规范化后的文件 SHA-256、原代码片段出现次数。任何一项不符就停手并重新分析，不能绕过校验。
- 不要从运行中的 DSH 任务内部终止 DSH 进程。写入后让用户完全重启 DSH，再刷新页面；仅刷新浏览器不会重新加载已经启动的服务端/客户端插件文件。
- 浏览器存储是**按浏览器、按访问源**保存的（协议、主机、端口都算源）。换浏览器、换端口或不同 profile 不会共享取消固定状态。

## 快速执行

以下命令在 Windows PowerShell/CMD、macOS、Linux 的 shell 中通用；`<本目录>` 是加载本 Skill 时给出的目录。

```text
node "<本目录>/scripts/fix.mjs" status
node "<本目录>/scripts/fix.mjs" apply
```

脚本先使用 `--install-dir`，其次用环境变量 `DSH_INSTALL_DIR`，最后尝试按平台自动查找。自动发现不唯一时会拒绝猜测，此时显式传入：

```text
node "<本目录>/scripts/fix.mjs" status --install-dir "<DSH 安装目录>"
node "<本目录>/scripts/fix.mjs" apply  --install-dir "<DSH 安装目录>"
```

如果 `node` 不在 PATH，可用 `DSH_NODE_EXECUTABLE` 指向的 Node。脚本只用 Node 内置模块，不依赖 PowerShell、Bash、Python 或第三方包。

### 根据 status 立即决策

| status 中的状态 | 含义 | 动作 |
|---|---|---|
| `PATCHED_LOCAL` | 该运行时文件已包含本方案的本地补丁 | 不重复应用；只验证页面行为。若这是刚升级后的状态，说明新官方文件没有被替换，应让用户重装官方包，不要继续沿用旧补丁。 |
| `READY_TO_PATCH` | 已知官方原版，版本、哈希、配方完全匹配 | 运行 `apply`，然后重启并做页面验证。 |
| `NEEDS_REVIEW` | 官方构建已变化，或文件已被其他补丁改动 | **不要 apply**。先判断官方是否已修；没修才按“新版重新分析”更新配方。 |

退出码：`0` 为成功、已打补丁或无操作；`2` 为需要人工判断（例如新版未匹配、多个安装）；其他非零为执行错误。

## 应用后的步骤

1. `apply` 会先完整校验和做 JS 语法检查，再备份并原子替换 `lib/client.js`。备份在同一个 `lib` 目录，名为 `client.js.local-pin-fix-<版本>-<时间>.bak`。
2. 让用户**完全退出并重新启动 DSH**，再刷新这个 DSH Web 页面。不要结束当前正在承载本会话的进程。
3. 浏览器刷新后首次行为仍是旧状态，因为以前从未保存过。重新取消固定“自动化任务”和“代码评审”等需要的面板各一次；此时它们应在“更多”菜单里。
4. 再刷新页面：它们应留在“更多”菜单，侧栏不显示。再从“更多”固定一个并刷新，应继续显示在侧栏。
5. 浏览器控制台的当前站点 `localStorage` 中，键 `dsh.local-fix.sidebar-unpinned.v1` 应包含未固定的面板 ID（当前为 `schedules`、`forge-review`）。值为无法解析的数据或存储被禁用时，补丁会退回内存模式，不阻断使用。

## 官方升级后如何退场

正常升级或重装 `@deepseek-ai/dsh` 会替换安装目录中的 `lib/client.js`，所以本地补丁和它旁边的备份通常一起消失，无需执行撤销脚本。

1. 升级后先实际复现用户的问题，并让 `status` 重新检查；不要因为新版本号就自动再次 `apply`。
2. 如果取消固定后刷新已能保持：官方已修复。不要再应用本 Skill 的补丁。确认官方自己的持久化工作正常后，可在当前站点控制台只清除本方案的过期键：

   ```js
   localStorage.removeItem("dsh.local-fix.sidebar-unpinned.v1")
   ```

   不要调用 `localStorage.clear()`，那会删除其他偏好。
3. 如果脚本仍报 `PATCHED_LOCAL` 而版本已升级：官方文件没有真正替换，先重装官方包并确认来源，再重新判断。
4. 如果新版仍未修复：按下面流程生成新配方，再应用。旧配方保留用于同版本/同哈希重装。

## 新版重新分析（仅 `NEEDS_REVIEW`）

`status` 会打印侧栏包目录、`lib/client.js` 路径和 `src/client/panel-pins.ts` 路径。以实际打印为准。

1. **先判断是否已修。** 实际从侧栏取消固定“自动化任务”或“代码评审”，刷新 DSH 页面，看是否仍回弹。仅“版本或哈希变化”不能证明有 bug，`NEEDS_REVIEW` 也不代表未修。
2. 检查当前官方源码：
   - `src/client/panel-pins.ts`：`createPanelPins` 是否仍用空数组初始化，`setPinned` 是否只改内存。
   - `src/client/index.ts`：`createPanelPins`、`entryPins`、`setPinned` 的接线。
   - `SidebarRoot.tsx` 中对 `unpinned.includes(id)` 和“更多”菜单的过滤。
   - README 中关于固定选择重置或持久化的说明。
   - 搜索 `localStorage`、`unpinned`、`entryPins`、持久化 store。必须确认读写的是**侧栏固定状态本身**；不要看到任意一个 `localStorage` 就认定已经修复。需要 DSH API 事实时可加载 `dsh-doc` Skill。
3. 如果官方已修：停止，不写补丁；按“官方升级后如何退场”清理即可。
4. 如果官方仍未修：新增一个配方，不改写旧配方。复制 `recipes/0.3.0-rc.2.json` 为新文件并更新：
   - `id`：唯一、可读，例如 `sidebar-pins-0.4.0`。
   - `packageVersion`：当前 `package.json` 的版本，必须完全一致。
   - `clientSha256`：`status` 输出的、**LF 归一化后**的 SHA-256。
   - `old`：当前官方 `lib/client.js` 中对应的原始片段，必须完整且恰好出现一次。
   - `patched`：替换后的片段。保持最小改动：初始状态安全读取浏览器存储；`setPinned` 只在有效变化时更新内存并把 `unpinned` 写回；`plugins` 永远不写入；解析或存储失败时退回空数组。
   - 配方格式是 JSON，换行在 JSON 字符串里写 `\n`；`old`、`patched` 中的其它代码照常使用反引号。不要改官方包版本号。

   继续使用专用键 `dsh.local-fix.sidebar-unpinned.v1`，不要模拟或复用官方可能的存储键；这样官方修复接管时不会读到本方案的旧状态。
5. 添加配方后先做无写入的全量校验：

   ```text
   node "<本目录>/scripts/fix.mjs" apply --dry-run
   ```

   通过后再 `apply`；随后按“应用后的步骤”重启、取消固定、刷新验证。若官方新实现需要不同的持久化机制或需要改多个文件，不要把复杂改动硬塞进这个仅替换单片段脚本；应停下来说明需要新的方案。

## 配方字段

`recipes/*.json` 是一个数组式目录，每个文件一项。脚本会读取全部 JSON 并检查必填字段、哈希格式、`id` 唯一，以及“版本 + 原始文件哈希”唯一。

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一配方标识。 |
| `packageVersion` | 是 | 精确匹配侧栏包版本。 |
| `clientSha256` | 是 | 官方 `lib/client.js` 转为 LF 后的 SHA-256，小写十六进制。 |
| `old` | 是 | 官方原版 `lib/client.js` 中的精确片段。 |
| `patched` | 是 | 替换后的精确片段。 |
| `description` | 建议 | 面向人阅读的简短说明，不参与匹配。 |

当前已带配方 `sidebar-pins-0.3.0-rc.2`，对应官方 `@deepseek-ai/dsh@0.3.0-rc.2` 的侧栏包。已验证：原片段只出现一次；打补丁后的 bundle 能通过 JS 解析；`PATCHED_LOCAL` 会阻止重复应用；未知版本/哈希会拒绝写入。
