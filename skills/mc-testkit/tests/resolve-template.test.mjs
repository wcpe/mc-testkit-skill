import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import * as resolver from '../scripts/resolve-template.mjs'

const {
  DEFAULT_VERSION,
  EMBEDDED_ARCHIVE,
  normalizeRef,
} = resolver

const skillRoot = fileURLToPath(new URL('..', import.meta.url))
const script = join(skillRoot, 'scripts', 'resolve-template.mjs')

test('default embedded snapshot is the 0.23.1 release', () => {
  assert.equal(DEFAULT_VERSION, '0.23.1')
  assert.equal(EMBEDDED_ARCHIVE, 'mc-testkit-template-v0.23.1.zip')
  assert.equal(existsSync(join(skillRoot, 'assets', EMBEDDED_ARCHIVE)), true)
  assert.equal(EMBEDDED_ARCHIVE.includes(DEFAULT_VERSION), true)
})

test('version refs normalize to verified release commits', () => {
  assert.equal(
    normalizeRef('0.23.1'),
    '28b817082c6b2da23a17cbd6ac482b77b6f95d0c',
  )
  assert.equal(normalizeRef('v0.23.1'), normalizeRef('0.23.1'))
  assert.equal(normalizeRef('0.22.0'), 'b7106ad5b1df2a01dab766dd03972fc1655eb9fb')
  assert.equal(normalizeRef('0.5.1'), 'b5452ab454f1e2fe52535625c284db9fb07fc312')
  for (const version of ['0.5.1', '0.18.1', '0.19.0', '0.20.1', '0.22.0', '0.23.0', '0.23.1']) {
    assert.match(normalizeRef(version), /^[0-9a-f]{40}$/, `${version} commit`)
  }
  assert.equal(
    new Set(resolver.listVersionsInRange('0.18.0', DEFAULT_VERSION)).size,
    resolver.listVersionsInRange('0.18.0', DEFAULT_VERSION).length,
  )
  assert.deepEqual(
    resolver.listVersionsInRange('0.23.0', DEFAULT_VERSION),
    ['0.23.0', '0.23.1'],
  )
  assert.match(normalizeRef('9.99.99'), /^v9\.99\.99$/)
  assert.equal(normalizeRef('a'.repeat(40)), 'a'.repeat(40))
})

test('embedded archive contains the 0.23.1 quitReconnect template', () => {
  const archive = join(skillRoot, 'assets', EMBEDDED_ARCHIVE)
  const data = readFileSync(archive)
  assert.equal(data.subarray(0, 4).toString('hex'), '504b0304')
  assert.ok(data.includes(Buffer.from('template/bot/src/scenarios/quitReconnect.js')))
  assert.ok(data.includes(Buffer.from('template/harness/src/main/kotlin/com/example/e2e/ScenarioName.kt')))
  assert.ok(data.includes(Buffer.from('template/bot/test/quitReconnect.test.js')))
})

test('copies embedded template without leaking absolute destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mctk-template-'))
  const destination = join(root, 'e2e')
  const workDir = join(root, 'work')

  try {
    const result = spawnSync(
      process.execPath,
      [
        script,
        '--source',
        'embedded',
        '--destination',
        destination,
        '--work-dir',
        workDir,
      ],
      { encoding: 'utf8' },
    )

    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /mc-testkit-template-v0\.23\.1\.zip/)
    assert.equal(result.stdout.includes(root), false)
    assert.equal(result.stderr.includes(root), false)
    assert.equal(existsSync(join(destination, 'harness', 'build.gradle.kts')), true)
    assert.equal(existsSync(join(destination, 'bot', 'src', 'connectAndWait.js')), true)
    assert.equal(existsSync(join(destination, 'bot', 'src', 'scenarios', 'quitReconnect.js')), true)
    assert.equal(existsSync(join(destination, 'bot', 'test', 'quitReconnect.test.js')), true)
    assert.equal(existsSync(workDir), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('copies the retained 0.18.0 snapshot when explicitly requested', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mctk-template-legacy-'))
  const destination = join(root, 'e2e')
  const workDir = join(root, 'work')

  try {
    const result = spawnSync(
      process.execPath,
      [
        script,
        '--source',
        'embedded',
        '--version',
        '0.18.0',
        '--destination',
        destination,
        '--work-dir',
        workDir,
      ],
      { encoding: 'utf8' },
    )

    assert.equal(result.status, 0, result.stderr || result.stdout)
    assert.match(result.stdout, /mc-testkit-template-v0\.18\.0\.zip/)
    assert.equal(existsSync(join(destination, 'harness', 'build.gradle.kts')), true)
    assert.equal(existsSync(join(destination, 'bot', 'src', 'connectAndWait.js')), true)
    assert.equal(existsSync(workDir), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('documented embedded snapshot and template reference stay in sync', () => {
  const skill = readFileSync(join(skillRoot, 'SKILL.md'), 'utf8')
  for (const expected of [
    EMBEDDED_ARCHIVE,
    DEFAULT_VERSION,
    '28b817082c6b2da23a17cbd6ac482b77b6f95d0c',
  ]) {
    assert.equal(skill.includes(expected), true, `SKILL.md missing ${expected}`)
  }
  const command = readFileSync(join(skillRoot, '..', '..', 'commands', 'mc-testkit-init.md'), 'utf8')
  assert.equal(command.includes(`mc-testkit-template-v${DEFAULT_VERSION}.zip`), true)
  for (const version of resolver.listVersionsInRange('0.18.0', DEFAULT_VERSION)) {
    assert.match(resolver.normalizeRef(version), /^[0-9a-f]{40}$/, `${version} commit`)
  }
})
