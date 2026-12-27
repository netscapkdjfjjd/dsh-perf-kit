# 性能工具箱 / Performance kit · 设计与实测

版本 `0.5.1`。0.5.1 与下文的实测版本 0.5.0 功能相同，仅更新公开发布的元数据、版本文本与限制说明。本文件说明为什么长会话在桌面端会掉到个位数帧率、各层改了什么、哪些副作用可以精确撤回，以及本机实测的收益与边界。源码以 `client.js` 为准。

## 1. 两类开销，四层处理

- **排版开销**：已加载的会话行即使滚出视口，仍可能参与样式、布局工作；流式输出每插入一块都可能让单条超长 Markdown 子树重排。
- **合成 / GPU 开销**：全屏 4K 动态壁纸、皮肤挂件的流光与呼吸、季节 Canvas 粒子，会在正文已经延后排版后继续占用 GPU 与主线程。

0.5.0 保留 0.3 的屏幕外行延后排版、长消息块延后排版、可选省性能 containment，以及 0.4 的帧率驱动分级照顾；重点修正 0.4 中「壁纸只是没画出来、但没有停止播放」和其他残余动效。

## 2. 屏幕外排版与省性能模式

**行**：`ROW_SELECTOR` 匹配当前 DSH 会话行，除最后三行外使用 `content-visibility:auto` 与 `contain-intrinsic-size:auto var(--dsh-perf-row-size)`。最后三行保持真实排版，保证流式区域不被占位吞掉。未渲染行按估算高度占位，渲染后浏览器记住实际尺寸。启动约 4 秒后，只从视口内真实行取中位高度（至少 4 行、最多 60 行），偏差达 35% 才校准；手动改过的估算值不覆盖。开关切换数帧内在滚动锚点处补偿。

**块**：`[data-chat-flow-key] [class*="markdown"]` 下直接子块（`p pre table blockquote ul ol h1–h6 figure dl details`）和列表项可分别延后屏幕外排版，占位 40px / 28px；不碰侧栏 Markdown，不删除、不重组消息 DOM。

**省性能（默认关）**：对每行包括流式行加 `contain:layout style`，限制重排传播；不加 `paint`，避免裁掉 fixed 后代；不碰焦点环的阴影或 backdrop-filter。

## 3. 自动救帧：为什么仅隐藏不够

### 3.1 诊断证据

现场为 Windows / Electron 44.11.5 / Chromium 152 / 1280×820 / GTX 1060。会话在增长并流式生成；负载随时变化，以下不是恒定实验室基准。CPU 单位为核心，取 Get-Process 总处理器时间差；GPU 百分比为 Get-Counter `\GPU Engine(*)\Utilization Percentage` 的引擎均值，只归因到 DSH 的 renderer / GPU 进程，不把其他应用算入。

| 可逆现场实验 | rAF 帧率 | renderer CPU | GPU 进程 CPU | GPU 进程 3D 均值 | VideoDecode |
| --- | --- | --- | --- | --- | --- |
| 正常：壁纸 3840×2160 可见播放 | 平均 58.9，最低 55.1，最大帧间隔 50ms；3 次长任务共 224ms | 0.392 核 | 0.528 核 | 5.81% | 平均 **38.15%**，最大 39.59% |
| 暂停并隐藏壁纸，其他装饰保持 | 平均 60，最低 59.06，最大间隔 36.5ms，无长任务 | 0.238 核（续采 0.275） | 0.307 核（续采 0.353） | 约 4.95%（续采 4.61） | **无活动实例** |
| 再启用 PMX 低功耗 | 平均 59.8，最低约 59，无长任务 | 约 0.23 核 | 约 0.305 核 | 4.61% | 无活动实例 |
| 再暂停鲸鱼流光 | 平均 60，无长任务 | **0.139 核** | 0.272 核 | 4.71% | 无活动实例 |
| 再把页面 CSS 动效全停（当轮上限实验） | 平均 59.7，仅 1 次 70ms 长任务 | **0.091 核** | **0.038 核** | **约 0.5%** | 无活动实例 |

