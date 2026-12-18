# 判定模拟插件（JUDGE SIM）

给开发者自测判定用的悬浮插件：悬浮在游戏之上，自动读谱，在合适的时间向判定区派发**模拟触摸**
（点击 / 滑动 / 长按），让音符走**真实的输入判定链路**，而不是内置 AUTO LIVE 的假判定。

> 默认隐藏，不影响正常游玩与现有 UI；只在 QA 模式下出现。

## 怎么用

1. 安装本仓库构建的 APK / IPA，进入主界面。
2. 用鼠标/手指在**主界面左上角「等级 500」图标**上连续点击 **20 下**（相邻两次点击间隔 ≤ 1.2 秒）→ 出现 `SIM` 悬浮圆钮并展开面板。
   - 每次启动默认处于关闭且隐藏状态，不影响正常游玩。
3. 点开「自动输入」开关（打开时会自动关掉内置 `AUTO LIVE`，避免被它接管）。
4. 进入歌曲 → 正常选难度 → 开始演出。进入 LIVE 后插件会自动收起面板并开始自动输入，
   左下角 `SIM` 圆钮的亮点变绿闪烁表示正在跟随演奏。
5. 打完看结算 / 面板里的判定统计。面板会显示各判定数量、进度与**最近一次非 PERFECT 的判定**
   （哪一段、偏差多少 ms），方便定位是哪里出了问题。
6. 「输入偏差」滑块（−150 ~ +150 ms）可故意把输入提前/延后，用来探判定窗口边界；
   默认 `0` 是准点。面板可随时点 `SIM` 重新展开。

收起 / 隐藏：

- 点面板 `×` 收起面板；拖动 `SIM` 圆钮可移动位置（位置会被记住）。
- 面板底部「退出 QA」→ 关闭自动输入并隐藏整个悬浮窗。
- 主界面左上角「等级 500」图标再连点 20 下可重新唤出 / 隐藏。

> 注意：暂停（或切到后台）会中断当前正在按着的手指；恢复后会继续处理剩余音符，但从暂停点开始
> 已经断掉的 Long 会被引擎记为 MISS。这是游戏暂停会 `judgeSession.reset()` 的正常行为，AP 测试请一口气打完。
> 内置 `AUTO LIVE` 开着时模拟不会生效（状态栏会提示）。

## 面板功能

| 控件 | 说明 |
| --- | --- |
| 自动输入开关 | 是否让插件在 LIVE 中自动触摸判定区；状态写入 `localStorage` |
| 输入偏差 | 负数 = 提前，正数 = 延后（单位 ms）；默认 0，同样会持久化 |
| 状态条 | 待机 / 自动输入中（含时间进度）/ 已暂停 / AUTO LIVE 接管 / 上局结算 |
| 判定统计 | PERFECT / GREAT / GOOD / BAD / MISS 实时计数（直接读游戏真实 `judgeCounts`） |
| 进度条 | 已判定的判定项 / 该谱面的总判定项 |
| 最近异常 | 最近一次非 PERFECT 的 label、FAST/LATE、位置（点击/滑动/长按头/尾/中段）、偏差 ms |
| 退出 QA | 关闭开关并隐藏悬浮窗（重新连点版本号 ×7 可恢复） |

## 实现说明

### 文件

- `app/src/main/assets/judge_sim.js` —— 插件本体（悬浮 UI + 输入调度器，独立 defer 脚本）。
- `app/src/main/assets/app.js` —— 加了很小的 QA 宿主桥：
  - `window.FinaleJudgeSimHost`：只读暴露 `isLive / isPaused / isAutoLive / getRunId / getNotes / getElapsed /
    getReleaseTails / getTotalJudgements / getJudgements / getGeometry / getSongInfo` 以及 `disableAutoLive()`；
  - `drawRhythm()` 里在 `processOpenSekaiInputFrame(now, elapsed)` 之前调用 `FinaleJudgeSim.onHostFrame(now, elapsed)`；
  - `openPause / stopRhythm` 通知 `onHostLifecycle('pause' | 'stop')`；`beginRhythm` 递增 `liveRunSeq`；
  - `applyJudgement` 通知 `onHostJudgement(...)` 供面板显示最近非 PERFECT。
- `app/src/main/assets/index.html` —— 在 `app.js` 之后加载 `judge_sim.js?v=50`（其余资源版本一并升到 50）。

