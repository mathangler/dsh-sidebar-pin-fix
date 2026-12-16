import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT_SOURCE = path.join(REPO_ROOT, 'scripts', 'fix.mjs')
const RECIPE_SOURCE = path.join(REPO_ROOT, 'recipes')
const BASE_RECIPE = JSON.parse(readFileSync(path.join(RECIPE_SOURCE, '0.3.0-rc.2.json'), 'utf8'))
const TEST_VERSION = '9.9.9-fixture'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')
const normalize = text => text.replace(/\r\n?/g, '\n')
const OFFICIAL_PREFIX = "globalThis.__fixture='official';\n"
const OFFICIAL_SUFFIX = "\nglobalThis.__fixtureEnd=true;\n"

function backupsIn(libDir) {
  return readdirSync(libDir).filter(name => name.endsWith('.bak')).sort()
}

function createSandbox(t, { source } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-sidebar-fix-test-'))
  const libDir = path.join(dir, 'package', 'lib')
  t.after(() => {
    for (const [target, mode] of [[libDir, 0o755], [path.join(libDir, 'client.js'), 0o644]]) {
      try {
        chmodSync(target, mode)
      } catch {}
    }
    rmSync(dir, { recursive: true, force: true })
  })

  mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  copyFileSync(SCRIPT_SOURCE, path.join(dir, 'scripts', 'fix.mjs'))
  cpSync(RECIPE_SOURCE, path.join(dir, 'recipes'), { recursive: true })

  const officialSource = source ?? (OFFICIAL_PREFIX + BASE_RECIPE.old + OFFICIAL_SUFFIX)
  const recipe = {
    id: 'sidebar-pins-fixture',
    packageVersion: TEST_VERSION,
    clientSha256: sha256(normalize(officialSource)),
    description: 'test fixture',
    old: BASE_RECIPE.old,
    patched: BASE_RECIPE.patched,
  }
  writeFileSync(path.join(dir, 'recipes', '9.9.9-fixture.json'), JSON.stringify(recipe, null, 2) + '\n')

  const packageDir = path.join(dir, 'package')
  mkdirSync(libDir, { recursive: true })
  mkdirSync(path.join(packageDir, 'src', 'client'), { recursive: true })
  writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-client-ui-sidebar',
    version: TEST_VERSION,
  }, null, 2) + '\n')
  const clientPath = path.join(libDir, 'client.js')
  writeFileSync(clientPath, officialSource)
  writeFileSync(path.join(packageDir, 'src', 'client', 'panel-pins.ts'), '// fixture\n')

  const installDir = path.join(dir, 'install')
  const installedPackage = path.join(installDir, 'node_modules', '@deepseek-ai', 'dsh-client-ui-sidebar')
  mkdirSync(path.dirname(installedPackage), { recursive: true })
  cpSync(packageDir, installedPackage, { recursive: true })

  return {
    dir,
    script: path.join(dir, 'scripts', 'fix.mjs'),
    packageDir,
    installDir,
    installedPackage,
    libDir,
    clientPath,
    recipe,
    officialSource,
    patchedSource: normalize(officialSource).replace(BASE_RECIPE.old, () => BASE_RECIPE.patched),
  }
}

function run(script, args, env = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  let json = null
  if (args.includes('--json')) {
    try {
      json = JSON.parse(result.stdout)
    } catch {
      throw new Error(`stdout 不是 JSON。\nstdout: ${result.stdout}\nstderr: ${result.stderr}`)
    }
  }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, json }
}

test('status：已知官方原版返回 READY_TO_PATCH，只读不写', t => {
  const sandbox = createSandbox(t)
  const before = readFileSync(sandbox.clientPath, 'utf8')
  const result = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])

  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.command, 'status')
  assert.equal(result.json.state, 'READY_TO_PATCH')
  assert.equal(result.json.result, 'READY_TO_PATCH')
  assert.equal(result.json.exitCode, 0)
  assert.equal(result.json.recipeId, 'sidebar-pins-fixture')
  assert.equal(result.json.oldOccurrences, 1)
  assert.equal(result.json.patchedSha256, sha256(sandbox.patchedSource))
  assert.equal(result.json.changed, false)
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), before)
  assert.deepEqual(backupsIn(sandbox.libDir), [])
})