只给父层 `visibility:hidden` 或只隐藏 video 的父层，仍出现 23–45 fps：video 自身还在参与，计时继续走。`pause()` 本身很好，但壁纸插件会尝试自动续播；只调用一次 pause 很快被恢复。因此必须同时给当前播放实例装上可撤回的续播拦截。

PMX：`data-pmx-reduced-motion="1"` 是该挂件提供的低功耗入口。启用后环境 Canvas 从 DOM 移除，屋顶/吉祥物循环停画；CPU 变化不大，但减少了一部分 GPU 工作。鲸鱼：只暂停它的 CSS 流光即让 renderer 明显下降，隐藏整个挂件没有额外稳定收益，所以保留可见的冻结画面。

残余 GPU：在壁纸已暂停、PMX 与鲸鱼已经降载时，另一组同现场 A/B 仍有 17 条运行中 CSS 动画（DSH 的旋转状态点、流式行 shimmer、停靠淡入等）与 5 条 WAAPI 光珠。正式极简档基线：renderer 约 0.572 核、GPU 进程 0.467 核、3D 5.29%、copy 2.37%；对同状态临时冻结残余 CSS 后：renderer 0.514 核、GPU 进程 0.161 核、3D 2.28%、copy 1.25%。即冻结残余动效主要节省了 GPU 进程 CPU 与 GPU 引擎开销，不能保证活跃输出期间每帧都 60。

WAAPI 光珠来自当前会话面板装饰（`_beadTail` / `_beadHead`）。它们在 GPU 对照中是成本的一部分；0.5.0 只冻结这类明确装饰，不强行暂停其他脚本创建的 Web Animations。CSS 的全页冻结规则仅指 CSS 动画、伪元素和过渡，不等于全页面所有 JS/Canvas/WebGL 都停下。

### 3.2 状态机与阈值

常量在 `client.js` 的 Automatic relief 段：`GUARD_LOW_FPS=48`、`GUARD_SEVERE_FPS=24`、`GUARD_RECOVER_FPS=50`、`GUARD_FOCUS_RECOVER_FPS=52`、`GUARD_LOW_WINDOWS=2`、`GUARD_SEVERE_WINDOWS=2`、`GUARD_CALM_LOW_WINDOWS=3`、`GUARD_WARMUP_MS=1500`、`GUARD_FOCUS_DWELL_MS=3000`、`GUARD_FOCUS_HEALTHY_MS=2000`、`GUARD_CALM_HEALTHY_MS=4000`、`GUARD_RELAPSE_MS=20000`。

预热后每约 0.5 秒一个可测窗口，`fps = frames / elapsed`，时间取 `performance.now()`。无帧、非有限、非正或不可见窗口不算健康，只清连续计数与恢复计时，不改变档位。

| 当前档 | 进入下一档的条件 | 去向 |
| --- | --- | --- |
| normal | 连续 2 窗 <48；严重判断优先 | calm；若连续 2 窗 <24 则直接 focus |
| calm | 本档累计 3 个 <48 窗，或连续 2 窗 <24 | focus |
| focus | 停留 ≥3000×factor 且 ≥52 fps 的连续健康段 ≥2000×factor | 进入恢复试验：装饰先恢复，壁纸仍降载 |
| 恢复试验（raw calm + videoHold） | 连续 ≥50 fps ≥4000×factor | normal，恢复壁纸，记 restoredAt |

`factor = 2^min(2, backoff)`，1 / 2 / 4。恢复后 20 秒内再次进入 focus 才视为复发、backoff 加一；稳定 normal 20 秒清退避。切换清空当前档的 streak 与健康计时；calm 的累计低帧窗跨健康但未达恢复线的窗口保留。正常档恢复壁纸是先撤装饰、留壁纸，避免同时恢复全部负载造成反复开关。

### 3.3 可逆副作用控制器（`createReliefController`）

输入是 raw mode 与 `videoHold`。UI 阶段 `restoring` 不是一个额外的 raw mode：此时 raw=calm 且 videoHold=true。控制器只管实际可见副作用，`apply` 幂等，每 500ms 协调 DOM；立即切换也直接协调。

