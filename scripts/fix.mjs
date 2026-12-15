#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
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

const USAGE = `用法：
  node fix.mjs status [--install-dir <DSH安装目录>] [--package-dir <侧栏包目录>] [--json]
  node fix.mjs apply  [--install-dir <DSH安装目录>] [--package-dir <侧栏包目录>] [--dry-run]

status  只读检查，判定当前安装是“可安全打补丁”“已打本地补丁”还是“需要重新分析”。
apply   只对已知版本/哈希的官方原版应用补丁；--dry-run 只做完整校验而不写入。

优先使用 --install-dir，其次使用 DSH_INSTALL_DIR，最后才尝试自动发现。
--package-dir 用于对侧栏包副本做测试。`

function fail(message, code = 1) {
  console.error(`错误：${message}`)
  process.exit(code)
}

function parseCli(argv) {
  const options = { command: 'status', dryRun: false, json: false, installDir: undefined, packageDir: undefined }
  let commandSeen = false
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    }
    if (arg === 'status' || arg === 'apply') {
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
      continue
    }
    if (arg.startsWith('--package-dir=')) {
      options.packageDir = arg.slice('--package-dir='.length)
      continue
    }
    fail(`无法识别的参数：${arg}\n\n${USAGE}`)
  }
  if (options.dryRun && options.command !== 'apply') fail('--dry-run 只能与 apply 一起使用')
  if (options.json && options.command !== 'status') fail('--json 只能与 status 一起使用')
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
    if (!existsSync(path.join(packageDir, 'package.json'))) fail(`不是有效的侧栏包目录：${options.packageDir}`)
    return { packageDir, installDir: undefined }
  }

  const explicitInstall = options.installDir ?? process.env.DSH_INSTALL_DIR
  if (explicitInstall) {
    const installDir = canonicalPath(explicitInstall)
    const packageDir = sidebarPackageIn(installDir)
    if (!packageDir) fail(`在安装目录中找不到 ${PACKAGE_NAME}：${installDir}`)
    return { packageDir, installDir }
  }

  const candidates = autoInstallCandidates()
  if (candidates.size === 0) {
    fail('未找到 DSH 安装。请传入 --install-dir <DSH安装目录>，或设置 DSH_INSTALL_DIR 后重试。')
  }
  if (candidates.size > 1) {
    const lines = [...candidates.keys()].map(dir => `  - ${dir}`).join('\n')
    fail(`找到多个 DSH 安装，拒绝猜测：\n${lines}\n请用 --install-dir 明确指定。`, 2)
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
    for (const key of ['id', 'packageVersion', 'clientSha256', 'old', 'patched']) {
      if (typeof recipe[key] !== 'string' || recipe[key].length === 0) fail(`配方 ${name} 缺少字符串字段 ${key}`)
    }
    if (!/^[a-f0-9]{64}$/i.test(recipe.clientSha256)) fail(`配方 ${name} 的 clientSha256 无效`)
    if (ids.has(recipe.id)) fail(`配方 id 重复：${recipe.id}`)
    const fingerprint = `${recipe.packageVersion}:${recipe.clientSha256.toLowerCase()}`
    if (fingerprints.has(fingerprint)) fail(`同一版本和哈希存在多个配方：${recipe.id}`)
    ids.add(recipe.id)
    fingerprints.add(fingerprint)
    recipes.push(recipe)
  }
  return recipes
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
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
  const clientPath = path.join(packageDir, 'lib', 'client.js')
  if (!existsSync(clientPath)) fail(`找不到运行时文件：${clientPath}`)

  const rawSource = readFileSync(clientPath, 'utf8')
  const source = rawSource.replace(/\r\n?/g, '\n')
  const clientSha256 = sha256(source)
  const recipe = recipes.find(item => item.packageVersion === manifest.version && item.clientSha256.toLowerCase() === clientSha256)
  let state
  let next
  if (source.includes(LOCAL_MARKER) && source.includes('function readLocalPins(){') && source.includes('function writeLocalPins(')) {
    state = 'PATCHED_LOCAL'
    next = '本地临时补丁已生效。无需重复应用；先按页面行为验证。'
  } else if (recipe) {
    state = 'READY_TO_PATCH'
    next = '匹配已知配方，可以执行 apply。'
  } else {
    state = 'NEEDS_REVIEW'
    next = '不是已知官方原版。先复现问题并检查当前源码；若官方已修复则停手，若未修复则新增/更新配方。'
  }

  const sourceFile = path.join(packageDir, 'src', 'client', 'panel-pins.ts')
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
    matchingRecipe: recipe,
    source,
    recipes,
  }
}