test('apply --dry-run：完整校验通过但不创建备份、不写入', t => {
  const sandbox = createSandbox(t)
  const before = readFileSync(sandbox.clientPath, 'utf8')
  const result = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--dry-run', '--json'])

  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.json.result, 'DRY_RUN_OK')
  assert.equal(result.json.state, 'READY_TO_PATCH')
  assert.equal(result.json.dryRun, true)
  assert.equal(result.json.changed, false)
  assert.equal(result.json.exitCode, 0)
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), before)
  assert.deepEqual(backupsIn(sandbox.libDir), [])
})

test('apply：单条命令完成写入，备份原文件，重复执行不重复写入', t => {
  const sandbox = createSandbox(t)
  const first = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])

  assert.equal(first.code, 0, first.stdout + first.stderr)
  assert.equal(first.json.command, 'apply')
  assert.equal(first.json.result, 'APPLIED')
  assert.equal(first.json.state, 'PATCHED_LOCAL')
  assert.equal(first.json.changed, true)
  assert.equal(first.json.exitCode, 0)
  assert.ok(first.json.next.includes('请告知用户自行检查页面效果'))
  assert.ok(first.json.next.includes('不要自动进行页面验证'))
  assert.ok(first.json.next.includes('无需重启 DSH'))
  assert.ok(existsSync(first.json.backupPath))
  assert.equal(readFileSync(first.json.backupPath, 'utf8'), sandbox.officialSource)
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), sandbox.patchedSource)
  assert.equal(sha256(readFileSync(sandbox.clientPath, 'utf8')), first.json.patchedSha256)
  const backupsAfterFirst = backupsIn(sandbox.libDir)
  assert.equal(backupsAfterFirst.length, 1)

  const second = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(second.code, 0, second.stderr)
  assert.equal(second.json.result, 'ALREADY_PATCHED')
  assert.equal(second.json.state, 'PATCHED_LOCAL')
  assert.equal(second.json.changed, false)
  assert.equal(second.json.backupPath, undefined)
  assert.ok(second.json.next.includes('无需重启 DSH'))
  assert.ok(second.json.next.includes('client-hmr'))
  assert.ok(second.json.next.includes('请告知用户自行检查页面效果'))
  assert.ok(second.json.next.includes('不要自动进行页面验证'))
  assert.deepEqual(backupsIn(sandbox.libDir), backupsAfterFirst)
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), sandbox.patchedSource)

  const status = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(status.code, 0)
  assert.equal(status.json.state, 'PATCHED_LOCAL')
  assert.equal(status.json.recipeId, 'sidebar-pins-fixture')
  assert.equal(status.json.exitCode, 0)
})

test('PATCHED_LOCAL：只有反向替换后的哈希等于官方哈希才认定', t => {
  const sandbox = createSandbox(t)
  const applied = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(applied.json.result, 'APPLIED')

  // 在补丁文件其它位置再改一个字节：不应再认作本方案的补丁输出。
  writeFileSync(sandbox.clientPath, readFileSync(sandbox.clientPath, 'utf8') + '\n// extra change\n')
  const result = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(result.code, 2)
  assert.equal(result.json.state, 'NEEDS_REVIEW')
  assert.equal(result.json.ok, false)
  assert.equal(result.json.recipeId, null)
  assert.ok(result.json.next.includes('不匹配任何已知配方'))
})

test('status / apply：文件与已知配方不匹配时返回 2 且不写入', t => {
  const sandbox = createSandbox(t)
  writeFileSync(sandbox.clientPath, sandbox.officialSource + '// tampered\n')
  const before = readFileSync(sandbox.clientPath, 'utf8')

  const status = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(status.code, 2)
  assert.equal(status.json.ok, false)
  assert.equal(status.json.state, 'NEEDS_REVIEW')
  assert.equal(status.json.exitCode, 2)

  const apply = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(apply.code, 2)
  assert.equal(apply.json.ok, false)
  assert.equal(apply.json.result, 'NEEDS_REVIEW')
  assert.equal(apply.json.changed, false)
  assert.equal(apply.json.exitCode, 2)
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), before)
  assert.deepEqual(backupsIn(sandbox.libDir), [])
})

