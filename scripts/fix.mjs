#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-sidebar'
const LOCAL_KEY = 'dsh.local-fix.sidebar-unpinned.v1'
const LOCAL_MARKER = 'const LOCAL_PIN_KEY=`' + LOCAL_KEY + '`;'
const SCRIPT_PATH = fileURLToPath(import.meta.url)
const RECIPE_DIR = path.join(path.dirname(SCRIPT_PATH), '..', 'recipes')

const EXIT_OK = 0
const EXIT_ERROR = 1
const EXIT_REVIEW = 2

const USAGE = `用法：
  node fix.mjs apply    [--install-dir <DSH安装目录>] [--package-dir <侧栏包目录>] [--dry-run] [--json]
  node fix.mjs status   [--install-dir <DSH安装目录>] [--package-dir <侧栏包目录>] [--json]
  node fix.mjs selftest [--json]

apply    一条命令完成发现、状态判定、完整校验和写入；推荐直接运行，不需要先跑 status。
         READY_TO_PATCH 才会写入；PATCHED_LOCAL 为空操作；NEEDS_REVIEW 返回 2 且不写入。
status   只读检查，输出 READY_TO_PATCH / PATCHED_LOCAL / NEEDS_REVIEW。
selftest 离线自检全部配方的补丁片段与行为（不读取 DSH 安装）。

--dry-run  只做 apply 的完整校验（含可写性），不创建备份、不写入。
--json     输出带稳定字段的 JSON（出错时也输出 JSON）。
安装定位顺序：--install-dir > 环境变量 DSH_INSTALL_DIR > 自动发现；自动发现不唯一时拒绝猜测。

退出码：0 = 已知状态/已完成/无需操作；2 = 需要人工分析、修正配方或选择安装；1 = 参数或执行错误。
`

class FixError extends Error {
  constructor(message, code = EXIT_ERROR, extra = {}) {
    super(message)
    this.name = 'FixError'
    this.code = code
    Object.assign(this, extra)
  }
}

function fail(message, code = EXIT_ERROR, extra = {}) {
  throw new FixError(message, code, extra)
}

function parseCli(argv) {
  const options = {
    command: 'status',
    dryRun: false,
    json: false,
    installDir: undefined,
    packageDir: undefined,
    help: false,
  }
  let commandSeen = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (arg === 'status' || arg === 'apply' || arg === 'selftest') {
      if (commandSeen) fail(`重复的命令：${arg}`)
      options.command = arg
      commandSeen = true
      continue
    }
    if (arg === '--json') {
      options.json = true
      continue
    }
    if (arg === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (arg === '--install-dir' || arg === '--package-dir') {
      const value = argv[++index]
      if (!value) fail(`${arg} 后面缺少路径`)
      if (arg === '--install-dir') options.installDir = value
      else options.packageDir = value
      continue
    }
    if (arg.startsWith('--install-dir=')) {
      options.installDir = arg.slice('--install-dir='.length)
      if (!options.installDir) fail('--install-dir 后面缺少路径')
      continue
    }
    if (arg.startsWith('--package-dir=')) {
      options.packageDir = arg.slice('--package-dir='.length)
      if (!options.packageDir) fail('--package-dir 后面缺少路径')
      continue
    }
    fail(`无法识别的参数：${arg}\n\n${USAGE}`)
  }
  if (options.help) return options
  if (options.dryRun && options.command !== 'apply') fail('--dry-run 只能与 apply 一起使用')
  if (options.installDir && options.packageDir) fail('--install-dir 与 --package-dir 不能同时使用')
  if (options.command === 'selftest' && (options.installDir || options.packageDir)) {
    fail('selftest 只检查配方文件，不接受安装路径参数')
  }
  return options
}

