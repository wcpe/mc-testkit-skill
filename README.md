# mc-testkit-skill

[wcpe/mc-testkit](https://github.com/wcpe/mc-testkit) 的**使用技能**（AI 编码助手插件）：帮助手把 mc-testkit 的 E2E / serve 编排接进 Minecraft 插件项目（Bukkit / Paper / Folia / Spigot 后端，Velocity / Waterfall / BungeeCord 代理），并按纪律写场景、跑任务、读结果、排障。

上游 mc-testkit 本身是 Gradle 编排插件 `top.wcpe.mc-testkit`：负责下载并起真实后端/代理、驱动 mineflayer 机器人、读结果文件判 PASS/FAIL。本仓是它的「怎么用」知识包——技能正文 + 模板快照 + 按需执行的本地工具。当前对齐 **mc-testkit v0.23.1**（插件自身 0.22.0）。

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
- **冻结契约检查**。按需检查 Gradle build/settings 中的本地 `includeBuild` 与桩、机器人中的冻结名称，编辑时不启动进程。

## 安装

### Claude Code 插件

仓库根带 `.claude-plugin/plugin.json`，默认加载技能与命令。

```bash
claude plugin add /path/to/mc-testkit-skill   # 或按 marketplace 插件装入
```

斜杠命令：`/mc-testkit-init`（从零接入跑通 smoke）、`/mc-testkit-scenario`（三处登记新场景）、`/mc-testkit-serve`（持久手测）。

### Codex 与 Devin

Codex 从市场安装 `mc-testkit-skill@wcpe`。Devin 使用仓库 URL 和 `.devin-plugin/plugin.json`。两者均加载 `skills/mc-testkit/SKILL.md`。

## 按需使用

插件不再注册 MCP 或编辑钩子。以下命令只需要 Python 3.9+ 标准库。机器人仍依赖 Node.js。将 `SKILL_DIR` 指向插件的 `skills/mc-testkit` 目录，在消费项目根目录执行。

```bash
python -X utf8 "$SKILL_DIR/scripts/mc_testkit.py" result buy-success
python -X utf8 "$SKILL_DIR/scripts/mc_testkit.py" tasks
python -X utf8 "$SKILL_DIR/scripts/mc_testkit.py" check settings.gradle.kts build.gradle.kts e2e/bot/src/connectAndWait.js
python -X utf8 "$SKILL_DIR/scripts/mc_testkit.py" template --help
```

- 原 `mc_testkit_read_result` 改用 `result`，直接输出场景 properties 文件。原 `mc_testkit_list_tasks` 改用 `tasks`，通过项目的 Gradle Wrapper 执行 `:tasks --all --console=plain`，仅用于受信任的项目。两者均支持 `--project-dir`。
- `check` 接收一个或多个文件。也可通过标准输入传入 `--patch`（apply_patch 格式，只检查新增行）或 `--event`（编辑事件 JSON）。检测到用 `includeBuild` 引入 mc-testkit 返回 2，触及冻结契约名时提醒复核。正常返回 0，操作失败返回 1。
- `template` 需先确认来源并指定 `--source embedded` 或 `--source github` 及 `--destination`。保留 `--version`、`--repo`、`--work-dir` 和 `--force`。只有用户同意覆盖时才使用 `--force`。远端来源需安装 Git。

## 任何只认技能目录的 agent

把 `skills/mc-testkit/` 整个目录拷进 agent 的技能目录即可。

## 目录结构

```
plugin.json                  # agent-plugins 1.0.0 根清单（mc-testkit-skill）
.claude-plugin/plugin.json   # Claude Code manifest
.codex-plugin/plugin.json    # Codex manifest
.devin-plugin/plugin.json    # Devin manifest
commands/                    # 3 个斜杠命令
skills/mc-testkit/
  SKILL.md                   # 触发/路由/铁律/完成判据
  assets/                    # 内置模板快照（v0.23.1 zip；v0.18.0 旧快照保留）
  references/                # scaffolding-and-integration / authoring-scenarios / dsl-tasks-and-env / troubleshooting
  scripts/mc_testkit.py      # 模板、检查、结果、任务
  scripts/template-refs.json # 0.4.1–0.23.1 已发布版本与提交映射
  tests/                     # python -B -m unittest discover -s skills/mc-testkit/tests
```

## 边界

- 本仓不实现 mc-testkit 本体——编排插件、模板、共享构件（`harness-core` / `@wcpe/mc-testkit-bot`）都在上游 [wcpe/mc-testkit](https://github.com/wcpe/mc-testkit)，权威接口契约见其 `docs/API.md`。
- 只走 maven 网络插件消费（`maven.wcpe.top`），**禁用 `includeBuild`** 接 mc-testkit 源码。