### 判定如何产生

插件**不调用** `judgeSession.auto()`，也不直接改 `judgeCounts` / 分数 / 解锁。
它只做两件事：

1. 在 `#rhythm-touch-surface` 上派发合成的 `PointerEvent`（`pointerdown / pointermove / pointerup`，
   `pointerType: 'touch'`，每个音符独立的 `pointerId`）。事件命中游戏原有的 pointer 处理器，
   照常进 `pendingTouchEvents` → `processOpenSekaiInputFrame` → `liveClock.resolveInputMusicMs` → `judgeSession.frame`。
2. 读取宿主状态（当前 LIVE 的时钟 `elapsed`、`notes`、`judgeCounts` 等）来安排这些事件的时间与坐标。

所以它验证的正是「真实触摸 → 命中/判定」这条链路（包括共享边界、滑动速度、长按覆盖、快慢判定等）。

### rAF + 4ms 定时器混合调度（抗渲染卡顿）

真机 / LDPlayer 上偶尔会出现 rAF 被绘制拖慢 100~200ms 而 `performance.now()` 定时器照常触发的帧卡顿。
如果只在 rAF 回调里派发输入，卡顿期间的输入时刻会被整体推后，把本来能 PERFECT 的音符拖成 GREAT/MISS。

因此插件有两套同源驱动：

- `onHostFrame(now, elapsed)`：`drawRhythm` 每帧回调，用该帧的 `elapsed` 处理到期的动作。
- `setInterval(…, 4ms)` 的 `driverTick()`：调用宿主的 `FinaleJudgeSimHost.syncClock(performance.now())`。
  `syncClock` 用与 `drawRhythm` 完全相同的 `heardContextTime(seCtx, perfNow)` / `liveClock.step(...)`
  把**同一只 `LiveClock`** 推进到当前真实时刻，返回此刻的 `elapsed`。这样 rAF 被绘制拖延 100~200ms 时，
  音乐时钟不会卡在上一帧（`LiveClock.step` 内部有 100ms 的 dt 上限 + 9 样本漂移窗口，靠 rAF 慢慢补会滞后几十 ms）。
  `drawRhythm` 里加了保护：模拟器的定时器在驱动同一只 `LiveClock` 时，rAF 回调传入的 `clockNow`
  不会小于 `liveClock.lastPerfMs`，避免 rAF 时间戳略早于刚触发的定时器而重复计时。

派发的 `PointerEvent` 自带精确 `timeStamp`，下一帧引擎用
`liveClock.resolveInputMusicMs(event.timeStamp, now)` 换回对应的音乐时间。即使 rAF 晚到、引擎晚一帧才处理，
判定时刻仍然正确（`resolveInputMusicMs` 允许回溯 250ms）。`driverTimer` 只在模拟启用且 LIVE 进行时运行；
暂停 / 停止 / 退出 QA 时都会 `clearInterval` 并释放所有仍按着的手指。

两个细节（都在真机/定时器测试里踩过）：

1. 同一帧里同一 `pointerId` 的多个 `pointermove` 会被引擎 `buildSamples` 合并成一个 `dx/dy` 累计样本。
   - 甩尾必须等引擎处理过「滑到尾部范围内的那个 follow move」后的下一帧才做：用 `laneProcessed`
     （`onHostFramePost` 在 `processOpenSekaiInputFrame` 之后同步）判断，避免把「滑入」和「甩尾」合并。
   - 横向甩尾后**不再回中**：0.78 轨宽的位移仍在 Long 的覆盖范围内（范围半宽 = w/2 + 1 轨），
     回中的反向 move 会被 `TailFlickJudge` 当成第二次反方向甩尾，把正确方向覆盖掉。
2. `app.js` 在 `processOpenSekaiInputFrame(now, elapsed)` 之后多调用一次 `FinaleJudgeSim.onHostFramePost()`，
   用于同步引擎已处理的触摸位置。
3. 宿主桥额外提供 `syncClock(perfNow)`（仅模拟器启用时由 4ms 定时器调用）；不开启插件时游戏时钟完全走原路径。

### 音符处理策略

- **tap / flick**：在 `at − 10ms` 的帧派发 `pointerdown`；flick 同帧再发一个 `pointermove`（位移 ≥ 判定要求）。
  普通点击 48ms 后 `pointerup`。