function canonicalPath(target) {
  const absolute = path.resolve(target)
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

function sidebarPackageIn(installDir) {
  const direct = path.join(installDir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-sidebar')
  if (existsSync(path.join(direct, 'package.json'))) return canonicalPath(direct)
  try {
    const anchor = path.join(installDir, 'package.json')
    const resolved = createRequire(anchor).resolve(`${PACKAGE_NAME}/package.json`)
    return canonicalPath(path.dirname(resolved))
  } catch {
    return undefined
  }
}

function addInstallCandidate(target, found) {
  const installDir = canonicalPath(target)
  if (!existsSync(installDir)) return
  const packageDir = sidebarPackageIn(installDir)
  if (!packageDir) return
  const manifestFile = path.join(packageDir, 'package.json')
  try {
    const manifest = readJson(manifestFile)
    if (manifest.name !== PACKAGE_NAME) return
  } catch {
    return
  }
  found.set(installDir, packageDir)
}

function addNodeModulesRoot(modulesDir, found) {
  if (!modulesDir) return
  addInstallCandidate(path.join(modulesDir, '@deepseek-ai', 'dsh'), found)
}

function addNodeExecutable(nodeExecutable, found) {
  if (!nodeExecutable) return
  const binDir = path.dirname(nodeExecutable)
  if (process.platform === 'win32') {
    addNodeModulesRoot(path.join(binDir, 'node_modules'), found)
  } else {
    addNodeModulesRoot(path.resolve(binDir, '..', 'lib', 'node_modules'), found)
    addNodeModulesRoot(path.resolve(binDir, '..', 'node_modules'), found)
  }
}

function addVersionedNodeRoots(parent, suffix, found) {
  if (!existsSync(parent)) return
  let entries
  try {
    entries = readdirSync(parent, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    addNodeModulesRoot(path.join(parent, entry.name, ...suffix), found)
  }
}

function autoInstallCandidates() {
  const found = new Map()
  const home = homedir()
  const env = process.env

  addNodeExecutable(process.execPath, found)
  addNodeExecutable(env.DSH_NODE_EXECUTABLE, found)

  for (const prefix of [env.npm_config_prefix, env.NVM_BIN ? path.dirname(env.NVM_BIN) : undefined]) {
    if (!prefix) continue
    addNodeModulesRoot(process.platform === 'win32' ? path.join(prefix, 'node_modules') : path.join(prefix, 'lib', 'node_modules'), found)
  }

  const commonRoots = process.platform === 'win32'
    ? [
        path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules'),
        path.join(env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'node_modules'),
      ]
    : [
        '/opt/homebrew/lib/node_modules',
        '/usr/local/lib/node_modules',
        '/usr/lib/node_modules',
        path.join(home, '.npm-global', 'lib', 'node_modules'),
        path.join(home, '.local', 'lib', 'node_modules'),
      ]
  for (const root of commonRoots) addNodeModulesRoot(root, found)

  const pnpmHome = env.PNPM_HOME ?? (process.platform === 'win32'
    ? path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'pnpm')
    : path.join(home, '.local', 'share', 'pnpm'))
  addVersionedNodeRoots(path.join(pnpmHome, 'global'), ['node_modules'], found)

  if (process.platform !== 'win32') addVersionedNodeRoots(path.join(home, '.nvm', 'versions', 'node'), ['lib', 'node_modules'], found)

  if (found.size === 0) {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const result = spawnSync(npm, ['root', '-g'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    if (!result.error && result.status === 0) addNodeModulesRoot(result.stdout.trim(), found)
  }

  return found
}

function resolvePackage(options) {
  if (options.packageDir) {
    const packageDir = canonicalPath(options.packageDir)
    if (!existsSync(path.join(packageDir, 'package.json'))) {
      fail(`不是有效的侧栏包目录：${options.packageDir}`)
    }
    return { packageDir, installDir: undefined }
  }

  const explicitInstall = options.installDir ?? process.env.DSH_INSTALL_DIR
  if (explicitInstall) {
    const installDir = canonicalPath(explicitInstall)
    const packageDir = sidebarPackageIn(installDir)
    if (!packageDir) {
      fail(`在安装目录中找不到 ${PACKAGE_NAME}：${installDir}`, EXIT_REVIEW, {
        result: 'INSTALL_NOT_FOUND',
        next: '确认 --install-dir 指向 npm/CLI 版 @deepseek-ai/dsh 的安装目录；不要指向 Desktop 的 app.asar 或源码 checkout。',
      })
    }
    return { packageDir, installDir }
  }

  const candidates = autoInstallCandidates()
  if (candidates.size === 0) {
    fail('未找到 DSH 安装。请传入 --install-dir <DSH安装目录>，或设置 DSH_INSTALL_DIR 后重试。', EXIT_REVIEW, {
      result: 'INSTALL_NOT_FOUND',
      next: '只支持可写的 npm/CLI 安装；Desktop app.asar、只读系统目录和源码 checkout 不能原地打补丁。',
    })
  }
  if (candidates.size > 1) {
    const dirs = [...candidates.keys()].sort()
    const lines = dirs.map(dir => `  - ${dir}`).join('\n')
    fail(`找到多个 DSH 安装，拒绝猜测：\n${lines}\n请用 --install-dir 明确指定。`, EXIT_REVIEW, {
      result: 'AMBIGUOUS_INSTALL',
      candidates: dirs,
      next: '用 --install-dir 从 candidates 中明确指定一个后重试。',
    })
  }
  const [installDir, packageDir] = [...candidates.entries()][0]
  return { packageDir, installDir }
}

function readRecipes() {
  if (!existsSync(RECIPE_DIR)) fail(`缺少配方目录：${RECIPE_DIR}`)
  const recipes = []
  const ids = new Set()
  const fingerprints = new Set()
  for (const name of readdirSync(RECIPE_DIR).filter(name => name.endsWith('.json')).sort()) {
    let recipe
    try {
      recipe = readJson(path.join(RECIPE_DIR, name))
    } catch (error) {
      fail(`无法读取配方 ${name}：${error.message}`)
    }
    if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) fail(`配方 ${name} 必须是 JSON 对象`)
    for (const key of ['id', 'packageVersion', 'clientSha256', 'old', 'patched']) {
      if (typeof recipe[key] !== 'string' || recipe[key].length === 0) fail(`配方 ${name} 缺少字符串字段 ${key}`)
    }
    if (!/^[a-f0-9]{64}$/i.test(recipe.clientSha256)) fail(`配方 ${name} 的 clientSha256 无效`)
    if (recipe.old === recipe.patched) fail(`配方 ${name} 的 old 与 patched 相同`)
    if (!recipe.patched.includes(LOCAL_MARKER)) fail(`配方 ${name} 的 patched 没有使用专用键 ${LOCAL_KEY}`)
    if (!recipe.patched.includes('function readLocalPins(') || !recipe.patched.includes('function writeLocalPins(')) {
      fail(`配方 ${name} 的 patched 缺少 readLocalPins/writeLocalPins，无法做补丁行为自检`)
    }
    if (ids.has(recipe.id)) fail(`配方 id 重复：${recipe.id}`)
    const fingerprint = `${recipe.packageVersion}:${recipe.clientSha256.toLowerCase()}`
    if (fingerprints.has(fingerprint)) fail(`同一版本和哈希存在多个配方：${recipe.id}`)
    ids.add(recipe.id)
    fingerprints.add(fingerprint)
    recipes.push(recipe)
  }
  if (recipes.length === 0) fail(`配方目录为空：${RECIPE_DIR}`)
  return recipes
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function normalizeSource(text) {
  return text.replace(/\r\n?/g, '\n')
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0
  return haystack.split(needle).length - 1
}

// 在隔离的 vm 上下文里直接执行配方自己的 patched 片段（不是改写后的副本），
// 用最小 mock 验证“取消固定 -> 刷新恢复 -> 重新固定”、固定面板过滤和存储异常回退。
function recipeBehaviorProblems(recipe) {
  const problems = []
  const assert = (condition, message) => {
    if (!condition) problems.push(message)
  }
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

  const harness = ({ initial = null, throwOnGet = false, throwOnSet = false } = {}) => {
    const data = new Map()
    if (initial !== null) data.set(LOCAL_KEY, initial)
    let writes = 0
    const localStorage = {
      getItem(key) {
        if (throwOnGet) throw new Error('storage get blocked')
        return data.has(key) ? data.get(key) : null
      },
      setItem(key, value) {
        if (throwOnSet) throw new Error('storage set blocked')
        writes += 1
        data.set(key, String(value))
      },
      removeItem(key) {
        data.delete(key)
      },
    }
    const createSnapshotStore = initialState => {
      let snapshot = initialState
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe: listener => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set: next => {
          snapshot = next
          for (const listener of [...listeners]) listener(snapshot)
        },
      }
    }
    const context = vm.createContext({
      _deepseek_ai_dsh_client_store: { createSnapshotStore },
      localStorage,
    })
    const script = new vm.Script(
      `${recipe.patched}\n;globalThis.__recipeTest = { createPanelPins };`,
      { filename: `recipe-${recipe.id}.js` },
    )
    script.runInContext(context)
    return { createPanelPins: context.__recipeTest.createPanelPins, data, writes: () => writes }
  }

  try {
    const fresh = harness()
    const pins = fresh.createPanelPins()
    assert(same(pins.unpinned.getSnapshot(), []), '首次加载应从未固定列表为空数组开始')
    pins.setPinned('alpha', false)
    assert(same(pins.unpinned.getSnapshot(), ['alpha']), '取消固定 alpha 后内存状态应包含 alpha')
    assert(fresh.data.get(LOCAL_KEY) === JSON.stringify(['alpha']), '取消固定后应把 unpinned 写入专用 localStorage 键')
    pins.setPinned('plugins', false)
    assert(same(pins.unpinned.getSnapshot(), ['alpha']), '固定面板 plugins 不应进入 unpinned')
    assert(fresh.data.get(LOCAL_KEY) === JSON.stringify(['alpha']), 'plugins 不应被写入 localStorage')
    const writesBeforeNoop = fresh.writes()
    pins.setPinned('not-unpinned', true)
    assert(same(pins.unpinned.getSnapshot(), ['alpha']), '对已固定的面板再次固定不应改变状态')
    assert(fresh.writes() === writesBeforeNoop, '没有有效变化时不应写入 localStorage')

    const reloaded = harness({ initial: JSON.stringify(['alpha']) })
    const pinsAfterReload = reloaded.createPanelPins()
    assert(same(pinsAfterReload.unpinned.getSnapshot(), ['alpha']), '重新创建后应从 localStorage 恢复 alpha')
    pinsAfterReload.setPinned('alpha', true)
    assert(same(pinsAfterReload.unpinned.getSnapshot(), []), '重新固定后应从 unpinned 中移除 alpha')
    assert(reloaded.data.get(LOCAL_KEY) === '[]', '重新固定后应把空列表写回 localStorage')

    const sanitized = harness({ initial: JSON.stringify(['beta', 'beta', 42, null, 'plugins', 'beta']) })
    assert(same(sanitized.createPanelPins().unpinned.getSnapshot(), ['beta']), '存储值应去重、忽略非字符串并过滤 plugins')

    for (const bad of ['{', '"text"', '{"a":1}', 'null', '42']) {
      const broken = harness({ initial: bad })
      let snapshot
      let threw = false
      try {
        snapshot = broken.createPanelPins().unpinned.getSnapshot()
      } catch {
        threw = true
      }
      assert(!threw && same(snapshot, []), `损坏的存储值 ${bad} 应安全退回空数组`)
    }

    for (const [label, options] of [['读取异常', { throwOnGet: true }], ['写入异常', { throwOnSet: true }]]) {
      const degraded = harness(options)
      let pinsInMemory
      let threw = false
      try {
        pinsInMemory = degraded.createPanelPins()
        pinsInMemory.setPinned('gamma', false)
      } catch {
        threw = true
      }
      assert(!threw, `localStorage ${label}时不应抛出`)
      if (!threw) assert(same(pinsInMemory.unpinned.getSnapshot(), ['gamma']), `localStorage ${label}时应退回内存模式`)
    }
  } catch (error) {
    problems.push(`补丁片段自检执行失败：${error.message}`)
  }

  return problems
}

function checkWritable(clientPath) {
  const problems = []
  if (clientPath.split(/[\\/]+/).includes('app.asar')) {
    return ['运行时文件位于 app.asar 内（Desktop 安装），不支持原地修改；需要官方更新或源码构建']
  }
  let stat
  try {
    stat = lstatSync(clientPath)
  } catch (error) {
    return [`无法读取运行时文件状态：${error.message}`]
  }
  if (stat.isSymbolicLink()) return ['运行时文件是符号链接，拒绝原子替换以免破坏链接']
  if (!stat.isFile()) return ['运行时文件不是普通文件']

  const directory = path.dirname(clientPath)
  try {
    accessSync(directory, fsConstants.W_OK | fsConstants.X_OK)
  } catch {
    problems.push(`目录不可写（只读安装或受保护位置）：${directory}`)
  }
  try {
    accessSync(clientPath, fsConstants.R_OK | fsConstants.W_OK)
  } catch {
    problems.push(`运行时文件不可写（只读安装或受保护位置）：${clientPath}`)
  }
  return problems
}

function validateReadySource(recipe, source, writableProblems) {
  const recipeProblems = []
  const occurrences = countOccurrences(source, recipe.old)
  let patchedText
  let patchedSha256 = null
  if (occurrences !== 1) {
    recipeProblems.push(`配方 old 片段在运行时文件中出现 ${occurrences} 次，预期恰好 1 次`)
  } else {
    patchedText = source.replace(recipe.old, () => recipe.patched)
    patchedSha256 = sha256(patchedText)
    try {
      new vm.Script(patchedText, { filename: `${recipe.id}.patched-client.js` })
    } catch (error) {
      recipeProblems.push(`补丁结果无法通过 JS 语法解析：${error.message}`)
    }
    if (recipeProblems.length === 0) recipeProblems.push(...recipeBehaviorProblems(recipe))
  }
  return { occurrences, patchedText, patchedSha256, recipeProblems, writableProblems }
}

function inspect(options, recipes) {
  const { packageDir, installDir } = resolvePackage(options)
  let manifest
  try {
    manifest = readJson(path.join(packageDir, 'package.json'))
  } catch (error) {
    fail(`无法读取侧栏包清单：${error.message}`)
  }
  if (manifest.name !== PACKAGE_NAME) fail(`侧栏包名称不符：${manifest.name ?? '缺失'}`)
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) fail('侧栏包清单缺少 version')
  const clientPath = path.join(packageDir, 'lib', 'client.js')
  if (!existsSync(clientPath)) fail(`找不到运行时文件：${clientPath}`)
  let rawSource
  try {
    rawSource = readFileSync(clientPath, 'utf8')
  } catch (error) {
    fail(`无法读取运行时文件：${error.message}`)
  }
  const source = normalizeSource(rawSource)
  const clientSha256 = sha256(source)
  const sourceFile = path.join(packageDir, 'src', 'client', 'panel-pins.ts')
  const accessProblems = checkWritable(clientPath)

  const sameVersion = recipes.filter(recipe => recipe.packageVersion === manifest.version)
  let state = 'NEEDS_REVIEW'
  let recipe
  let next
  let recipeProblems = []
  let writableProblems = []
  let occurrences = null
  let patchedText
  let patchedSha256 = null
  let versionMismatch = false

  const official = sameVersion.find(item => item.clientSha256.toLowerCase() === clientSha256)
  if (official) {
    recipe = official
    const validation = validateReadySource(official, source, accessProblems)
    occurrences = validation.occurrences
    patchedText = validation.patchedText
    patchedSha256 = validation.patchedSha256
    recipeProblems = validation.recipeProblems
    writableProblems = validation.writableProblems
    if (recipeProblems.length === 0 && writableProblems.length === 0) {
      state = 'READY_TO_PATCH'
      next = '已知官方原版，哈希、唯一片段、JS 语法、补丁逻辑和可写性全部通过。直接运行 apply 即可应用。'
    } else if (recipeProblems.length === 0) {
      next = '官方哈希匹配配方，但安装不可原地写入（只读目录或 Desktop app.asar 等受保护位置）。不要强行修改；需要官方更新或源码构建。'
    } else {
      next = `官方哈希匹配配方 ${official.id}，但配方校验失败：${recipeProblems.join('；')}。不要应用，先修正配方或重新分析。`
    }
  } else {
    // 反向替换：把当前文件里的 patched 片段换回 old 后重新哈希。
    // 恢复出的哈希必须等于配方的官方 clientSha256，才认定为本方案的 PATCHED_LOCAL。
    const reverseMatches = candidate => {
      if (countOccurrences(source, candidate.patched) !== 1) return false
      const restored = source.replace(candidate.patched, () => candidate.old)
      return sha256(restored) === candidate.clientSha256.toLowerCase()
    }
    const sameVersionPatched = sameVersion.find(reverseMatches)
    const otherVersionPatched = sameVersionPatched ? undefined : recipes.find(candidate =>
      candidate.packageVersion !== manifest.version && reverseMatches(candidate))
    if (sameVersionPatched) {
      state = 'PATCHED_LOCAL'
      recipe = sameVersionPatched
      patchedSha256 = clientSha256
      next = '本地临时补丁已生效，且与已知配方的补丁输出逐字节一致。无需重复应用，也无需重启 DSH：client-hmr 会自动热重载该插件（也可刷新页面）。修改已完成：请告知用户自行检查页面效果，不要自动进行页面验证；如用户反馈问题，再按对话调整。'
    } else if (otherVersionPatched) {
      recipe = otherVersionPatched
      versionMismatch = true
      patchedSha256 = clientSha256
      next = `运行时文件与配方 ${otherVersionPatched.id}（包版本 ${otherVersionPatched.packageVersion}）的补丁输出逐字节一致，但当前包版本是 ${manifest.version}：官方文件可能没有被真正替换。不要继续沿用旧补丁；先重装官方包并确认来源，再重新运行 status。`
    } else if (source.includes(LOCAL_MARKER)) {
      next = '文件包含本方案的本地键，但不匹配任何已知配方的完整补丁输出（可能被手工改动、配方缺失或官方已部分替换）。不要重复 apply；先核对文件来源并重新分析。'
    } else {
      next = '不是已知官方原版。先复现问题并检查当前源码；若官方已修复则停手，未修复则新增配方。'
    }
  }

  return {
    state,
    next,
    recipeId: recipe?.id,
    version: manifest.version,
    packageDir,
    installDir,
    clientPath,
    sourceFile: existsSync(sourceFile) ? sourceFile : undefined,
    clientSha256,
    source,
    rawSource,
    recipes,
    recipe,
    recipeProblems,
    writableProblems,
    issues: [...recipeProblems, ...writableProblems],
    occurrences,
    patchedText,
    patchedSha256,
    versionMismatch,
    writable: accessProblems.length === 0,
  }
}

function inspectionView(info) {
  return {
    state: info.state,
    recipeId: info.recipeId ?? null,
    version: info.version,
    packageDir: info.packageDir,
    installDir: info.installDir ?? null,
    clientPath: info.clientPath,
    sourceFile: info.sourceFile ?? null,
    clientSha256: info.clientSha256,
    patchedSha256: info.patchedSha256 ?? null,
    oldOccurrences: info.occurrences,
    writable: info.writable,
    versionMismatch: info.versionMismatch,
    issues: info.issues,
    knownRecipeIds: info.recipes.map(recipe => recipe.id),
  }
}

function safeRemove(file) {
  try {
    rmSync(file, { force: true })
  } catch {}
}

function createBackup(clientPath, version) {
  const directory = path.dirname(clientPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (let attempt = 0; attempt < 100; attempt++) {
    const suffix = attempt === 0 ? '' : `-${attempt}`
    const backupPath = path.join(directory, `client.js.local-pin-fix-${version}-${stamp}${suffix}.bak`)
    try {
      copyFileSync(clientPath, backupPath, fsConstants.COPYFILE_EXCL)
      return backupPath
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  throw new Error('无法生成唯一的备份文件名')
}

function assertSourceUnchanged(info) {
  let current
  try {
    current = readFileSync(info.clientPath, 'utf8')
  } catch (error) {
    fail(`无法重新读取运行时文件：${error.message}`, EXIT_ERROR, { result: 'SOURCE_CHANGED' })
  }
  if (sha256(normalizeSource(current)) !== info.clientSha256) {
    fail('运行时文件在检查后被其他进程修改，已停止且未写入。请重新运行命令。', EXIT_ERROR, { result: 'SOURCE_CHANGED' })
  }
}

function writeAtomically(file, text) {
  const temp = path.join(path.dirname(file), `.client.js.local-pin-fix-${process.pid}-${Date.now()}.tmp`)
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode: statSync(file).mode & 0o777 })
    renameSync(temp, file)
  } catch (error) {
    safeRemove(temp)
    throw error
  }
}

function restoreFromBackup(backupPath, clientPath, originalSha256) {
  const temp = path.join(path.dirname(clientPath), `.client.js.local-pin-fix-restore-${process.pid}-${Date.now()}.tmp`)
  try {
    copyFileSync(backupPath, temp)
    renameSync(temp, clientPath)
  } catch (error) {
    safeRemove(temp)
    throw error
  }
  return sha256(normalizeSource(readFileSync(clientPath, 'utf8'))) === originalSha256
}

function applyReady(info) {
  assertSourceUnchanged(info)

  let backupPath
  try {
    backupPath = createBackup(info.clientPath, info.version)
  } catch (error) {
    fail(`无法创建备份，未修改安装：${error.message}`, EXIT_ERROR, { result: 'BACKUP_FAILED' })
  }

  try {
    assertSourceUnchanged(info)
  } catch (error) {
    safeRemove(backupPath)
    throw error
  }

  try {
    writeAtomically(info.clientPath, info.patchedText)
  } catch (error) {
    fail(`写入失败，运行时文件保持原样（备份在 ${backupPath}）：${error.message}`, EXIT_ERROR, { result: 'WRITE_FAILED' })
  }

  let written
  try {
    written = readFileSync(info.clientPath, 'utf8')
  } catch {
    written = undefined
  }
  if (written !== info.patchedText) {
    let restored = false
    try {
      restored = restoreFromBackup(backupPath, info.clientPath, info.clientSha256)
    } catch {}
    if (restored) {
      fail(`写入后的回读校验失败，已从备份恢复并通过哈希校验：${backupPath}`, EXIT_ERROR, { result: 'WRITE_VERIFY_FAILED' })
    }
    fail(`写入后的回读校验失败，自动恢复也未通过校验！请立即用备份手动恢复：${backupPath}`, EXIT_ERROR, {
      result: 'WRITE_VERIFY_FAILED',
    })
  }

  return {
    backupPath,
    next: '已写入补丁并通过回读校验。无需重启 DSH：client-hmr 会在约 500ms 内自动热重载该插件（也可刷新页面）。修改已完成：请告知用户自行检查页面效果，不要自动进行页面验证；如用户反馈问题，再按对话调整。',
  }
}

function runSelftest(recipes) {
  const results = recipes.map(recipe => {
    const problems = []
    try {
      new vm.Script(recipe.patched, { filename: `recipe-${recipe.id}.js` })
    } catch (error) {
      problems.push(`补丁片段无法通过 JS 语法解析：${error.message}`)
    }
    if (problems.length === 0) problems.push(...recipeBehaviorProblems(recipe))
    return { id: recipe.id, packageVersion: recipe.packageVersion, ok: problems.length === 0, issues: problems }
  })
  const failed = results.filter(result => !result.ok)
  return {
    ok: failed.length === 0,
    command: 'selftest',
    result: failed.length === 0 ? 'SELFTEST_OK' : 'SELFTEST_FAILED',
    exitCode: failed.length === 0 ? EXIT_OK : EXIT_REVIEW,
    dryRun: false,
    changed: false,
    next: failed.length === 0
      ? '全部配方的语法与补丁行为自检通过（离线，不读取安装）。'
      : `有 ${failed.length} 个配方未通过自检；先修正配方，不要应用。`,
    knownRecipeIds: recipes.map(recipe => recipe.id),
    recipes: results,
  }
}

function execute(settings) {
  const recipes = readRecipes()
  if (settings.command === 'selftest') return runSelftest(recipes)

  const info = inspect(settings, recipes)
  const view = inspectionView(info)

  if (settings.command === 'status') {
    const exitCode = info.state === 'NEEDS_REVIEW' ? EXIT_REVIEW : EXIT_OK
    return {
      ...view,
      ok: exitCode === EXIT_OK,
      command: 'status',
      result: info.state,
      exitCode,
      dryRun: false,
      changed: false,
      next: info.next,
    }
  }

  if (info.state === 'NEEDS_REVIEW') {
    return {
      ...view,
      ok: false,
      command: 'apply',
      result: 'NEEDS_REVIEW',
      exitCode: EXIT_REVIEW,
      dryRun: settings.dryRun,
      changed: false,
      next: info.next,
    }
  }

  if (info.state === 'PATCHED_LOCAL') {
    return {
      ...view,
      ok: true,
      command: 'apply',
      result: 'ALREADY_PATCHED',
      exitCode: EXIT_OK,
      dryRun: settings.dryRun,
      changed: false,
      next: info.next,
    }
  }

  if (settings.dryRun) {
    return {
      ...view,
      ok: true,
      command: 'apply',
      result: 'DRY_RUN_OK',
      exitCode: EXIT_OK,
      dryRun: true,
      changed: false,
      next: '完整校验通过（哈希、唯一片段、JS 语法、补丁逻辑、可写性）；未创建备份，也未修改任何文件。',
    }
  }

  const applied = applyReady(info)
  return {
    ...view,
    state: 'PATCHED_LOCAL',
    ok: true,
    command: 'apply',
    result: 'APPLIED',
    exitCode: EXIT_OK,
    dryRun: false,
    changed: true,
    backupPath: applied.backupPath,
    next: applied.next,
  }
}

function errorOutcome(settings, error) {
  const code = Number.isInteger(error?.code) && error.code > 0 ? error.code : EXIT_ERROR
  const payload = {
    ok: false,
    command: settings?.command ?? 'status',
    result: error?.result ?? 'ERROR',
    exitCode: code,
    error: error?.message ?? String(error),
    next: error?.next ?? '按错误信息修正后重试；不要绕过脚本校验手工写入。',
  }
  if (settings?.command === 'apply') payload.dryRun = settings.dryRun === true
  if (Array.isArray(error?.candidates)) payload.candidates = error.candidates
  return payload
}

function printOutcome(payload) {
  if (payload.command === 'selftest') {
    if (Array.isArray(payload.recipes)) {
      for (const item of payload.recipes) {
        console.log(`${item.ok ? '通过' : '失败'}  ${item.id} (${item.packageVersion})${item.issues.length ? '：' + item.issues.join('；') : ''}`)
      }
    }
    console.log(payload.ok ? `自检通过：共 ${payload.recipes.length} 个配方。` : '自检失败。')
    console.log(`判定: ${payload.next}`)
    return
  }
  console.log(`状态: ${payload.state}`)
  if (payload.result !== payload.state) console.log(`结果: ${payload.result}`)
  console.log(`判定: ${payload.next}`)
  console.log(`侧栏包版本: ${payload.version}`)
  console.log(`侧栏包目录: ${payload.packageDir}`)
  if (payload.installDir) console.log(`DSH 安装目录: ${payload.installDir}`)
  console.log(`运行时文件: ${payload.clientPath}`)
  if (payload.sourceFile) console.log(`源码参考: ${payload.sourceFile}`)
  console.log(`客户端 LF 归一化 SHA-256: ${payload.clientSha256}`)
  if (payload.patchedSha256) console.log(`补丁后 SHA-256: ${payload.patchedSha256}`)
  if (payload.oldOccurrences !== null && payload.oldOccurrences !== undefined) console.log(`片段出现次数: ${payload.oldOccurrences}`)
  if (payload.recipeId) console.log(`匹配配方: ${payload.recipeId}`)
  if (payload.issues?.length) for (const issue of payload.issues) console.log(`问题: ${issue}`)
  if (payload.backupPath) console.log(`原文件备份: ${payload.backupPath}`)
  console.log(`已有配方: ${payload.knownRecipeIds.join(', ') || '（无）'}`)
  if (payload.result === 'APPLIED') {
    console.log('提醒：不要从当前 DSH 任务内部终止承载该任务的 DSH 进程。')
  }
}

function guessCommand(argv) {
  return argv.find(arg => arg === 'status' || arg === 'apply' || arg === 'selftest') ?? 'status'
}

function main() {
  const argv = process.argv.slice(2)
  let settings
  try {
    settings = parseCli(argv)
  } catch (error) {
    const payload = errorOutcome({ command: guessCommand(argv), dryRun: argv.includes('--dry-run') }, error)
    if (argv.includes('--json')) console.log(JSON.stringify(payload, null, 2))
    else {
      console.error(`错误：${payload.error}`)
      if (payload.next) console.error(`下一步：${payload.next}`)
    }
    return payload.exitCode
  }
  if (settings.help) {
    console.log(USAGE)
    return EXIT_OK
  }
  try {
    const payload = execute(settings)
    if (settings.json) console.log(JSON.stringify(payload, null, 2))
    else printOutcome(payload)
    return payload.exitCode
  } catch (error) {
    const payload = errorOutcome(settings, error)
    if (settings.json) console.log(JSON.stringify(payload, null, 2))
    else {
      console.error(`错误：${payload.error}`)
      if (payload.next) console.error(`下一步：${payload.next}`)
    }
    return payload.exitCode
  }
}

process.exitCode = main()