test('apply：官方哈希虽匹配但 old 片段出现两次时拒绝写入', t => {
  const duplicated = OFFICIAL_PREFIX + BASE_RECIPE.old + '\n' + BASE_RECIPE.old + OFFICIAL_SUFFIX
  const sandbox = createSandbox(t, { source: duplicated })
  const before = readFileSync(sandbox.clientPath, 'utf8')

  const result = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(result.code, 2)
  assert.equal(result.json.state, 'NEEDS_REVIEW')
  assert.equal(result.json.result, 'NEEDS_REVIEW')
  assert.equal(result.json.oldOccurrences, 2)
  assert.ok(result.json.issues.some(issue => issue.includes('出现 2 次')))
  assert.equal(readFileSync(sandbox.clientPath, 'utf8'), before)
  assert.deepEqual(backupsIn(sandbox.libDir), [])
})

test('PATCHED_LOCAL：版本不匹配的旧补丁输出返回 NEEDS_REVIEW，提示重装官方包', t => {
  const sandbox = createSandbox(t)
  const applied = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(applied.json.result, 'APPLIED')

  const manifestPath = path.join(sandbox.packageDir, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  manifest.version = '9.9.9-next'
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

  const status = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(status.code, 2)
  assert.equal(status.json.state, 'NEEDS_REVIEW')
  assert.equal(status.json.versionMismatch, true)
  assert.equal(status.json.recipeId, 'sidebar-pins-fixture')
  assert.ok(status.json.next.includes('重装官方包'))

  const apply = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(apply.code, 2)
  assert.equal(apply.json.result, 'NEEDS_REVIEW')
  assert.equal(apply.json.changed, false)
})

test('apply：拒绝只读 lib 目录（只读安装/受保护位置）', {
  skip: process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0),
}, t => {
  const sandbox = createSandbox(t)
  const before = readFileSync(sandbox.clientPath, 'utf8')
  chmodSync(sandbox.libDir, 0o555)
  try {
    const status = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
    assert.equal(status.code, 2)
    assert.equal(status.json.state, 'NEEDS_REVIEW')
    assert.equal(status.json.writable, false)
    assert.ok(status.json.issues.some(issue => issue.includes('不可写')))

    const dryRun = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--dry-run', '--json'])
    assert.equal(dryRun.code, 2)
    assert.equal(dryRun.json.result, 'NEEDS_REVIEW')
    assert.equal(dryRun.json.dryRun, true)

    const apply = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
    assert.equal(apply.code, 2)
    assert.equal(apply.json.result, 'NEEDS_REVIEW')
    assert.equal(readFileSync(sandbox.clientPath, 'utf8'), before)
    assert.deepEqual(backupsIn(sandbox.libDir), [])
  } finally {
    chmodSync(sandbox.libDir, 0o755)
  }
})

test('apply：拒绝符号链接形式的运行时文件', {
  skip: process.platform === 'win32',
}, t => {
  const sandbox = createSandbox(t)
  const realFile = path.join(sandbox.libDir, 'client-real.js')
  renameSync(sandbox.clientPath, realFile)
  symlinkSync('client-real.js', sandbox.clientPath)

  const result = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(result.code, 2)
  assert.equal(result.json.state, 'NEEDS_REVIEW')
  assert.ok(result.json.issues.some(issue => issue.includes('符号链接')))
  assert.equal(readFileSync(realFile, 'utf8'), sandbox.officialSource)
})

test('CRLF 官方文件：按 LF 归一化哈希匹配，补丁写出 LF，备份保留原始 CRLF', t => {
  const lfSource = OFFICIAL_PREFIX + BASE_RECIPE.old + OFFICIAL_SUFFIX
  const crlfSource = lfSource.replace(/\n/g, '\r\n')
  const sandbox = createSandbox(t, { source: crlfSource })
  assert.equal(sandbox.recipe.clientSha256, sha256(lfSource))

  const status = run(sandbox.script, ['status', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(status.code, 0)
  assert.equal(status.json.state, 'READY_TO_PATCH')

  const applied = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir, '--json'])
  assert.equal(applied.code, 0, applied.stdout + applied.stderr)
  assert.equal(applied.json.result, 'APPLIED')
  const written = readFileSync(sandbox.clientPath, 'utf8')
  assert.equal(written, sandbox.patchedSource)
  assert.equal(written.includes('\r'), false)
  assert.equal(readFileSync(applied.json.backupPath, 'utf8'), crlfSource)
})

