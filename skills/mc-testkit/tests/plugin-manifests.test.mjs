import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const readJson = (...parts) => JSON.parse(readFileSync(path.join(repoRoot, ...parts), 'utf8'))

test('four plugin manifests stay aligned', () => {
  const root = readJson('plugin.json')
  const codex = readJson('.codex-plugin', 'plugin.json')
  const claude = readJson('.claude-plugin', 'plugin.json')
  const devin = readJson('.devin-plugin', 'plugin.json')

  assert.equal(root.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
  assert.equal(root.name, 'mc-testkit-skill')
  assert.equal(codex.name, 'mc-testkit-skill')
  assert.equal(claude.name, 'mc-testkit')
  assert.equal(devin.name, 'mc-testkit')

  for (const manifest of [root, codex, claude, devin]) {
    assert.equal(manifest.version, '0.20.0')
    assert.equal(manifest.license, 'MIT')
    assert.equal(manifest.homepage, 'https://github.com/wcpe/mc-testkit-skill')
    assert.equal(manifest.repository, 'https://github.com/wcpe/mc-testkit-skill')
  }

  for (const field of ['description', 'author', 'homepage', 'repository', 'license', 'keywords']) {
    assert.deepEqual(root[field], codex[field], `root plugin.json ${field} must match Codex manifest`)
  }
  assert.deepEqual([...claude.keywords].sort(), [...codex.keywords].sort())
  assert.deepEqual([...devin.keywords].sort(), [...codex.keywords].sort())
})

test('manifest hook and MCP paths resolve', () => {
  const codex = readJson('.codex-plugin', 'plugin.json')
  const claude = readJson('.claude-plugin', 'plugin.json')
  const devin = readJson('.devin-plugin', 'plugin.json')

  assert.equal(codex.skills, './skills/')
  assert.equal(codex.mcpServers, './.codex-mcp.json')
  assert.equal(codex.hooks, './hooks/codex.json')
  assert.equal(claude.hooks, undefined, 'Claude auto-loads hooks/hooks.json; declaring it again duplicates hooks')
  assert.equal(devin.mcpServers['mc-testkit'].command, 'node')
  assert.equal(devin.mcpServers['mc-testkit'].args[0], 'mcp/mc-testkit-mcp.mjs')
  assert.equal(devin.mcpServers['mc-testkit'].cwd, '.')
  assert.equal(devin.hooks, './hooks.json')

  for (const relative of [
    'plugin.json',
    '.codex-mcp.json',
    '.mcp.json',
    'hooks.json',
    'hooks/hooks.json',
    'hooks/claude.json',
    'hooks/codex.json',
    'hooks/run-hook.mjs',
    'hooks/guard-mc-testkit.js',
    'mcp/mc-testkit-mcp.mjs',
    'skills/mc-testkit/SKILL.md',
  ]) {
    assert.equal(existsSync(path.join(repoRoot, relative)), true, `missing ${relative}`)
  }

  const codexMcp = readJson('.codex-mcp.json')
  const legacyMcp = readJson('.codex-plugin', 'mcp.json')
  assert.deepEqual(codexMcp, legacyMcp)
  assert.equal(codexMcp.mcpServers['mc-testkit'].cwd, '.')
  assert.equal(codexMcp.mcpServers['mc-testkit'].args[0], './mcp/mc-testkit-mcp.mjs')
  assert.equal(existsSync(path.join(repoRoot, codexMcp.mcpServers['mc-testkit'].args[0])), true)

  const claudeMcpArg = readJson('.mcp.json').mcpServers['mc-testkit'].args[0]
  assert.match(claudeMcpArg, /^\$\{[A-Z_]+\}\/mcp\/mc-testkit-mcp\.mjs$/)
  assert.equal(existsSync(path.join(repoRoot, claudeMcpArg.replace(/^\$\{[A-Z_]+\}/, ''))), true)
})

test('cross-host hook configs use the same matcher and launcher', () => {
  const claudeHooks = readJson('hooks', 'hooks.json')
  const claudeAlias = readJson('hooks', 'claude.json')
  const codexHooks = readJson('hooks', 'codex.json')
  const devinHooks = readJson('hooks.json')

  assert.deepEqual(claudeAlias, claudeHooks)
  const claudeEvents = claudeHooks.hooks
  const codexEvents = codexHooks.hooks
  assert.ok(Array.isArray(claudeEvents.PreToolUse))
  assert.ok(Array.isArray(claudeEvents.PostToolUse))
  assert.ok(Array.isArray(codexEvents.PreToolUse))
  assert.ok(Array.isArray(codexEvents.PostToolUse))
  assert.ok(Array.isArray(devinHooks.PreToolUse))
  assert.ok(Array.isArray(devinHooks.PostToolUse))

  const matchers = [
    claudeEvents.PreToolUse[0].matcher,
    claudeEvents.PostToolUse[0].matcher,
    codexEvents.PreToolUse[0].matcher,
    codexEvents.PostToolUse[0].matcher,
    devinHooks.PreToolUse[0].matcher,
    devinHooks.PostToolUse[0].matcher,
  ]
  assert.equal(new Set(matchers).size, 1)
  for (const tool of ['apply_patch', 'Edit', 'Write', 'MultiEdit', 'edit', 'write', 'str_replace_editor', 'replace']) {
    assert.match(matchers[0], new RegExp(`(^|\\|)${tool}(\\||$)`))
  }

  const commands = [
    [claudeEvents.PreToolUse[0], '--host claude'],
    [claudeEvents.PostToolUse[0], '--host claude'],
    [codexEvents.PreToolUse[0], '--host codex'],
    [codexEvents.PostToolUse[0], '--host codex'],
    [devinHooks.PreToolUse[0], '--host devin'],
    [devinHooks.PostToolUse[0], '--host devin'],
  ]
  for (const [entry, hostFlag] of commands) {
    const command = entry.hooks[0].command
    assert.match(command, /run-hook\.mjs/)
    assert.ok(command.includes(hostFlag), `missing ${hostFlag}: ${command}`)
    assert.match(command, /guard-mc-testkit\.js/)
  }
})