- **长按（Long）**：在头部 `pointerdown` 并持续按住；按谱面的 `points` 路径采样中心，
  偏离超过 0.3 轨就发 `pointermove` 跟随（含变宽/移动滑条）。长按中段的 combo tick 由引擎在按住时自动结算。
- **尾判**：普通 release 尾 / trace 尾 / hidden 尾分别对应引擎的接触与松手规则；
  flick 尾在尾部窗口内发一个方向匹配的 `pointermove`（在尾范围里才发）。
- **trace（摩擦条）**：如果当前已有别的手指在它的判定范围内（长按手指、待松开的点击手指等都算），
  就**不再按新手指**，靠现有手指的 stationary 样本完成接触判定；没有才新建手指。
- **traceFlick（摩擦滑动）**：优先**复用已按下的手指**，只发 `pointermove` 完成滑动
  （引擎允许仅由 move 样本触发 friction flick）；复用时延长该手指的存活时间，以便连成一串的滑动流。
  没有可复用的手指才新建 pointerdown。
  这点很关键：在密集的 friction-flick 之后很快会出现普通 tap/hold，如果每个 friction 都用新 pointerdown，
  它会出现在后面 note 的 125ms 提前按窗口里，被引擎的 press 分配当成那个 note 的提前 BAD 按键，
  反过来打乱后面的判定（原版引擎的正常行为）。复用 move 可避免这种副效应。
- 左右滑动位移按轨宽缩放（0.78 轨宽）；纵向 56px。仍按各 note 声明的方向发对应的横向/纵向位移，
  保证方向判定是真实经过 `FlickGesture` 验证的，而不是随便滑一下凑数。
- 时间：用宿主同一帧的 `elapsed`（已含玩家设置的演出延迟 offset）作为输入时刻。
  每帧 `pointer` 事件的 `timeStamp` 在构造时生成，`resolveInputMusicMs` 会把它夹到当帧 `elapsed`。
  选 `at − 10ms` 触发是为了吸收 60fps 的帧量化（实际输入误差约 −10 ~ +7ms，落在 PERFECT ±41.7ms 里）。

### 可调常量（judge_sim.js 顶部）

| 常量 | 默认 | 含义 |
| --- | --- | --- |
| `LEAD_MS` | 10 | 提前触发量（吸收帧量化） |
| `TAP_HOLD_MS` | 48 | 点按按住时长 |
| `HOLD_RELEASE_PAD_MS` | 60 | 长按尾部结束后多久抬手 |
| `REUSE_KEEP_MS` | 260 | 被复用的滑动手指延长存活 |
| `FOLLOW_EPS` | 0.3 | 跟随滑条的轨距阈值 |
| `H_MAG` | 0.78 | 左右滑动位移 = 轨宽 × 0.78 |
| `FLICK_MAG` | 56 | 上下滑动位移 px |

### 存储

- `localStorage['rank-finale:judge-sim:v1']` = `{ qa, enabled, bias, pos }`
  - `qa`：标题页隐藏手势 / URL 参数唤出过即 persist（普通玩家不会触发）
  - `enabled`：自动输入开关；`bias`：输入偏差 ms；`pos`：`SIM` 圆钮的归一化位置

## QA 验证

### 1) Node 纯逻辑仿真（毫秒级，全谱面）

`build/qa/sim/sim.cjs` 直接把同一套调度策略喂给真实的 `opensekai_engine.js` + `opensekai_judge.js`，
按 60fps 快进验证全谱：

| 谱面 | 结果 |
| --- | --- |
| You & 合図 WISH / HOPE / ADIEU | 1016 / 1373 / 1860 判定项全部 PERFECT |
| YOUNITHM AETHEREAL（4403+ 项，含 372 Long、239 friction flick、tail flick…） | 4494 / 4494 全部 PERFECT |

并验证了轨宽从 48 ~ 180px 下都保持 AP（不同宽高比/分辨率）。

运行：`node build/qa/sim/sim.cjs younithm` 等（这个目录在 build/ 下，属于本地 QA 脚手架）。

### 2) Headless Chrome 真实链路实测

`build/qa/judge_sim_qa.cjs`：用 Chrome 真实加载页面，真实 WebAudio 时钟按实时播放（不是 fast-forward），
通过 `Input.dispatchMouseEvent` 点版本号 ×7 唤出、点开关开启，然后走正常菜单进曲。
断言：内置 `judgeSession.auto` 调用次数为 0；`#rhythm-touch-surface` 收到大量 `isTrusted=false, pointerType=touch`
的合成 pointerdown；结算分数 1,000,000、全部 PERFECT。