test('安装定位：DSH_INSTALL_DIR 生效，--install-dir 优先于环境变量', t => {
  const sandbox = createSandbox(t)
  const canonicalInstallDir = realpathSync(sandbox.installDir)

  const fromEnv = run(sandbox.script, ['status', '--json'], { DSH_INSTALL_DIR: sandbox.installDir })
  assert.equal(fromEnv.code, 0)
  assert.equal(fromEnv.json.state, 'READY_TO_PATCH')
  assert.equal(fromEnv.json.installDir, canonicalInstallDir)

  const otherInstall = path.join(sandbox.dir, 'install-other')
  cpSync(sandbox.installDir, otherInstall, { recursive: true })
  const otherClient = path.join(otherInstall, 'node_modules', '@deepseek-ai', 'dsh-client-ui-sidebar', 'lib', 'client.js')
  writeFileSync(otherClient, readFileSync(otherClient, 'utf8') + '// other install\n')

  const fromOtherEnv = run(sandbox.script, ['status', '--json'], { DSH_INSTALL_DIR: otherInstall })
  assert.equal(fromOtherEnv.code, 2)
  assert.equal(fromOtherEnv.json.state, 'NEEDS_REVIEW')
  assert.equal(fromOtherEnv.json.installDir, realpathSync(otherInstall))

  const explicitWins = run(sandbox.script, ['status', '--install-dir', sandbox.installDir, '--json'], {
    DSH_INSTALL_DIR: otherInstall,
  })
  assert.equal(explicitWins.code, 0)
  assert.equal(explicitWins.json.state, 'READY_TO_PATCH')
  assert.equal(explicitWins.json.installDir, canonicalInstallDir)

  const missingInstall = run(sandbox.script, ['status', '--install-dir', path.join(sandbox.dir, 'no-such-install'), '--json'])
  assert.equal(missingInstall.code, 2)
  assert.equal(missingInstall.json.result, 'INSTALL_NOT_FOUND')
  assert.equal(missingInstall.json.ok, false)
})

test('JSON：错误和参数错误也输出可解析的 JSON，退出码为 1', t => {
  const sandbox = createSandbox(t)

  const missing = run(sandbox.script, ['status', '--package-dir', path.join(sandbox.dir, 'missing'), '--json'])
  assert.equal(missing.code, 1)
  assert.equal(missing.json.ok, false)
  assert.equal(missing.json.result, 'ERROR')
  assert.equal(missing.json.exitCode, 1)
  assert.ok(missing.json.error.length > 0)

  const badOption = run(sandbox.script, ['apply', '--json', '--dry-run', '--bogus'])
  assert.equal(badOption.code, 1)
  assert.equal(badOption.json.ok, false)
  assert.equal(badOption.json.command, 'apply')
  assert.equal(badOption.json.dryRun, true)
  assert.ok(badOption.json.error.includes('--bogus'))
})

test('selftest：离线校验全部配方语法与补丁行为', t => {
  const sandbox = createSandbox(t)
  const result = run(sandbox.script, ['selftest', '--json'])

  assert.equal(result.code, 0, result.stdout + result.stderr)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.result, 'SELFTEST_OK')
  assert.ok(result.json.recipes.some(item => item.id === 'sidebar-pins-fixture' && item.ok))
  assert.ok(result.json.recipes.some(item => item.id === BASE_RECIPE.id && item.ok))

  const human = run(sandbox.script, ['selftest'])
  assert.equal(human.code, 0)
  assert.ok(human.stdout.includes('自检通过'))
})

test('人类可读输出：apply 成功后提示无需重启、由 client-hmr 热重载，并把验证交给用户', t => {
  const sandbox = createSandbox(t)
  const result = run(sandbox.script, ['apply', '--package-dir', sandbox.packageDir])
  assert.equal(result.code, 0, result.stderr)
  assert.ok(result.stdout.includes('结果: APPLIED'))
  assert.ok(result.stdout.includes('无需重启 DSH'))
  assert.ok(result.stdout.includes('client-hmr'))
  assert.ok(result.stdout.includes('请告知用户自行检查页面效果'))
  assert.ok(result.stdout.includes('不要自动进行页面验证'))
  assert.equal(result.stdout.includes('完全退出并重新启动 DSH'), false)
  assert.equal(result.stdout.includes('不要从当前 DSH 任务内部终止'), true)
})