**装饰 `.dshwv-root` 与 `.we-pmx-sprop-inner`**：首次写 PMX 低功耗前保存根属性原值（含原本不存在），写入 `1`；同时在根设 `data-dsh-perf-relief="decor"`。CSS 仅在插件启用且该 relief 属性为 decor 时暂停鲸鱼子树的动画/过渡及季节按钮呼吸。退出时只有根属性仍等于自己写下的 `1` 才还原原值/移除，再撤 relief 标记；其他程序在期间写的值不覆盖。

**壁纸 video**：`VIDEO_SELECTOR = "#dsh-wallpaper-engine-layer video"`。`hold(video)` 仅处理 `!paused && !ended` 的元素：

1. 保存内联 `display` 的值与优先级、元素自有 `play` 属性描述符（若有）、原型原生 `play` / `pause` 引用。
2. 在实例本身装返回已兑现 Promise 的 `play` 拦截器；不改 `HTMLMediaElement.prototype`，也不改其他 video。先拦截再暂停，避免第三方 effect 在中间窗口把视频拉起。
3. 调用原生 `pause()`，再设内联 `display:none!important`。

`release(video, record)`：仅当当前自有 `play` 仍等于本插件拦截器时还原原自有描述符或删除；恢复内联 display 原值/优先级或移除；仅在原先在播放、节点仍连接且未结束时调用保存的原生 `play()` 续播。原本 paused / ended 的视频不进 held，不会被误播。节点已经脱离 DOM 则只清理，不重启已丢弃的媒体。挂件换了实例，旧节点释放、新播放节点在协调时接管。

极简档在捕获阶段监听 document 的 `play` 事件并即时协调，另每 500ms 检查：若插件直调原型 `play` 绕过实例拦截器，视频会非 paused，立即原生 pause 并再次隐藏；若某次原生 `pause()` 被拒绝或元素被重建，下一轮继续纠正。持有记录本身不做永久全局补丁。

根标记：focus 同时需要装饰和视频时 `data-dsh-perf-relief="decor"` 保留给 CSS 装饰作用域，壁纸由 JS 管理；恢复试验已经释放装饰，只保留 video 的 raw 状态写 `"video"`。normal 解除。

**页面动效**：`MOTION_ATTR = "data-dsh-perf-motion"`，仅 focus 写入 `paused`，保存/还原根属性原值，不覆盖第三方改写。CSS 规则在 `:root[data-dsh-perf="1"][data-dsh-perf-motion="paused"]` 下对子树及伪元素设 `animation-play-state:paused!important;transition:none!important`。

WAAPI 需要逐个处理：首次进入扫描 `document.getAnimations()`，只对 `playState==="running"` 且 target 匹配 `WAAPI_DECOR_SELECTOR = "[class*=\"_beadTail\"],[class*=\"_beadHead\"]"` 的动画调 `pause()` 并加入 `heldBeads`。在 focus 期间协调时，已持有但被 owner 拉回 running 的再次暂停；idle / finished / 抛错的移出记录。新动画全量扫描节流至每 250ms；普通协调只遍历已持有的珠子。退出时只对自己曾暂停、此刻仍 paused 的珠子调 `play()` 并清空记录；owner 自己恢复或取消的不干涉。`restoring` 的 motion 已撤，页面动效与装饰先恢复；此时壁纸仍真正暂停、隐藏，raw 仍为 calm 且 `videoHold=true`。

关闭自动救帧、停用插件或卸载：释放全部视频持有、解除 play 监听、仅恢复自己暂停的 WAAPI、还原本插件写的根属性；不留下强制 rAF。重新开启重建状态并预热。

### 3.4 UI 与实际读数的区别

根 `data-dsh-perf-guard` 写 raw calm / focus，正常无该属性；UI 的 `guardStage` 在 raw calm 且 videoHold 时显示「恢复中 / restoring」，文案明确壁纸仍暂停。Pill 状态、面板说明与无障碍名称按阶段变化：focus 显示极简，restoring 显示恢复中，calm 显示轻量。文案不宣称所有动画都在跑：极简明确提示进度旋转与流光可能静止，文字输出和输入继续。