```powershell
node build/qa/judge_sim_qa.cjs --mode=ui
node build/qa/judge_sim_qa.cjs --mode=live --song=you_and_aizu --diff=hard --max-ms=200000
node build/qa/judge_sim_qa.cjs --mode=live --song=younithm --diff=aethereal --max-ms=230000
```

截图输出在 `build/qa/sim/ui-*.png`。

实测结果（真实 60fps rAF + 真实 WebAudio 时钟，全程实时播放，不是 fast-forward）：

| 谱面 | 判定 | 分数 | 合成 pointerdown | `judgeSession.auto` 调用 |
| --- | --- | --- | --- | --- |
| You & 合図 WISH（hard） | PERFECT 1016 / GREAT 0 / GOOD 0 / BAD 0 / MISS 0（= 1016 项） | 1,000,000 | 782 | 0 |
| You & 合図 HOPE（expert） | PERFECT 1373 / GREAT 0 / GOOD 0 / BAD 0 / MISS 0（= 1373 项） | 1,000,000 | 1318 | 0 |
| You & 合図 ADIEU（master） | PERFECT 1860 / GREAT 0 / GOOD 0 / BAD 0 / MISS 0（= 1860 项） | 1,000,000 | 1751 | 0 |
| YOUNITHM AETHEREAL | PERFECT 4494 / GREAT 0 / GOOD 0 / BAD 0 / MISS 0（= 4494 项） | 1,000,000 | 1821 | 0 |

（`downs` 是 12K 谱里每一条需要新建手指的音符数；Flick/TraceFlick 等大量音符复用同一根手指的 move 样本，不产生新的 pointerdown。）

### 3) 设备（LDPlayer 14 · 1920×1080 / 280dpi → CSS 视口 1098×618）

APK 内 WebView 打开 devtools，`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` 后用
`build/qa/judge_sim_device.cjs` 通过 CDP 驱动同一套流程（真实鼠标事件连点版本号 ×7 唤出插件）。
设备上不需要改游戏代码，也不需要注入页面脚本。

构建：`python scripts/build_apk.py --sdk D:\android-sdk --jdk "C:\Program Files\Java\jdk-17"` →
`build/rank-finale-debug.apk`（本次构建包含 `judge_sim.js` 与 `?v=50`）。

实测（LDPlayer 14.0.36，实例 0：1920×1080 / 280dpi，Android 14 WebView 124，CSS 视口 1098×618）：

- 设备上真实鼠标事件在版本号连点 7 下 → 插件面板正常唤出；开关、偏差滑块、拖动、退出等 UI 正常；`FinaleJudgeSimHost` 桥接可用。
- 该实例的渲染 rAF 抖动非常严重：实测单局里出现 200+ 次 >26ms 的 rAF 间隔，其中大量 100~200ms；
  同一时间 4ms 定时器几乎不抖（单局仅少数 20~30ms 的定时器间隔）。
- 纯 rAF 版本在设备上会大量 MISS；加入「4ms 定时器 + `syncClock` 推进同一只 LiveClock」后，
  两局 186s 无干扰完整静默实测（不轮询、不截图，只让页面自己跑）：
  - 第一局：PERFECT 4492 / GREAT 0 / GOOD 1 / BAD 1 / MISS 0，分数 999,666；
  - 第二局：PERFECT 4493 / GREAT 1 / GOOD 0 / BAD 0 / MISS 0，分数 999,955。
- 仍剩 1~2 个非 PERFECT 出现在约 69.8s / 58.7s 的高速或相邻多 Long 的 tail-flick 上（不是 MISS；主要是引擎
  `TailFlickJudge` 的“任意手指在尾范围内滑动都可触发”导致相邻手指的尾甩互相提前 arm，随后手指离开范围按
  `leftAt + GRACE(50ms)` 判成 GREAT LATE）。这是引擎尾部 flick 判定本身的边角行为 + 设备时钟微扰的组合；
  桌面 Chrome 真实时钟零抖动时是全部 PERFECT。设备上若想拿到干净 AP，建议先降低模拟器负载 / 关闭其他实例后重试，
  面板的「最近异常」会显示这一条的位置和偏差。
