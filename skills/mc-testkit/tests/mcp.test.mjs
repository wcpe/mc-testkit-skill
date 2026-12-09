import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const server = path.join(repoRoot, 'mcp', 'mc-testkit-mcp.mjs')
const pluginVersion = JSON.parse(readFileSync(path.join(repoRoot, 'plugin.json'), 'utf8')).version

test('MCP initialize and tools/list over stdio', () => {
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mc-testkit-test', version: '0.0.0' }
      }
    },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
  ]
  const result = spawnSync(process.execPath, [server], {
    input: requests.map((request) => JSON.stringify(request)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 10000
  })

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  const messages = result.stdout
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  assert.equal(messages.length, 2)

  const init = messages.find((message) => message.id === 1)
  assert.ok(init, 'initialize response')
  assert.equal(init.result.protocolVersion, '2024-11-05')
  assert.equal(init.result.serverInfo.name, 'mc-testkit')
  assert.equal(init.result.serverInfo.version, pluginVersion)
  assert.deepEqual(init.result.capabilities, { tools: {} })

  const listed = messages.find((message) => message.id === 2)
  assert.ok(listed, 'tools/list response')
  const names = new Set(listed.result.tools.map((tool) => tool.name))
  assert.deepEqual(names, new Set(['mc_testkit_read_result', 'mc_testkit_list_tasks']))
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0)
  }
})
