# 写 E2E 场景

怎么在桩（harness，Kotlin）与机器人（bot，JS）里写一个场景。先掌握「三处登记」这个不变量，再按 简单 → 集群 → 压测 → 多 bot 套对应配方。所有 id 用 **kebab-case**，三处一字不差。

## 目录
- [三处登记配方](#三处登记配方)
- [桩侧通用件](#桩侧通用件你会反复用到的)
- [简单场景（单后端 + 机器人驱动）](#简单场景单后端--机器人驱动)
- [集群场景（跨服切换 + 一致性）](#集群场景跨服切换--一致性)
- [压测场景（N 服 × M bot 钉服）](#压测场景n-服--m-bot-钉服)
- [单场景多 bot](#单场景多-bot)
- [常驻批量车道](#常驻批量车道)
- [受控重连（quit → 离场 → 同身份重进）](#受控重连quit--离场--同身份重进)
- [自检](#写完一个场景的自检)

---

## 三处登记配方

加一个场景（示例 id `buy-success`）固定改三处，用同一个 id：

**① DSL（消费方 `build.gradle.kts`）**
```kotlin
scenario("buy-success") {
    backend = "s1"
    bot { username = "BuyBot"; action = "buy-success" }
}
```

**② 桩（`harness/.../ScenarioName.kt` + 主体 `dispatchScenario`）**
```kotlin
// ScenarioName.kt：枚举名随意，但 .id 必须是那个 kebab id
BUY_SUCCESS("buy-success"),

// McTestkitE2eHarnessPlugin.dispatchScenario：加一个分支
ScenarioName.BUY_SUCCESS -> prepareBuySuccess(player)
```

**③ 机器人（`bot/src/scenarios/buySuccess.js` + `connectAndWait.js` 分发表）**
```js
// connectAndWait.js 顶部 require + scenarioRunner() 里加 case
const runBuySuccess = require('./scenarios/buySuccess')
// ...
case 'buy-success':
  return runBuySuccess
```

漏任一处的后果：桩 `ScenarioName.from(id)` 抛「未知场景」直接判失败；或 bot 落到 `default` no-op 分支「保持在线啥也不干」直到超时 FAIL。**这是最高频的接线 bug，写完先核三处。**

---

## 桩侧通用件（你会反复用到的）

桩骨架（`McTestkitE2eHarnessPlugin`）已备好这些，写场景直接调：

- `prepareTestPlayer(player)`：清背包 + 挂示例授权位（按被测插件真实权限节点替换 `EXAMPLE_PERMISSION`）。
- `sendReadySignal(player)`：发 `E2E_READY:<scenario>`（幂等），通知 bot 可开始驱动。
- `armScenarioTimeout()`：挂场景整体超时，到时未判定则 FAIL。
- `passScenario(message, details)` / `failScenario(message)`：写结果文件 + 延迟关服（都幂等，靠 `completed` CAS 门防重复）。`details` 是 `Map<String,String>`，写场景特定结果键。
- 异步事件里判定要切回主线程，用桩骨架的 **Folia 兼容调度助手** `runSync { passScenario(...) }`（立即）/ `runLater(ticks) { ... }`（延迟）——**不要**直接 `server.scheduler.runTask*`。聊天事件 `AsyncPlayerChatEvent` 是异步的，且 Folia 后端上裸用 Bukkit 全局调度器会抛 `UnsupportedOperationException`；`runSync`/`runLater` 反射探测 Folia 走 `GlobalRegionScheduler`、Paper 走原调度器，一份桩两边都跑。

**判定信号从哪来**（替换掉示例的无条件 PASS）：
1. **被测插件的 Bukkit 事件**：桩 `implements Listener`，监听被测插件触发的事件（购买成功事件、库存变更等），在回调里 `passScenario`。
2. **bot 经控制消息回报**：bot 完成关键步后发一条约定聊天，桩收到即判（参照跨服的到达确认）。
3. **查共享 DB / 缓存**：桩直接查被测插件写入的库 / 缓存断言业务不变量（压测「不超卖」等典型用这种）。

```kotlin
/** 真实购买场景：装备玩家 → 发就绪 → 监听被测插件的购买结果事件判定。 */
private fun prepareBuySuccess(player: Player) {
    prepareTestPlayer(player)
    sendReadySignal(player)        // bot 收到后去开 GUI、点购买
    armScenarioTimeout()
    // 判定不在这里"无条件延时 PASS"，而是由下面的事件监听 / DB 查询触发。
}

// 监听被测插件的业务事件（示例；换成你插件真实的事件类型）
@EventHandler
fun onPurchaseComplete(event: YourPluginPurchaseEvent) {
    if (completed.get()) return
    if (event.isSuccess) {
        passScenario(
            message = "购买成功，扣费与发奖一致",
            details = mapOf("txId" to event.txId, "rewardCount" to "1", "costLeft" to "0"),
        )
    } else {
        failScenario("购买失败：${event.reason}")
    }
}
```

> 删掉模板里 `prepareExampleBotScenario` 那段「延时后无条件 `passScenario`」——它只是演示「PASS 写在哪」，留着就是假绿。

---

## 简单场景（单后端 + 机器人驱动）

bot 侧：进服等就绪信号 → 做玩家操作 → 保持在线等桩判定。**bot 不判 PASS/FAIL**。

```js
// bot/src/scenarios/buySuccess.js
'use strict'
const { waitForMessage } = require('../lib/messages')

module.exports = async function runBuySuccess(context) {
  const { bot, config, log } = context

  // 1) 等桩的就绪信号（冻结协议 E2E_READY）
  await waitForMessage(
    bot,
    (text) => text.includes(`E2E_READY:${config.action}`),
    config.readyTimeoutMs,
    `E2E_READY:${config.action}`,
  )

  // 2) 像玩家一样操作：发命令开店、开 GUI、点购买槽位……（业务特定）
  //    mineflayer 提供窗口/物品 API：bot.openChest / window.click / bot.clickWindow 等；
  //    模板刻意不预置 GUI 点击助手，按你的真实交互自补。
  bot.chat('/shop open')
  // const window = await waitForWindow(bot)         // 自写：等 windowOpen
  // await bot.clickWindow(slot, 0, 0)               // 点购买槽

  // 3) 操作完保持在线，等桩按业务事件/DB 判定并关服。
  log('购买操作已发出，等待桩判定 / 关服')
}
```

跑：`./gradlew e2eBuySuccessWithBot -PmcTestkit.botDir=<你的 bot 目录>`。透传业务参数用 DSL 的 `bot { env("MYPLUGIN_SHOP_SLOT", "11") }`，bot 侧 `process.env.MYPLUGIN_SHOP_SLOT` 读。

---

## 集群场景（跨服切换 + 一致性）

形态：`backends("s1","s2")` + `via="wf"`。N 后端全后台起，代理单 listener + N 具名 server，bot 经代理 `/server <name>` 切。**桩是对称的**——每个后端的桩都装备入服玩家 + 发就绪。

bot 侧（参照 `crossServerBot.js`）：按 `CLUSTER_BACKENDS` 顺序切服，切后等再次 spawn，最后发到达标记：

```js
const backends = String(process.env.MC_TESTKIT_E2E_CLUSTER_BACKENDS || '')
  .split(',').map((s) => s.trim()).filter(Boolean)
await waitForMessage(bot, (t) => t.includes(`E2E_READY:${config.action}`), config.readyTimeoutMs, 'ready')
for (const target of backends.slice(1)) {   // 首个是落地服，从第 2 个起切
  const spawnedAgain = waitForNextSpawn(bot) // 自写：bot.once('spawn', ...)
  bot.chat(`/server ${target}`)
  await spawnedAgain
  // 切服前后做业务操作 + 校验：如在 s1 写入数据，切到 s2 读回断言一致
}
bot.chat('E2E_CLUSTER_ARRIVED')   // 场景特定标记（非冻结协议），触发桩判定
```

桩侧：收到到达标记即判 PASS（示例）。**真实跨服一致性**把到达标记换成业务断言：bot 在 s1 改了背包/经济，切到 s2，桩查共享库确认数据跟着过来了、没回档。用 `MC_TESTKIT_E2E_BACKEND_NAME`（经 `harnessConfig.backendName`）区分「现在判的是哪台」，结果 `details` 里写 `arrivedServer` / `backendName` 便于定位。

**崩溃接管类**（FR-15）：集群代理 listener `priorities` 含全部后端，默认后端宕机时 bot 重连回退到存活后端——可据此测「某后端崩 → bot 落到存活后端 → 由它在归属租约 TTL 过期后接管上线」。模板已带薄示例可照抄：桩 `ScenarioName.CRASH_TAKEOVER` + bot `scenarios/crashTakeover.js`——bot 发场景特定标记 `E2E_TRIGGER_CRASH` 令默认后端 `Runtime.halt` 模拟宕机，断线后经代理 fallback 重连到存活后端发 `E2E_CLUSTER_ARRIVED`，存活桩判到达。框架层 fallback 路由到此为止；**业务层**租约 TTL 接管仍由你的桩在存活后端查共享 DB 改判。

---

## 压测场景（N 服 × M bot 钉服）

形态：`backends(...)` + `stress { botsPerServer = N; durationSeconds = T }`（+ 可选 `via`）。每服 N 个 bot 进程钉本服持续随机施压，各服桩收集本服各 bot 的 `E2E_STRESS_RESULT` 聚合写**本服**结果，框架读全部 per-server 结果聚合判定。**禁用 `count`/多 bot**（规模走 `botsPerServer`）。

bot 侧（参照 `continuousStress.js`）：用 `seed xor botIndex` 播种确定性 RNG，循环里跑**真实业务动作**（替换掉示例的假动作），按返回码分桶，到时上报：

```js
const { mulberry32, jitter, sleep } = require('../lib/random')
await waitForMessage(bot, (t) => t.includes(`E2E_READY:${config.action}`), config.readyTimeoutMs, 'ready')
const rng = mulberry32((config.botIndex ^ config.randomSeed) >>> 0)
const stats = { ok: 0, err: 0, buckets: {} }
const deadline = Date.now() + config.durationMs   // 比桩计时早约 10s 停，留上报窗口
while (Date.now() < deadline) {
  // ← 这里换成真实业务操作（经 GUI/命令随机购买等），按真实返回码记 ok/err 与 buckets
  await sleep(jitter(rng, 50, 50))
}
bot.chat(`E2E_STRESS_RESULT:ok=${stats.ok},err=${stats.err},buckets=${JSON.stringify(stats.buckets)}`)
await sleep(2000)
```

桩侧（参照 `finalizeContinuousStress`）：每个 bot 入服都装备 + 发就绪（不走单次门），收集 `E2E_STRESS_RESULT`，到 duration 末聚合。**业务不变量在这里查共享 DB 断言**：

```kotlin
private fun finalizeContinuousStress() {
    if (!stressFinalized.compareAndSet(false, true)) return
    // 框架只收集 + 聚合；真实「不超卖」「账实一致」请在此查共享 DB / 缓存改判：
    val soldFromDb = queryYourSharedDb()           // 你的查询
    val claimedFromBots = stressResults.values.sumOf { parseOk(it) }
    if (soldFromDb <= STOCK && soldFromDb == claimedFromBots) {
        passScenario("压测不变量成立：售出=$soldFromDb 未超卖", buildDetails())
    } else {
        failScenario("压测不变量被破坏：DB 售出=$soldFromDb 上限=$STOCK 各 bot 声称=$claimedFromBots")
    }
}
```

跑：`./gradlew e2eContinuousStressStress -PmcTestkit.botDir=<bot 目录>`（注意 `Stress` 后缀叠字是对的）。规模在 DSL 调（`botsPerServer` / 后端数），`STRESS_RANDOM_SEED` 可复现一次失败的压测。

---

## 单场景多 bot

一个 scenario 驱动多个 bot，复用既有任务名（起多个 bot 进程，随场景结束全部按 pid 收尾）。模板带薄示例可照抄起手：桩 `ScenarioName.MULTI_BOT` + bot `scenarios/multiBot.js`（多个唯一 username 的 bot 直连入服，桩按入服玩家名收集、settle 窗口末聚合写 PASS——不含业务玩法，换成你的判定即可）。两形态：

**异质具名**（各自角色，如管理 GUI 的 admin/target）：每个 `bot("角色")` 各有 `username`/`action`/`env`，**每个 action 在 bot 侧各写一个场景文件 + 各登记三处**。桩按 username 区分角色驱动。
```kotlin
scenario("gui-edit") {
    backend = "s1"
    bot("admin")  { username = "Admin";  action = "gui-admin" }
    bot("target") { username = "Target"; action = "gui-target" }
}
```

**同质批量**（N 个相同行为的 bot，如集群 N 个并发切服玩家）：一个 `bot{count=N}` 复制 N 份，**共用一个 action**，各 bot 经 `BOT_INDEX`(1..N) 与唯一 username 区分；桩按 index 聚合。
```kotlin
scenario("g16") {
    backends("s1", "s2"); via = "wf"
    bot { username = "P"; action = "cross-server"; count = 8 }   // P1..P8
}
```
bot 侧用 `config.botIndex`（`MC_TESTKIT_E2E_BOT_INDEX`）做每实例差异化（如各切不同目标服 / 各操作不同数据）。

> 多 bot 与压测划清边界：要「N 个 bot 钉服压」用 `stress{botsPerServer}`，不要用 `count`；`count`/多 bot 用于功能性多角色 / 多并发，压测场景里被禁用。

---

## 持久手测 serve（起服挂住给人玩）

serve 和上面四类**不一样**：它**不判定、不需要写场景驱动 / 判定逻辑**。`serve { }` 只是把声明的拓扑起起来挂住，桩在 serve 下**空闲**。所以「serve 怎么写」基本是 **声明 + 确认桩模板带 SERVE 空闲分支**，外加可选的自驱 bot——几乎是「零场景代码」。

**① DSL（消费方）**——单后端 / 集群 / 可选 bot：
```kotlin
serve("dev")     { backend = "s1"; via = "wf" }           // 单后端经代理挂住，真人连代理端口
serve("cluster") { backends("s1", "s2"); via = "wf" }     // 集群整套挂住，真人经代理 /server 切
serve("mixed")   { backend = "s1"; bot { username = "Filler"; action = "idle-walk" } } // 人机混场
```
跑 `./gradlew serveDev`（起服后打印连接信息并**挂住**；Ctrl+C 或另跑 `./gradlew stopDevServe` 停）。

**② 桩（harness）——只需「认得哨兵、进入空闲」，不写场景逻辑。**
v0.4.0+ 模板已带 `ScenarioName.SERVE("__mc_testkit_serve__")` + `bootstrapScenario` 的空闲分支（不驱动 / 不挂超时 / 不写结果 / 不关服）+ `onPlayerJoin` 对 SERVE 直接 `return`（不动真人玩家背包）。**你要做的就是确保桩 re-sync 到带这个分支的新模板。** 没有它：serve 下桩会把未知哨兵当默认 `smoke` 跑、写结果、几秒后 `Bukkit.shutdown()` 把服务端关掉（症状＝「serve 起来几秒就自己停了」）；或更老的桩抛「未知场景」被禁用、服务端仍挂着但少了「干净空闲」。serve **不需要**你在桩里加任何 `dispatchScenario` 分支或判定。

**③ bot（可选，人机混场）——必须「自驱」，别等桩 ready。**
serve 桩空闲、**不发 `E2E_READY`**，所以 serve 并起的 bot 不能复用「`await waitForMessage(E2E_READY…)` 再动」的场景 action（会干等到超时）。给它一个连上就自行动作的 action：
```js
// bot/src/scenarios/idleWalk.js —— serve 自驱 bot 示例（不等就绪信号）
'use strict'
module.exports = async function runIdleWalk(context) {
  const { bot, log } = context
  await new Promise((r) => bot.once('spawn', r))   // 等自己进世界，不等桩
  log('自驱 bot 已进服，开始随机走动陪真人')
  for (;;) {                                        // serve 挂着多久就陪多久；停 serve 时被按 pid 收尾
    bot.setControlState('forward', true)
    await new Promise((r) => setTimeout(r, 1500))
    bot.setControlState('forward', false)
    bot.look(Math.random() * Math.PI * 2, 0, true)
    await new Promise((r) => setTimeout(r, 800))
  }
}
```
和别的 action 一样在 `connectAndWait.js` 的 `scenarioRunner()` 登记 `case 'idle-walk'`。serve 的 bot **只陪真人把环境驱到某状态，不判定**——别在里面写 PASS/FAIL。

> 一句话：serve ≈ 「声明 `serve{}` + 桩模板带 SERVE 空闲分支」即可跑；要人机混场再加个自驱 bot。「插件功能对不对」由真人连进去手点验证（serve 不替你判）。

---

## 常驻批量车道

一组同后端场景逐一起停太贵时，用 `batch("组名") { scenarios(...) }` 让它们**共享一次服务端起停**：桩判定后不关服、复位幂等门待命；编排逐场景重起 bot、把桩经 console 命令通道 rearm 到下一幕，连续判定整组成员。批量成员必须声明 `bot`——如下例的 `bot { }`（省略 action 时内核按场景名分发，V9 要求显式 action 时须等于场景名）。

```kotlin
mcTestkit {
    backend("paper") { version = "1.20.1" }
    scenario("chest-open") { backend = "paper"; bot { } }
    scenario("chest-take") { backend = "paper"; bot { } }
    scenario("chest-put")  { backend = "paper"; bot { } }

    batch("chest-suite") {
        scenarios("chest-open", "chest-take", "chest-put")
        rearmSettleSeconds = 5                    // 默认 5，可配 0
        continueOnFail = true                     // 默认 true；结果文件超时缺席永远中止整批
        betweenScenarios(CleanupChestHook())      // 场间清场接缝，清什么由消费方决定
    }
}
```

跑 `./gradlew e2eBatchChestSuite`，停用 `stopBatchChestSuite`；成员原有 `e2e<Key>` 任务照常保留、两条车道并存。

**v1 边界**：成员只能**直连单后端 + 至少一个 bot**，且全部成员同一后端；经代理 / 集群 / 压测、无 bot、含 `driver` 或 `readyScenario`、场景名含空白、成员重复引用、bot 显式 `action` ≠ 场景名、后端 < 1.8 都在配置期中文拒绝。批量里成员 `beforeScenario`/`afterScenario` 是**批量级**一次配对（不是逐场景）；逐场景隔离清场用 `betweenScenarios`，钩子抛异常即中止整批。

**bot 驱动必须「先 rearm 再驱动」**，且要 await rearm 回执后再发业务动作：

```js
module.exports = async function runBatchScenario({ bot, log }) {
  if (process.env.MC_TESTKIT_E2E_BATCH_MODE === 'true') {
    const sc = process.env.MC_TESTKIT_E2E_BATCH_SCENARIO
    const rf = process.env.MC_TESTKIT_E2E_BATCH_RESULT_FILE
    const res = await execCommand(bot, `mc-testkit-rearm ${sc} ${rf}`)
    if (!res.ok) throw new Error(`rearm 失败：${res.output}`)
    log(`rearm 已确认：${sc}`)
  }
  // …等 E2E_READY / 驱动 / 触发断言（与原车道一致）
}
```

统一让首场景也走 rearm（重指相同值是幂等 no-op），消费方只写一个驱动函数，不必为首场景分叉。

**桩侧适配义务**（真实工作量，框架无法代办）：

1. 覆盖 `resetForNextScenario()`：基类只复位 `finished` + `assertionCaller`；消费方自有单次门（模板例：`started`、`readySignalSent`、per-scenario 时钟 / 集合）必须自行复位，漏一个就静默卡死到批量超时。
2. 覆盖 `onScenarioRearmed(requester, newScenarioId)` 做装备发放 / READY 重发 / 超时 arm 等 per-scenario 初始化。
3. 场景驱动挂在业务动作 / 断言触发路径上，不要挂在 join 时刻；join 即时型桩不适用批量后续场景。
4. 触发点动态读当前 `scenarioId`，不要把首场景缓存成唯一值驱动所有逻辑。

落地建议：先用 2 场景 pilot 验证桩改造模式，再铺开几十格；矩阵场景各自在不同后端，不满足「同一后端」，不能进批量。

> 模板快照**不含**现成的批量驱动样板（没有 `BATCH_*` 处理文件）；按本节片段在 bot 场景分发里自行接入 `execCommand` rearm。`MC_TESTKIT_E2E_BATCH_*` 由编排注入，不要写死。

---

## 受控重连（quit → 离场 → 同身份重进）

「玩家 quit → 离场 ≥N 秒 → 同身份重进」类会话状态机验收（租约 TTL、离场任务清场、重进恢复）用受控重连表达。两层配置：

- 进程级：契约 env `MC_TESTKIT_E2E_BOT_RECONNECT_DELAY_MS`（缺省 3000，合法整数毫秒 `[0, 2147483647]`；越界 / 非数值 / 非整串整数如 `30s` 回落缺省）。编排不下发缺省，消费方经 `bot { env(...) }` 或 shell env 覆盖。
- 场景级：`reconnectOnDisconnect({ delayMs })` 逐次覆盖、仅下一次重连生效；须在本次 quit/end **前**登记，重复登记不累加延迟。

```js
const reconnected = reconnectOnDisconnect({ delayMs: 30_000 })
bot.quit('离场验收')
const rejoinedBot = await reconnected          // 新 bot，同用户名 = 同身份（离线 UUID 由用户名派生）
await waitForMessage(rejoinedBot, (t) => t.includes(`E2E_READY:${config.action}`), config.readyTimeoutMs, '重进 ready')
rejoinedBot.chat('E2E_QUIT_RECONNECT_REJOINED')  // 模板约定标记，非冻结协议
```

**语义边界**：`delayMs` 只保证内核侧**客户端重连等待**（自客户端 `end` 起、到发起下次连接为止）；经代理时后端判该玩家离线可能晚于客户端 `end`，故「服务端实际离场时长」不由本值保证。判定真源在桩侧按 `PlayerQuitEvent` → 重进的精确计时（模板 `quit-reconnect` 即此口径）。

模板 `template/bot/src/scenarios/quitReconnect.js` + 桩 `ScenarioName.QUIT_RECONNECT` 分支给出完整三态观测范式：首进采样身份 → quit 瞬间记时并挂离场期中段采样（`runLater`）→ 重进终采比对 UUID 并断言实际离场窗口 ≥ 约定下界。改业务断言时注意：中段采样由服务端 tick 排程，低 TPS 下可能晚于重进（明细记 online 且不代表提前重连），必须把该退化纳入判定；bot 包须 ≥ `0.4.0`，旧内核不认识 `delayMs`，会按 3 秒缺省重连并以「离场窗口不足」判负。

> 模板 `bot/package.json` 在 v0.23.1 仍声明 `@wcpe/mc-testkit-bot: ^0.3.0`（lockfile 也锁 0.3.0）。跑本节样例前先把依赖改到 `^0.4.0` 并重新生成 lockfile，否则 `delayMs` 不会生效。

---

## 写完一个场景的自检

- [ ] id 三处一致（DSL `action`/场景名、桩 `ScenarioName.id` + dispatch 分支、bot 文件 + `scenarioRunner` case），全 kebab-case。
- [ ] 桩里那段示例「无条件 PASS」已删，判定来自真实事件 / 控制消息 / DB 查询。
- [ ] bot 只操作不判定；判定全在桩、结果只进 `<scenario>.properties`。
- [ ] 异步事件里的判定切回主线程再 `passScenario`。
- [ ] 集群场景写了 `via`（必经代理）；压测场景没用 `count`/多 bot。
- [ ] 批量成员全部直连同一后端、都有 bot；bot 先 rearm 再驱动；桩已复位自有单次门并动态读 `scenarioId`。
- [ ] 受控重连在 quit 前登记 `reconnectOnDisconnect`；离场时长判定在桩侧，不拿客户端 delay 当服务端离场证据。
- [ ] 跑对任务名（按 `<Key>` 折法）；透传业务参数走 `bot{ env() }` 而非改契约 env。


---

## 新版本能力速览（v0.7.0–v0.23.1）

- **场景生命周期钩子（FR-24，v0.14.0）**：`scenario("x") { hooks { before { ... }; ready { ... }; after { ... } } }` 三个时序点跑外部命令/脚本（如起依赖服务、收集取证）。钩子是后台进程、受输出预算监管；拿不到预算时拒绝执行外部命令。
- **bot OP 提权（FR-29，v0.17.0）**：`bot { op = true }` 以玩家身份获得 OP（合并 `ops.json`，权限是显式开关）。需要 **console 身份**或**结构化命令结果**时用 `E2E_CMD` 通道 + bot 侧 `execCommand`/`execCommands`（FR-30/31，同版本）——两者互补，不能互替。
- **断言登记表（v0.17.0）**：harness-core 提供服务端断言登记表，区分「取证」（采数据进结果文件）与「断言」（判 PASS/FAIL）；写业务判定时优先用登记表，别再手写散落的 if-throw。
- **多版本矩阵（v0.10.0）**：`versionMatrix("v") { version("1.8.8"); version("1.20.1") }` 自动展开 backend+scenario，跑 `e2eMatrixV` / `e2eMatrixVSmokeOnly` 串行聚合。
- **长场景等待上限（v0.18.0，FR-32）**：`resultTimeoutSeconds`（默认 600）按场景放宽等桩写结果的上限。
- **serve 控制台（v0.13.0/0.14.0）**：`serve<Key>` 挂住后可直接在当前终端敲服务端控制台命令（直连→后端、经代理/集群→代理）；Windows 另有 ConPTY 附加控制台（FR-25，`serve<Key>Attach`）。
- **残留进程收尾（v0.18.0，FR-34）**：`output-run.state` 记录输出所有权，构建被拒接手时按提示跑 `stopE2eProcesses`（核对进程台账后收掉旧构建的后端/代理/bot/钩子）。
- **常驻批量（v0.22.0）**：第 7 个顶层块 `batch`，同后端一组场景共享一次服务端起停；`rearmSettleSeconds` / `continueOnFail` / `betweenScenarios` 与批量三件套 env，详见上文「常驻批量车道」。
- **Maven classifier 四段式（v0.22.0）**：`mavenServer` / `mavenPlugin` 接受 `group:artifact:version:classifier`，同 artifact 不同 classifier 落不同镜像文件。
- **受控重连（v0.22.0，FR-36）**：`reconnectOnDisconnect({ delayMs })` + `MC_TESTKIT_E2E_BOT_RECONNECT_DELAY_MS`，仅保证客户端重连等待；模板带 `quit-reconnect` 三态观测样例。
- **快照坐标刷新（v0.23.1，FR-26）**：`-SNAPSHOT` 每次重新解析并关闭 changing-module 缓存，镜像只作最近一次落盘副本与诊断位置，不再遮挡新快照。