### 3.5 正式 0.5.0 的真机确认

- 首次 clean 重载后在真实 Electron 页面读到极简说明「已真正暂停并隐藏动态壁纸…」，并记录 GPU VideoDecode 消失、GPU 3D 明显低于可见视频时。之后加入残余动效冻结；交付版本的 SHA-256 与正式无探针文件一致，页面没有诊断服务器/测试评估入口或采样探针。
- 最终正式无探针构建热加载后，从真实 UIA 读到更新后的极简文案：「已真正暂停并隐藏动态壁纸，并冻结页面动效给 GPU 让路；进度提示可能静止，文字输出仍继续，流畅后自动还原。」设置说明也解释先停挂件与粒子，再暂停壁纸并冻结剩余页面动画。
- 同一正式新版现场读数：HUD 约 33 fps、最近 10 秒最差帧 133ms、1 次长任务最长 167ms，徽标仍示「有卡顿」；OS 采样 GPU 进程 CPU 0.342 核、3D 均值 2.12%、copy 1.20%，renderer CPU 1.281 核。此窗口会话极大且正大量生成，数值仅说明降载在真实重负载下仍生效且不是满帧保证，不与上表受控 A/B 混比。
- 早期 0.4 在较静态重压窗口的读数：第一次 6 fps、最差帧 250ms；自动降载后多次到 58–60 fps，仍偶发 14 / 19 / 24 / 40 fps，一次从 19 回到 60 约 5 秒。新版补齐的是已定位的壁纸、季节粒子与残余动效成本；无法消除流式生成自身的业务开销。

## 4. 采样、面板与设置

输入框 dock 的 perf-kit pill 平时仅图标/状态点，低于 45 fps 或有卡顿时显示数字与警示，降载显示文字徽标；点击打开 portal 到 body 的面板，`Esc`/关闭/再点收起。指标包括实时 fps、最近 30 个半秒窗、最近 10 秒最差帧、longtask 次数与最大值（>50ms）、最近 10 秒最慢交互事件 INP（durationThreshold 40、带 interactionId）、排除 recent input 的 CLS、滚动后 250ms 内最差帧、会话行数、document 节点数、可用时的 JS 堆。

面板打开时 high-frequency UI 更新；面板关闭但自动救帧开启时仍保留轻量逐帧测量，通知 UI 降为约每 2 秒一次，档位变化立即通知。关闭自动救帧且无面板时停止逐帧强制循环，空档按低频 burst 采样。插件卸载清样式、定时器、rAF、监听器及自有 data-dsh-perf* 属性。

`OPTIONS_KEY = "dsh-perf-kit.options.v1"` 默认 `{rows:true, strict:false, blocks:true, estimate:480, autoEstimate:true, autoGuard:true}`；缺 autoGuard 的旧保存自动补 true。面板有四个开关、占位高度、恢复推荐与复制诊断。界面语言 zh / en，其他回落英文。

## 5. 验证与已知边界

- `node --check client.js`：语法通过；`node dev/smoke.mjs`：**208 项断言全部通过**。烟测用可控假 DOM / React / media / Animation 桩验证真实控制器与监视器：CSS 作用域、时序状态机、视频 pause/拦截/resume 与描述符精确还原、忽略 paused/ended、动态节点替换、原型直调后的纠正、PMX 属性与第三方改写冲突、WAAPI 只拥有自己的暂停且节流捕迟到珠子、restoring 全程壁纸 paused/hidden 但 motion 已释放、正常后完整恢复、关开关即时解除、i18n 双向与卸载。测试接缝仅 `window.__DSH_PERF_TESTING__===true` 时启用；正式包没有遥测服务器、eval 命令通道或自动测试钩子启用代码。
- 依赖当前第三方选择器、属性约定与类名。DSH 或挂件大版本更新可能改名；失配只让对应项无效，不应破坏正文或输入。自动救帧默认只针对当前已实测的壁纸与挂件，不是对所有网站的通用显卡优化器。
- 业务主线程长任务、超长会话 JS / DOM、输出生成自身、其他进程抢 GPU 仍可能造成个别长帧。默认关闭的 strict containment 可另行按主题兼容性尝试；插件不把每一帧锁在 60。
- 极简档停止的是视觉动效，不是后台任务。WAAPI 中不属于装饰光珠的业务动画不会被逐个暂停；若未来 UI 动画改用其他类名，相关省电收益可能下降。进度提示冻结是极端档的显式取舍，可关闭自动救帧保留原生进度。
- 恢复壁纸时调用原生 `play()` 并捕获 Promise 拒绝，不无限重试；若浏览器策略使续播失败，元素已恢复可见与原有状态，但可能停在暂停画面，等待下一次用户交互或挂件自行重播。

