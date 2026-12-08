#!/usr/bin/env node
'use strict'
// mc-testkit 护栏：PreToolUse 硬拦截 + PostToolUse 反馈。纯 stdin、无依赖（CJS）。
// 1) 硬规则：Gradle build/settings 文件新增 includeBuild(...mc-testkit...) 时阻断。
//    本技能只允许经 maven 网络插件消费，禁止拼接本地 mc-testkit 源码。
// 2) 软提醒：编辑 e2e 桩/bot 且涉及冻结契约名时，提醒「只是用、别改名」。
// 3) 任何解析/运行异常均 fail-open（exit 0），不误伤正常编辑。

const GRADLE_BUILD_FILE = /(^|[\\/])(?:build|settings)\.gradle(?:\.kts)?$/i
const INCLUDE_BUILD_MC_TESTKIT = /includeBuild\s*\([\s\S]*?mc-testkit[\s\S]*?\)/i
const PATCH_FILE_HEADER = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/
const FROZEN_CONTRACT = /(MC_TESTKIT_E2E_|E2E_READY|E2E_STRESS_RESULT|__mc_testkit_serve__)/

function toolInputOf (input) {
  const toolInput = input && (input.tool_input || input.toolInput)
  return toolInput && typeof toolInput === 'object' ? toolInput : {}
}

function collectText (toolInput) {
  const chunks = []
  for (const key of ['content', 'new_string', 'new_str', 'newText', 'text', 'patch', 'input', 'diff']) {
    if (typeof toolInput[key] === 'string' && toolInput[key]) chunks.push(toolInput[key])
  }
  for (const key of ['edits', 'changes', 'replacements']) {
    if (!Array.isArray(toolInput[key])) continue
    for (const edit of toolInput[key]) {
      if (!edit || typeof edit !== 'object') continue
      for (const field of ['new_string', 'new_str', 'newText', 'text', 'content']) {
        if (typeof edit[field] === 'string' && edit[field]) chunks.push(edit[field])
      }
    }
  }
  return chunks.join('\n')
}

function collectFilePaths (toolInput) {
  const paths = []
  for (const key of ['file_path', 'filePath', 'path', 'notebook_path', 'filename']) {
    if (typeof toolInput[key] === 'string' && toolInput[key]) paths.push(toolInput[key])
  }
  return paths
}

// apply_patch/input 形如 *** Begin Patch / *** Update File: ... / +新增行 / *** End Patch。
// 只检查新增行，删除 includeBuild 或改注释时不会被反向拦截。
function patchSections (text) {
  if (!text.includes('*** Begin Patch') && !/^\*\*\* (?:Add|Update|Delete) File:/m.test(text)) return null
  const sections = []
  let current = null
  for (const line of text.split(/\r?\n/)) {
    const header = PATCH_FILE_HEADER.exec(line)
    if (header) {
      current = { filePath: header[1], addedText: [] }
      sections.push(current)
      continue
    }
    if (line.startsWith('*** End Patch')) {
      current = null
      continue
    }
    if (current && line.startsWith('+')) current.addedText.push(line.slice(1))
  }
  return sections.length ? sections : null
}

function editEntries (toolInput, text) {
  const sections = patchSections(text)
  if (sections) {
    return sections.map((section) => ({
      filePath: section.filePath,
      text: section.addedText.join('\n')
    }))
  }
  const paths = collectFilePaths(toolInput)
  return [{ filePath: paths[0] || '', text }]
}

function isGradleBuildFile (filePath) {
  return GRADLE_BUILD_FILE.test(String(filePath || '').trim())
}

function isHarnessOrBot (filePath) {
  return /[\\/]e2e[\\/](harness|bot)[\\/]/i.test(filePath) ||
    /(McTestkitE2eHarness|ScenarioName|connectAndWait)/.test(filePath)
}

function run (raw) {
  let input
  try {
    input = JSON.parse(raw || '{}')
  } catch (error) {
    return 0
  }

  const toolInput = toolInputOf(input)
  const text = collectText(toolInput)
  if (!text) return 0

  const entries = editEntries(toolInput, text)

  // ① 硬规则：Gradle build/settings 新增 includeBuild 指向 mc-testkit。
  for (const entry of entries) {
    if (!entry.text) continue
    if (entry.filePath && !isGradleBuildFile(entry.filePath)) continue
    if (!INCLUDE_BUILD_MC_TESTKIT.test(entry.text)) continue
    console.error(
      '[mc-testkit 护栏] 检测到 includeBuild(.../mc-testkit)。本技能禁用 includeBuild——' +
      '请改为 maven 网络插件：settings 的 pluginManagement 加 ' +
      'maven("https://maven.wcpe.top/repository/maven-public/")，build.gradle.kts 用 ' +
      'id("top.wcpe.mc-testkit") version "x.y.z"。需要未发布改动就先发版/发快照到 maven 再升 version。'
    )
    return 2
  }

  // ② 软提醒：编辑桩/bot 且涉及冻结契约名（只用不改名）。
  const reminded = new Set()
  for (const entry of entries) {
    if (!entry.filePath || !isHarnessOrBot(entry.filePath)) continue
    if (!FROZEN_CONTRACT.test(entry.text)) continue
    if (reminded.has(entry.filePath)) continue
    reminded.add(entry.filePath)
    console.error(
      '[mc-testkit 护栏] 你在改桩/bot 且涉及冻结契约名（MC_TESTKIT_E2E_ / E2E_READY / __mc_testkit_serve__ 等）。' +
      '这些是编排↔桩↔bot 的冻结契约：用它们没问题，改名三方就对不上——确认你没在改名。'
    )
  }
  return 0
}

let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { raw += chunk })
process.stdin.on('end', () => {
  let code = 0
  try {
    code = run(raw)
  } catch (error) {
    code = 0
  }
  process.exit(code)
})
process.stdin.on('error', () => process.exit(0))
