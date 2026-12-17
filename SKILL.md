---
name: dsh-sidebar-pin-fix
description: 修复 DSH 左侧边栏面板“取消固定后刷新又固定”的问题。用户主动调用即表示问题仍存在：直接校验并打临时补丁；版本未知时先只读检查代码，确认仍有问题才新增配方。成功后交给用户验证。
whenToUse: 用户执行 /dsh-sidebar-pin-fix，或反馈侧栏“自动化任务”“代码评审”等全局面板取消固定后刷新回弹，或 DSH 升级后该问题复现。
---

# DSH 侧边栏取消固定回弹修复

`dsh-client-ui-sidebar` 把“哪些面板被取消固定”只保存在内存中，刷新页面或重载后恢复成全固定。本 Skill 为可写的 npm/CLI 安装打一次性临时补丁，只改侧栏包运行时 `lib/client.js`；官方更新会覆盖它。

## 执行流程（保持最短）

**用户主动调用本 Skill 就说明问题仍存在。** 不要再复现问题，不要操作浏览器或页面，不要重启 DSH，也不要例行运行 `status`、`--dry-run`、`selftest`、测试套件或额外检查命令。

1. 运行一次：

   ```text
   node "<本目录>/scripts/fix.mjs" apply --json
   ```

   `apply` 内置全部校验，只有已知的官方未修版本才会写入：版本/哈希/原片段唯一性/JS 语法/补丁行为自检/可写性预检 → 备份 → 原子写入 → 回读校验。

2. 按 `result` 立即处理：
   - **`APPLIED` / `ALREADY_PATCHED`**：已修复。用一两句话回复：“已修复（补丁已生效），无需重启 DSH，请刷新页面验证；有问题再反馈。”然后停止。**不要**自动刷新页面、操作侧栏、读写 `localStorage`、等待 HMR 或运行任何验证/测试；等用户验证反馈即可。
   - **`NEEDS_REVIEW`**：只读检查代码，判断问题是否仍在：
     - 看当前侧栏包 `src/client/panel-pins.ts`（或 `lib/client.js` 对应片段）：`createPanelPins` 是否仍以空数组初始化 `unpinned`、`setPinned` 是否只改内存、固定状态是否没有持久化。
     - 若已有侧栏固定状态持久化：官方已修，不写补丁，简短告知用户并停止。
     - 若仍是纯内存固定：新增配方（见下），然后直接重跑一次 `node "<本目录>/scripts/fix.mjs" apply --json`；成功后按上一条交给用户验证。
     - 若是 `versionMismatch: true`（文件是旧版补丁输出而包版本已变）、`issues` 提示只读或配方失效等：按 `next` / `issues` 处理，不绕过校验，不要重复应用旧补丁。
   - **`AMBIGUOUS_INSTALL`**：从 `candidates` 选正确安装，加 `--install-dir "<路径>"` 重跑一次。
   - **`INSTALL_NOT_FOUND`**：告知用户只支持可写 npm/CLI 安装；Desktop `app.asar`、只读系统目录、源码 checkout 不支持原地修改。可传 `--install-dir` 重试。
   - **`ERROR` / 退出码 1**：按 `error` 修正后重试一次；不要手工绕过校验写入。

安装定位顺序：`--install-dir` > `DSH_INSTALL_DIR` > 自动发现；多个安装会拒绝猜测。`node` 不在 PATH 时用 `DSH_NODE_EXECUTABLE`。

## 新增配方（仅 NEEDS_REVIEW 且代码确认仍未修）

复制 `recipes/` 中一个现有配方为新 JSON 文件，只改以下内容；不改写旧配方，不改官方包版本号：

- `id`：唯一标识，如 `sidebar-pins-0.4.0`。
- `packageVersion`：与当前侧栏包 `package.json` 的 `version` 完全一致。
- `description`：简短说明。
- `clientSha256`：当前官方 `lib/client.js` 归一化为 LF 后的 SHA-256（可用 `apply --json` 输出里的 `clientSha256`）。
- `old`：当前官方 `lib/client.js` 中对应原始片段的精确文本，必须完整且恰好出现一次。
- `patched`：替换后的精确片段，保持最小改动：
  - 初始 `unpinned` 从浏览器 `localStorage` 安全读取；解析失败、非数组或存储异常时退回 `[]`；
  - `setPinned` 只在有效变化时更新内存并把 `unpinned` 写回，`plugins` 永远不写入；
  - 保留专用键 `const LOCAL_PIN_KEY=\`dsh.local-fix.sidebar-unpinned.v1\`;` 以及 `function readLocalPins()`、`function writeLocalPins()` 的函数名，脚本会用它们做行为自检；
  - 不要模拟或复用官方可能的存储键。
- JSON 字符串里的换行写 `\n`，其它代码照常使用反引号。

添加后直接重跑一次 `apply --json` 即可；其中的内置校验同时完成配方语法与行为自检，**不需要**先跑 `selftest`、`--dry-run` 或测试套件。

## 为什么不用重启 DSH

DSH `0.3.0-rc.2` / `rc.3` / `rc.4` 的 Web 组合都挂载了 `@deepseek-ai/dsh-client-hmr`：宿主每 500ms stat 轮询各 client bundle，`apply` 的原子替换会改变文件的 mtime/ctime/size，触发 `rebuilt()` 并通过 `pluginEvents` 推送；已打开页面会自动重载侧栏插件，刷新页面也能加载新图。只有用户之后反馈刷新仍无效时，才建议用户手动完全退出并重启 DSH 作为回退；不要在当前任务里终止 DSH 进程。

## 安全边界

- 只改 `@deepseek-ai/dsh-client-ui-sidebar` 的 `lib/client.js`。不新增插件、不改 profile 或 `cordis.patch.yml`、不使用 `pnpm patch`、不注册启动钩子。
- 仅支持可写 npm/CLI 安装；Desktop `app.asar`、只读系统目录和源码 checkout 不做原地修改。
- 不绕过脚本校验手工写入；不改写旧配方；不结束当前承载会话的 DSH 进程。
- 浏览器存储按浏览器和访问源隔离；换浏览器或改端口不会共享取消固定状态。
- 修改完成后不做自动验证：页面验证由用户自行完成，有问题再通过对话调整。

## 官方已修复后的清理（可选）

若源码检查确认官方已持久化固定状态，不要应用本补丁。可让用户自行在当前站点控制台只删除专用键（不要 `localStorage.clear()`）：

```js
localStorage.removeItem("dsh.local-fix.sidebar-unpinned.v1")
```

正常升级/重装会替换 `lib/client.js`，本地补丁通常随 `.bak` 一并消失。

## 仅在修改脚本本身时

`tests/` 是 `scripts/fix.mjs` 的开发回归测试，用 `node --test tests/`；日常修复或新增配方后不需要自动运行测试套件。