---

## English

**Performance kit 0.5.0** keeps deferred paint/layout for off-screen conversation rows and Markdown blocks, optional CSS containment, live readouts, and adaptive frame-paced relief. Diagnostics showed that 0.4 only stopped *painting* the animated wallpaper: the video clock and VideoDecode kept running. The new reversible controller truly pauses the currently playing wallpaper video via its native pause, installs an own-property play blocker on that instance (never the prototype), hides it with inline CSS, and reconciles every 500 ms and on captured play events. Videos that were already paused are never held or restarted; original inline display, descriptors and connection state are respected on release. Replaced nodes are released without replaying detached media.

Calm (two windows below 48 fps) freezes only widget decoration: whale/PMX CSS shimmer and breathing plus the third-party `data-pmx-reduced-motion` low-power attribute, saving and restoring its original value without clobbering later writers. Focus (three accumulated low windows in calm or two below 24) additionally holds the wallpaper and sets `data-dsh-perf-motion="paused"`, which freezes page CSS animations/transitions. Web Animations cannot be frozen by CSS, so only running decorative bead animations whose target matches `_beadTail`/`_beadHead` are paused; late beads are discovered by a throttled 250 ms scan, and only animations this controller actually paused are resumed. Chat output, typing and buttons stay live; progress spinners and row shimmer may visually pause in extreme mode.

Recovery is staged: after sufficient dwell at >=52 fps and a healthy segment, relief releases page motion and decorations but keeps the wallpaper paused and hidden while tracking >=50 fps; backoff doubles observation durations up to 4x after a relapse within 20 s. Only normal releases and resumes wallpaper held from playback. Disabling automatic relief immediately reverses every owned effect; hidden/unmeasurable windows are never counted as healthy.

**Measured on the same Windows Electron 44 / Chromium 152 / GTX 1060 session** (CPU cores, GPU engine utilization; switching workload, not a fixed benchmark): visible 4K playback used renderer 0.392 cores, GPU process 0.528 cores, 3D 5.81%, VideoDecode 38.15%; true pause/hide removed active VideoDecode and reduced usage to roughly 0.24–0.28 / 0.31–0.35 cores. Adding PMX low power and freezing whale decoration reached 0.139 / 0.272 cores; additionally freezing remaining page CSS motion (an experimental upper bound that stops progress visuals) reached 0.091 / 0.038 cores and 3D about 0.5%. In the separate focus-state comparison, freezing remaining motion cut GPU-process CPU from 0.467 to 0.161 cores and 3D from 5.29% to 2.28%. These are resource reductions, not a promise of locked 60 fps. The final clean production build was confirmed live by its updated minimal-mode UI copy; its HUD still reported 33 fps and transient long tasks under the very large, actively generating session. No diagnostic endpoint or probe is included in the release.

`node --check client.js` and `node dev/smoke.mjs`: **208 assertions pass**. The suite covers selector-scoped CSS, pure transition/recovery/backoff logic, real monitor integration, exact pause/block/resume and own-descriptor restoration, untouched already-paused/ended media, dynamic replacement, prototype-play re-pause, PMX attribute ownership, owned-only WAAPI pause/resume with late-bead scanning, staged restoring state, immediate opt-out cleanup and bilingual copy. Limits: relies on current wallpaper/widget selectors and conventions; browser work from extremely large chats or active generation can still drop frames; extreme mode intentionally trades progress visuals for GPU headroom.
