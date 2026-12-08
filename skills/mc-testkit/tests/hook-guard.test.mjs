import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const guard = path.join(repoRoot, 'hooks', 'guard-mc-testkit.js')
const launcher = path.join(repoRoot, 'hooks', 'run-hook.mjs')

function runHook (payload) {
  return spawnSync(process.execPath, [guard], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 10000
  })
}

function patchPayload (filePath, addedLines) {
  const patch = [
    '*** Begin Patch',
    `*** Update File: ${filePath}`,
    '@@',
    ...addedLines.map((line) => `+${line}`),
    '*** End Patch'
  ].join('\n')
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: { input: patch }
  }
}

test('PreToolUse blocks includeBuild pointing at mc-testkit', () => {
  const result = runHook(patchPayload('build.gradle.kts', ['includeBuild("../mc-testkit")']))
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /禁用 includeBuild/)
})

test('PreToolUse also covers settings.gradle and settings.gradle.kts', () => {
  for (const file of ['settings.gradle', 'settings.gradle.kts']) {
    const result = runHook(patchPayload(file, ['includeBuild(file("../mc-testkit"))']))
    assert.equal(result.status, 2, `${file}: ${result.stderr}`)
  }
})

test('PreToolUse blocks Write, Edit, and str_replace_editor payloads', () => {
  const payloads = [
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: {
        file_path: 'build.gradle.kts',
        content: 'plugins {}\nincludeBuild("../mc-testkit")\n'
      }
    },
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: {
        file_path: 'build.gradle.kts',
        old_string: '',
        new_string: 'includeBuild("../mc-testkit")\n'
      }
    },
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'str_replace_editor',
      tool_input: {
        path: 'build.gradle',
        old_str: '',
        new_str: "includeBuild('../mc-testkit')\n"
      }
    },
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      tool_input: {
        file_path: 'settings.gradle.kts',
        old_string: '',
        new_string: 'includeBuild(\n  "../mc-testkit"\n)\n'
      }
    }
  ]
  for (const payload of payloads) {
    const result = runHook(payload)
    assert.equal(result.status, 2, `${payload.tool_name}: ${result.stderr}`)
  }
})

test('normal maven plugin build edits are allowed', () => {
  const result = runHook(patchPayload('build.gradle.kts', [
    'plugins {',
    '    id("top.wcpe.mc-testkit") version "0.18.0"',
    '}'
  ]))
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
})

test('documentation mentions and includeBuild removals are allowed', () => {
  const docs = runHook(patchPayload('README.md', ['Do not use includeBuild("../mc-testkit").']))
  assert.equal(docs.status, 0, docs.stderr)

  const removal = runHook({
    hook_event_name: 'PreToolUse',
    tool_name: 'apply_patch',
    tool_input: {
      input: [
        '*** Begin Patch',
        '*** Update File: build.gradle.kts',
        '@@',
        '-includeBuild("../mc-testkit")',
        '+// consume mc-testkit via the maven network plugin',
        '*** End Patch'
      ].join('\n')
    }
  })
  assert.equal(removal.status, 0, removal.stderr)
})

test('PostToolUse keeps the hard rule and malformed input fails open', () => {
  const post = runHook({
    hook_event_name: 'PostToolUse',
    tool_name: 'Write',
    tool_input: {
      file_path: 'build.gradle.kts',
      content: 'includeBuild("../mc-testkit")\n'
    }
  })
  assert.equal(post.status, 2, post.stderr)

  const invalid = runHook('{not json')
  assert.equal(invalid.status, 0, invalid.stderr)

  const empty = runHook({ hook_event_name: 'PreToolUse', tool_input: null })
  assert.equal(empty.status, 0, empty.stderr)
})

test('run-hook launcher forwards the guard block exit code', () => {
  const result = spawnSync(process.execPath, [launcher, '--host', 'codex', 'guard-mc-testkit.js'], {
    cwd: repoRoot,
    input: JSON.stringify(patchPayload('build.gradle.kts', ['includeBuild("../mc-testkit")'])),
    encoding: 'utf8',
    timeout: 10000
  })
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /禁用 includeBuild/)
})
