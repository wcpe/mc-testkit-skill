# mc-testkit-skill

[wcpe/mc-testkit](https://github.com/wcpe/mc-testkit) 的**使用技能**（AI 编码助手插件）：帮助手把 mc-testkit 的 E2E / serve 编排接进 Minecraft 插件项目（Bukkit / Paper / Folia / Spigot 后端，Velocity / Waterfall / BungeeCord 代理），并按纪律写场景、跑任务、读结果、排障。

上游 mc-testkit 本身是 Gradle 编排插件 `top.wcpe.mc-testkit`：负责下载并起真实后端/代理、驱动 mineflayer 机器人、读结果文件判 PASS/FAIL。本仓是它的「怎么用」知识包——技能正文 + 冻结契约护栏 + 模板快照 + 只读 MCP。当前对齐 **mc-testkit v0.23.1**（插件自身 0.21.0）。

仓库根提供 agent-plugins 1.0.0 的 `plugin.json`（平台名 `mc-testkit-skill`）。Claude Code 与 Devin 的插件清单仍使用平台别名 `mc-testkit`，技能内容与版本一致。

## 能力清单

- **接入向导**：maven 网络插件接线（`pluginManagement` 仓库 + `id("top.wcpe.mc-testkit")`）、模板来源确认（内置快照 vs GitHub 实时拉取，必须先问用户）、桩/bot 接线、自测模式（不声明 `pluginUnderTest` 时自动取本模块 `jar` 产物）
- **场景编写**：DSL/桩/bot 三处同 id 登记；冒烟 / bot 驱动 / 集群 `/server` 切服 / 压测钉服 / 单场景多 bot（具名异质 + `count` 同质）/ bot OP 提权 / console `E2E_CMD` 通道与 `execCommand` / 服务端断言登记表 / 生命周期钩子（before/ready/after）
- **DSL 速查**：七个顶层块（`backend`/`proxy`/`scenario`/`dependencies`/`serve`/`versionMatrix`/`batch`）、`mavenPlugin`/`mavenServer` Maven 坐标制品源（支持 `group:artifact:version:classifier` 四段式）、`pluginUnderTest(from=)`/`plugin(from=)` 产物来源、`resultTimeoutSeconds`、`runDirectory` 持久运行目录、spigot 平台、MC 1.7.10–1.21.1 与 26.x 新版号
- **常驻 batch 车道**：`batch("组名") { scenarios(...) }` 共享一次服务端起停、逐场景 rearm 连续判定；`rearmSettleSeconds` / `continueOnFail` / `betweenScenarios` 与批量三件套 env（仅直连单后端 + 有 bot 的场景）
- **受控重连**：`reconnectOnDisconnect({ delayMs })` 与 `MC_TESTKIT_E2E_BOT_RECONNECT_DELAY_MS` 表达「玩家 quit → 离场 N 秒 → 同身份重进」；模板带 `quit-reconnect` 三态观测样例
- **共享构件**：桩 `top.wcpe.mc:harness-core:0.5.0`（含常驻批量复位 / rearm）；受控重连需 bot `@wcpe/mc-testkit-bot >= 0.4.0`（模板 `package.json` 仍钉 `^0.3.0`，用前需升级）
- **serve 持久手测**：起真实服务端挂住供真人连入；控制台 stdin 命令（v0.13+）与 Windows ConPTY 附加控制台；人机混场自驱 bot
- **排障**：假绿（无条件 PASS 占位）、三处 id 不一致、冻结契约名误改、`output-run.state` 接手被拒与 `stopE2eProcesses`、bot 输出预算超限、Maven 坐标解析失败、`-SNAPSHOT` 陈旧镜像/changing-module 缓存（0.23.1 已修）、私有 npm 源 404/401
- **可选冻结契约检查**。默认不在每次编辑时启动 Node。手动启用后，`PreToolUse` 拦截 Gradle build/settings 新增 `includeBuild(".../mc-testkit")`，`PostToolUse` 继续检查并提醒保护冻结契约名。

## 安装

### Claude Code 插件

仓库根带 `.claude-plugin/plugin.json`，默认加载技能与命令。

```bash
claude plugin add /path/to/mc-testkit-skill   # 或按 marketplace 插件装入
```

斜杠命令：`/mc-testkit-init`（从零接入跑通 smoke）、`/mc-testkit-scenario`（三处登记新场景）、`/mc-testkit-serve`（持久手测）。

### Codex 插件

`.codex-plugin/plugin.json`（`skills` → `./skills/`、`mcpServers` → `./.codex-mcp.json`），按 Codex 插件目录装入。旧的 `.codex-plugin/mcp.json` 保留兼容。

### Devin 插件

`.devin-plugin/plugin.json` manifest + `skills/mc-testkit/SKILL.md` + 根 `.mcp.json`（mc-testkit MCP：读结果文件 / 列生成任务，Node 直跑）。在 Devin 侧用仓库 URL 安装即可。

### 按需启用冻结契约检查

在自己的插件副本中，将对应平台清单的 `hooks` 字段指向 `./hooks/optional/claude.json`、`./hooks/optional/codex.json` 或 `./hooks/optional/devin.json`。只为实际使用的平台启用一次。启用后，匹配的编辑操作会经 `hooks/run-hook.mjs` 启动 Node。禁用自动检查时，仍须遵守技能中的构建与冻结契约规则。

### 任何只认技能目录的 agent

把 `skills/mc-testkit/` 整个目录拷进 agent 的技能目录即可。

## 目录结构

```
plugin.json                  # agent-plugins 1.0.0 根清单（mc-testkit-skill）
.claude-plugin/plugin.json   # Claude Code manifest
.codex-plugin/plugin.json    # Codex manifest
.devin-plugin/plugin.json    # Devin manifest
.mcp.json                    # Claude/Devin MCP server（node mcp/mc-testkit-mcp.mjs）
.codex-mcp.json              # Codex MCP server（内容与 .codex-plugin/mcp.json 等价）
hooks/                       # 护栏脚本及共用启动器 run-hook.mjs
hooks/optional/              # 可选的 claude.json、codex.json、devin.json 配置
commands/                    # 3 个斜杠命令
mcp/                         # 只读 MCP server 实现
skills/mc-testkit/
  SKILL.md                   # 触发/路由/铁律/完成判据
  assets/                    # 内置模板快照（v0.23.1 zip；v0.18.0 旧快照保留）
  references/                # scaffolding-and-integration / authoring-scenarios / dsl-tasks-and-env / troubleshooting
  scripts/resolve-template.mjs  # 内置/GitHub 模板统一复制（0.4.1–0.23.1 已发布版本↔提交映射，默认 0.23.1）
  tests/                     # 四端清单、hook、MCP、resolve-template 自测（node --test）
```

## 边界

- 本仓不实现 mc-testkit 本体——编排插件、模板、共享构件（`harness-core` / `@wcpe/mc-testkit-bot`）都在上游 [wcpe/mc-testkit](https://github.com/wcpe/mc-testkit)，权威接口契约见其 `docs/API.md`。
- 只走 maven 网络插件消费（`maven.wcpe.top`），**禁用 `includeBuild`** 接 mc-testkit 源码。
