---
description: 从零给当前 MC 插件项目接入 mc-testkit（maven 网络插件、禁 includeBuild），跑通最小 smoke
argument-hint: "[后端 MC 版本，默认 1.20.1]"
---

给当前仓库（一个 Bukkit/Paper/Folia 插件 Gradle 项目）从零接入 mc-testkit E2E 编排，先跑通一个最小 smoke。

先读技能 `${CLAUDE_PLUGIN_ROOT}/skills/mc-testkit/SKILL.md` 的「从零接入」路由与 `references/scaffolding-and-integration.md`，严格按它做。**硬约束（务必遵守）**：

1. **只走网络插件、禁用 `includeBuild`**：`settings.gradle.kts` 的 `pluginManagement.repositories` 加 `maven("https://maven.wcpe.top/repository/maven-public/")`；`build.gradle.kts` 用 `id("top.wcpe.mc-testkit") version "<当前版本>"`（当前为 **0.23.1**，以 mc-testkit CHANGELOG 为准）。**绝不** `includeBuild("../mc-testkit")`。
2. **先确认 `template/` 来源，禁止默认选择**：
   - 内置模板快照：用技能目录下 `skills/mc-testkit/assets/mc-testkit-template-v0.23.1.zip`（上游提交 `28b8170`），离线、可复现，含 `quitReconnect.js`（bot 依赖仍钉 `^0.3.0`，受控重连前须升级）。
   - GitHub 实时拉取：从 `wcpe/mc-testkit` 指定 tag/branch/commit 取 `template/`，依赖网络、可对齐上游版本。
   用户未选择时只提问，不复制。用户选择后优先用技能脚本：
   ```bash
   python -X utf8 "${CLAUDE_PLUGIN_ROOT}/skills/mc-testkit/scripts/mc_testkit.py" template --source embedded --destination e2e
   python -X utf8 "${CLAUDE_PLUGIN_ROOT}/skills/mc-testkit/scripts/mc_testkit.py" template --source github --version <当前版本> --destination e2e
   ```
   如必须手工从 GitHub 取（不依赖本机 mc-testkit 副本）：
   ```bash
   rm -rf .tmp/mctk
   git clone --filter=blob:none --sparse https://github.com/wcpe/mc-testkit .tmp/mctk
   # 知道目标版本就 git -C .tmp/mctk checkout <tag/branch/commit> 对齐
   git -C .tmp/mctk sparse-checkout set template
   cp -r .tmp/mctk/template e2e
   ```
3. 改桩：包名（`com.example.e2e`→你的）、`plugin.yml` 的 `main`、`build.gradle.kts` 的 `group`、`paper-api` 到后端 MC 版本（本次用 **$ARGUMENTS**，缺省 1.20.1）。模板 `plugin.yml` 刻意不声明 `api-version`（声明 1.20 会拒载旧版、声明 1.8 会被 1.20+ 拒绝），不要加回。后端 `version` 支持 1.7.10–1.21.1 代表版本与 `26.2` 等新版号，多版本混跑时按版本段设 `MC_TESTKIT_JAVA_HOME_<段>`。
4. `dependencies{}`：`pluginUnderTest` 指**本项目插件 jar**（env 名），桩 jar 作单独 `plugin("HARNESS_JAR")` 注入——**别把桩当 pluginUnderTest**。v0.5.0 起 proxy 可加 `plugin(...)` / `env(...)` / `templateDirectory(...)`，backend 可加 `env(...)` / `templateDirectory(...)`（节点 env 名禁以 `MC_TESTKIT_E2E_` 开头）。
5. 构建桩 fat jar：`./gradlew -p e2e/harness jar`，导出 `HARNESS_JAR` / `MC_TESTKIT_E2E_PLUGIN_UNDER_TEST_JAR`。
6. 声明 `scenario("smoke") { backend = "s1" }`，跑 `./gradlew e2eSmoke -PmcTestkit.botDir=e2e/bot`。

> 模板依赖版本：桩用 `top.wcpe.mc:harness-core:0.5.0`。模板 `bot/package.json` 仍声明 `@wcpe/mc-testkit-bot: ^0.3.0`（上游 v0.23.1 原样）；要跑受控重连 `quit-reconnect`（`delayMs` 需 ≥ 0.4.0），把该依赖改为 `^0.4.0` 并重新生成 lockfile。只有同一后端的多个 bot 场景才考虑 `batch(...)`；`batch` 成员必须直连单后端、全部同后端且有 bot。

把要新增/改的文件与片段全写出来，最后给跑通命令。遵守技能「三条铁律」与「环境坑」（经代理用 via、集群必经代理、压测不用 count、判定只在桩等）。