function publicInfo(info) {
  return {
    state: info.state,
    next: info.next,
    recipeId: info.recipeId ?? null,
    version: info.version,
    packageDir: info.packageDir,
    installDir: info.installDir ?? null,
    clientPath: info.clientPath,
    sourceFile: info.sourceFile ?? null,
    clientSha256: info.clientSha256,
    knownRecipeIds: info.recipes.map(recipe => recipe.id),
  }
}

function printInfo(info) {
  console.log(`状态: ${info.state}`)
  console.log(`判定: ${info.next}`)
  console.log(`侧栏包版本: ${info.version}`)
  console.log(`侧栏包目录: ${info.packageDir}`)
  if (info.installDir) console.log(`DSH 安装目录: ${info.installDir}`)
  console.log(`运行时文件: ${info.clientPath}`)
  if (info.sourceFile) console.log(`源码参考: ${info.sourceFile}`)
  console.log(`客户端 LF 归一化 SHA-256: ${info.clientSha256}`)
  if (info.recipeId) console.log(`匹配配方: ${info.recipeId}`)
  console.log(`已有配方: ${info.recipes.map(recipe => recipe.id).join(', ') || '（无）'}`)
}

function compileCheck(text, filename) {
  try {
    new vm.Script(text, { filename })
  } catch (error) {
    fail(`补丁结果无法解析，未修改安装：${error.message}`)
  }
}

function writeAtomically(file, text) {
  const temp = path.join(path.dirname(file), `.client.js.local-pin-fix-${process.pid}.tmp`)
  try {
    writeFileSync(temp, text, { encoding: 'utf8', mode: statSync(file).mode })
    renameSync(temp, file)
  } catch (error) {
    try {
      rmSync(temp, { force: true })
    } catch {}
    throw error
  }
}

function applyPatch(info, dryRun) {
  if (info.state === 'PATCHED_LOCAL') {
    console.log('本地临时补丁已经生效，未重复写入。')
    return 0
  }
  if (info.state === 'NEEDS_REVIEW') {
    fail('当前官方构建不在已知配方中。先按 SKILL.md 重新分析；不要绕过校验直接应用旧补丁。', 2)
  }

  const recipe = info.matchingRecipe
  const occurrences = info.source.split(recipe.old).length - 1
  if (occurrences !== 1) {
    fail(`配方片段在运行时文件中出现 ${occurrences} 次，预期恰好 1 次。未修改安装。`)
  }
  const patched = info.source.replace(recipe.old, () => recipe.patched)
  compileCheck(patched, info.clientPath)
  if (dryRun) {
    console.log(`DRY RUN 通过：配方 ${recipe.id} 的片段、哈希和 JS 语法均匹配；未修改任何文件。`)
    return 0
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = path.join(path.dirname(info.clientPath), `client.js.local-pin-fix-${info.version}-${stamp}.bak`)
  copyFileSync(info.clientPath, backupPath, fsConstants.COPYFILE_EXCL)

  writeAtomically(info.clientPath, patched)
  const written = readFileSync(info.clientPath, 'utf8')
  if (written !== patched) {
    copyFileSync(backupPath, info.clientPath)
    fail('写入后的内容与预期不一致，已恢复备份。')
  }
  console.log(`已应用配方: ${recipe.id}`)
  console.log(`原文件备份: ${backupPath}`)
  console.log('下一步：完全退出并重新启动 DSH，再刷新页面；首次需重新取消固定一次。')
  console.log('不要从当前 DSH 的任务内部终止承载该任务的 DSH 进程。')
  return 0
}

let settings
try {
  settings = parseCli(process.argv.slice(2))
  const recipes = readRecipes()
  const info = inspect(settings, recipes)
  if (settings.json) {
    console.log(JSON.stringify(publicInfo(info), null, 2))
  } else {
    printInfo(info)
  }
  process.exitCode = settings.command === 'apply' ? applyPatch(info, settings.dryRun) : 0
} catch (error) {
  console.error(`错误：${error?.message ?? error}`)
  process.exitCode = 1
}
