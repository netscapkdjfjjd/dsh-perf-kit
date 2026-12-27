# dsh-perf-kit · 性能工具箱

给 DeepSeek Harness 用的本地前端减负插件。它通过延后屏幕外内容的布局/绘制、降低装饰动效与壁纸负载来减少界面卡顿；**不是模型加速器，也不会卸载内置聊天的 React 节点**。

> [!IMPORTANT]
> **先看限制：** 本插件不能阻止内置聊天区创建 React 元素、fiber 或持有历史消息内存，也不能保证 60 fps。超大且正在流式增长的会话仍可能卡顿。真正的行级虚拟化与可卸载渲染需要 DSH 官方在渲染层提供能力；相关请求与证据见 [docs/OFFICIAL_REQUEST.md](docs/OFFICIAL_REQUEST.md)。

## 它做什么、不做什么

**能做：**

1. **屏幕外延后排版/绘制**：视口外的会话行和长 Markdown 块使用 `content-visibility:auto` 延后布局与绘制，滚回来即显示；消息不删除。
2. **按帧率自动减负（默认开启）**：先暂停挂件装饰与粒子动效；仍卡顿就真正暂停并隐藏动态壁纸；极简档再冻结页面动效给 GPU 让路。所有改动可逆。
3. **实时读数**：输入框下方徽标与面板显示 fps、最差帧、长任务、INP、CLS、滚动最差帧、会话行数、DOM 节点、JS 堆等。

**不能做：**

- 不能阻止内置聊天 React 创建或更新节点、维护 fiber 树、保留旧消息状态或占用 JS 堆。`content-visibility` 只跳过屏幕外的布局和绘制；React 仍拥有并维护那些组件。
- 不能阻止 DSH 自身的流式文本解析、工具调用渲染或主线程业务脚本；在 0.5.0 的实测里，插件把可归因的壁纸/装饰开销压低后，一个持续增长的会话仍读到 33 fps、最差帧 133 ms。
- 不删除、不替换内置聊天组件，不修改 DSH 本体、消息存储或用户壁纸文件。

当前开发版 `0.5.2`（基于公开 `0.5.1`），纯前端、无第三方运行时依赖、无构建步骤。相对 0.5.1：自动救帧在空闲时改为每 2 秒一次 300ms 短探测，不再常驻 rAF；极简档冻结动画时豁免进度/加载/流式提示；占位高度校准不足 4 行会重试并随视口宽度变化重校；INP/CLS 改为近似 p98 交互与 5 秒会话窗口；徽标读数固定占位，减少数字显隐造成的下方重排。

---

## 安装

**当前分发方式：GitHub 源码与 Release 预构建包。尚未发布到 npm。**

- 普通 `dsh web` / CLI，使用 Release 的预构建 tgz：

  ```sh
  dsh plugin --profile web add https://github.com/netscapkdjfjjd/dsh-perf-kit/releases/download/v0.5.1/dsh-perf-kit-0.5.1.tgz
  ```

  把 `web` 换成实际使用的 profile；按宿主提示启用/重启。
- 从 GitHub 源码安装（免构建）：

  ```sh
  dsh plugin --profile web add github:netscapkdjfjjd/dsh-perf-kit
  ```

- **DSH 桌面端用户请注意：** 桌面插件管理器的内置市场安装边界只接受已发布到 npm 的 `name@exact.version`；本包的 GitHub-only 版本目前不能通过桌面端「添加插件」直接安装。开发作者可将本地目录链接到自己的 profile；普通用户需使用支持上述安装方式的 `dsh web` profile，或等待 npm 发布。
- 发布者/贡献者本地验证：在本目录运行 `node --check client.js` 与 `node dev/smoke.mjs`，不需要 `npm install`。
- npm 发布后计划支持的安装名为 `dsh-perf-kit`；在 registry 实际可查询到之前，请不要把该简称当作已可用。

输入框下方出现性能徽标即已加载。手动维护 profile 清单时必须同时登记依赖与 `dsh.profile.bundles`；不要用复制整份 `package.json` 覆盖已有 profile。

---

## 目录

```text
dsh-perf-kit/
├── package.json        # 插件清单（dsh.bundle / dsh.client）
├── index.js            # 宿主端空入口；优化全部在页面客户端
├── client.js           # 可读源码：CSS、采样、自动救帧、面板、设置、i18n
├── cordis.patch.yml    # 挂载清单
├── icon.svg
├── LICENSE             # MIT
├── locale/             # zh.json / en.json，插件市场标题与说明
├── docs/DETAIL.md      # 状态机、可逆边界、真机证据与限制
├── docs/OFFICIAL_REQUEST.md # 向 DSH 官方请求的渲染层能力
├── dev/smoke.mjs       # 208 项烟测
└── README.md
```

---

## 自动救帧：0.5.0 改了什么

0.4.0 只把壁纸的 CSS 改为不绘制。真机上仍观察到：壁纸视频计时继续走，GPU 的 VideoDecode 仍活跃，极简档偶尔继续掉帧。0.5.0 针对测得的三个残余来源补齐：

- **壁纸从「看不见」改为「真暂停」**：极简档对当前正在播放的 `<video>` 调用原生 `pause()`，用实例级 `play` 拦截阻止挂件自动续播，并隐藏元素。未暂停的视频不会被误操作。
- **季节粒子独立降功耗**：通过挂件已有、可移除的根属性 `data-pmx-reduced-motion="1"` 进入低功耗，环境粒子停止挂载，屋顶与吉祥物不再持续重绘。
- **残余页面动效按最重档释放 GPU**：极简档暂停页面其余 CSS 动画与过渡，并只暂停装饰性 WAAPI 光珠；进度旋转、加载与流式提示（progress、aria-busy、spinner/loading/running/shimmer 等）被豁免，正文输出、输入和按钮不受影响。

### 档位与恢复

启动先预热 1.5 秒；每个可测窗口约 0.5 秒，用真实 rAF 回调间隔计帧。

| 档位 | 进入条件（相对上一档） | 实际动作 |
| --- | --- | --- |
| **正常 normal** | 启动 / 恢复健康 | 原有屏幕外排版；不改动效、壁纸、挂件属性。 |
| **轻量 calm** | 连续 2 窗 <48 fps | 暂停鲸鱼挂件的流光渐变等装饰与过渡，暂停季节按钮呼吸；设置 PMX 低功耗属性停掉季节粒子/重绘。壁纸保持可见播放，DSH 进度和正文照常。 |
| **极简 focus** | 轻量档再累计 3 个 <48 窗，或连续 2 窗 <24 fps | 在轻量基础上真正暂停并隐藏动态壁纸；冻结页面其余 CSS 动画/过渡，并暂停装饰性 WAAPI 光珠；进度/加载/流式提示豁免，对话内容仍可读、可输出，输入与按钮可用。 |
| **恢复过渡 restoring** | 极简停留够久且帧率回到 ≥52 fps 足够长 | 先把页面动效、鲸鱼与季节装饰还回来；**壁纸仍暂停并隐藏**，观察是否稳定，避免立刻重启 4K 解码又掉帧。 |
| **回到正常** | 恢复过渡中连续 ≥50 fps 达到所需时长 | 恢复壁纸原本可见状态；只有降载前在播放才恢复播放，还原所有属性与动画。 |

- 极简至少停留 `3000ms × factor`，且连续健康段至少 `2000ms × factor`、fps ≥52；恢复过渡需连续 ≥50 fps 至少 `4000ms × factor`。
- `factor = 2^min(2, backoff)`，即 1 / 2 / 4。恢复后 20 秒内再次掉档视为复发，增加退避；稳定正常 20 秒清退避。
- 未知、隐藏、后台无帧窗口不会算健康，也不会触发降档；它们清空连续计时。瞬时单个尖峰不足以降档。
- 关闭「自动救帧」立即解除拦截并恢复视频、内联样式、动画与挂件属性；重新打开从正常档预热。

### 可逆边界

插件的每个副作用都有所属记录，退出只还原本插件改过的部分：

- **视频**：只持有当前在播放的壁纸视频，保存原本的内联 `display` 值与优先级、实例上是否已有自有 `play` 描述符；退出时只移除自己装的拦截器并恢复原值。原本已经暂停或结束的视频完全不碰。挂件中途替换视频节点时，旧节点释放，新播放节点在协调周期内接管；脱离 DOM 的旧节点不自动续播。极简档协调周期 500ms，进入与退出由状态切换立即触发。
- **挂件属性**：首次写入前保存 `data-pmx-reduced-motion` 的原值；退出时若当前仍是自己写下的值才还原/移除，不覆盖期间其他程序的修改。
- **动画**：CSS 通过本插件作用域属性启停，不逐个修改第三方 keyframes；WAAPI 只记录自己暂停过、且仍处于 paused 的装饰光珠，逐个 `play()` 归还，不碰业务动画。极简档每 250ms 扫描新出现的装饰光珠，避免漏掉动画注入时的空窗。
- **不改**：对话生成与流式输出、输入、按钮、消息 DOM、挂件文件或设置文件；不卸载挂件；不改 `HTMLMediaElement.prototype`。没有永久补丁。

> 所有节能行为仅在插件启用状态与对应降载属性下生效。它依赖当前版本的挂件接口与类名；第三方改名时只会失配对应目标，不会停掉正文或破坏对话。

---

## 原有用行 / 块排版与设置

**屏幕外内容延后排版（默认开）**：视口外会话行使用 `content-visibility:auto`、`contain-intrinsic-size:auto var(--dsh-perf-row-size)`；最后三行始终真实排版，流式输出不被占位吞掉。没渲染过的行先按估算占位，之后记住真实高度。启用约 4 秒后尝试校准占位值；可见真实行不足 4 行或尚未挂载时会保留机会并稍后重试，视口宽度显著变化时重新校准（防转屏/分屏后高度失准）；手动设置不覆盖，切换开关会补偿滚动位置。

**长消息内部延后排版（默认开）**：只针对会话行内 Markdown 的直接子块和列表项延迟屏幕外排版，不动侧栏或设置页。

**省性能模式（默认关）**：每行加 `contain:layout style`，含流式输出行；不加 `paint`，不碰阴影或滤镜。若主题在行内出现错位可关闭。

**打开面板**：点输入框下方的性能徽标。`Esc`、关闭按钮或再点徽标收起。面板内可开关自动救帧、行延后排版、长消息块延后排版、省性能模式；有占位高度数值框、「恢复推荐设置」和「复制诊断」。旧配置缺 `autoGuard` 自动补 `true`；设置存 `localStorage` 的 `dsh-perf-kit.options.v1`。

**读数**：徽标平时只显示图标和状态点，低于 45 fps 或卡顿时才露数字；降载时加「降载 / 极简」等文字。最近 30 个半秒窗走势、10 秒最差帧、长任务次数/最大值、INP、CLS、滚动最差帧、行数、DOM 节点与 JS 堆都在面板里。面板关闭但自动救帧开启时，空闲每 2 秒做一次 300ms 的短 rAF 探测（探测之间完全停掉 rAF），UI 通知约 2 秒一次；页面隐藏时暂停探测。关掉自动救帧后空闲恢复低频采样并停逐帧循环。

---

## 真机实测（同一会话现场，非恒定基准）

Windows，Electron 44.11.5 / Chromium 152，视口约 1280×820，GTX 1060。会话在持续生成与滚动，测量期间该机很慢、负载在变化；CPU 单位为核心，GPU 百分比是 GPU 引擎利用率均值，不是帧率。

### 资源对照：真正暂停解码比只隐藏更省资源

以下为临时诊断只读采样与可逆现场实验；实验措施已清除，正式包没有诊断服务器、eval 通道或遥测。

| 现场条件 | rAF 帧率 | renderer CPU | GPU 进程 CPU | GPU 进程 3D 均值 | GPU VideoDecode |
| --- | --- | --- | --- | --- | --- |
| 正常：全屏 4K 壁纸可见播放 | 平均 58.9，最低 55.1；10 秒 3 次长任务 | 0.392 核 | 0.528 核 | 5.81% | **38.15%** |
| 真正暂停并隐藏壁纸（装饰仍在画） | 平均 60，最低 59.1，最大帧间隔 36.5ms，无长任务 | 0.238–0.275 核 | 0.307–0.353 核 | 约 4.6–4.95% | **不再出现活动实例** |
| 暂停壁纸 + PMX 低功耗 + 暂停鲸鱼流光 | 平均 60，最低 59.05 | **0.139 核** | 0.272 核 | 约 4.7% | 无活动实例 |
| 上项再把整页 CSS 动效全冻结（实验上限，会停进度提示） | 平均 59.7；仅 1 次 70ms 长任务 | **0.091 核** | **0.038 核** | **约 0.5%** | 无活动实例 |

这组实验解释了为何「只隐藏」不够：视频虽然矩形已为 0，播放计时与解码仍然活跃；暂停后解码引擎退出、GPU 进程 CPU 明显下降。PMX 停画后环境 Canvas 从 DOM 消失，但 GPU 进程仍有明显波动；冻结剩余页面动效后它才接近空闲，因此 0.5.0 把它们纳入极简档。

### 极简档残余动效 A/B 与正式新版

- 0.5.0 引入冻结前，正式极简档的壁纸已 true paused / display none / 时间冻结，鲸鱼和 PMX 装饰已停；但 17 条 CSS 动画（DSH 旋转状态点、流式行 shimmer、停靠栏淡入等）与 WAAPI 光珠仍运行。9 秒采样：renderer 约 **0.572 核**、GPU 进程 **0.467 核**、3D **5.29%**、copy **2.37%**。
- 同现场临时冻结残余 CSS 动效后：renderer **0.514 核**、GPU 进程 **0.161 核**（约 −65%）、3D **2.28%**（约 −57%）、copy **1.25%**（约 −47%）。撤掉试验规则数值回到原水平。收益是降低后台开销为主，不能保证当时所有瞬时帧都 60。
- 正式 0.5.0 热加载到真实界面后，读到新的极简说明「已真正暂停并隐藏动态壁纸，并冻结页面动效给 GPU 让路…」；HUD 当时为 33 fps、最近 10 秒最差帧 133ms、1 次长任务最长 167ms，仍标记「有卡顿」。另一次可见采样：GPU 进程 CPU 0.342 核、3D 均值 2.12%、copy 1.20%，与上述较低的后台开销区间一致；同时 renderer CPU 为 1.281 核，受超大且正在流式增长的会话影响，不能拿它作纯降载对照或声称已消除所有掉帧。
- 此前 0.4.0 的真实 FPS 读数（供理解旧版上限）：重压时读数低至 6、12、21 fps；进入极简后曾多次回到 58–60，仍偶发 14、19、24、40 fps，一次从 19 回到 60 约 5 秒。0.5.0 针对的是这些残余的壁纸解码、粒子与动效开销，不声称锁死 60。
- 热加载后，正式无探针代码已由真实界面的新极简文案确认生效；临时实验规则均已撤除，正式包不含诊断服务器或实验接口。

---

## 验证与限制

```powershell
node --check client.js
node dev/smoke.mjs
```

当前共 **208 项断言通过**。除原有 CSS 生成、状态机阈值/滞回/退避、监视器切换、持久化、卸载与 i18n 外，0.5.0 新增：

- 视频实例拦截：只暂停在播元素、原生 `pause`/隐藏、拦截第三方续播、原型直调后的再协调、原自有描述符与内联样式精确还原、不误播原有已暂停/已结束视频、视频节点被替换后的释放与接管；
- PMX 属性原值保存/还原、第三方改写不覆盖、退出幂等；
- WAAPI 只冻结装饰光珠、保留业务动画、迟到的光珠按节流补扫、被第三方恢复后重新接管、只恢复自己暂停的项目；
- 监视器集成：自动进入极简时两层效果同时存在，恢复过渡先释放页面动效但壁纸持续 paused / hidden，只有回到正常才恢复壁纸；关闭自动救帧即时全部归还，再开重新预热。

**已知限制**：

- **不能阻止 React 工作。** 内置聊天仍挂载全部历史条目、仍更新流式内容并持有它们的组件状态、fiber 和内存。本插件的 CSS/动画措施不改变这一点；彻底解决需要 DSH 本体采用行级虚拟化、折叠即卸载或提供官方可卸载渲染接口。
- 不是万能加速器。浏览器生成超长输出、主线程业务脚本、大 DOM、其他应用抢资源都可能继续造成个别长帧；降载只减少插件能归因的装饰与壁纸成本。
- 依赖当前 DOM 与第三方挂件约定：`.dshwv-root` 的鲸鱼装饰、`.we-pmx-sprop-inner` 的季节呼吸、`data-pmx-reduced-motion`、`#dsh-wallpaper-engine-layer video`、WAAPI 的 `_beadTail` / `_beadHead` 类。挂件更新改名可能使对应项失效，不影响正文与设置。
- 极简档中进度旋转、流光等视觉反馈可能暂时静止；后台任务继续，对话文字和输入持续可用。若更重视进度动画，可关闭自动救帧。
- 隐藏视频不等于停止解码，真正暂停是 0.5.0 的做法；插件只改变当前播放页面实例的可见性、播放状态与自有方法，不删除或重新编码用户壁纸文件。
- INP、CLS、长任务只覆盖插件加载后的页面；INP 为近期交互按 interactionId 归并后的近似 p98，CLS 为最大 5 秒会话窗口（1 秒间隔切窗）。有些浏览器归因字段为空，不能据此断言没有主线程成本。

设计细节与阈值出处见 [docs/DETAIL.md](docs/DETAIL.md)。为什么插件不能安全地替内置聊天卸载行、以及向官方提出的接口需求，见 [docs/OFFICIAL_REQUEST.md](docs/OFFICIAL_REQUEST.md)。

---

## English overview

**dsh-perf-kit is a reversible frontend relief plugin, not a complete fix for large-session rendering costs.** It defers layout/paint for off-screen rows and Markdown blocks, shows live frame metrics, and progressively pauses widget decoration, particles, page motion and finally the animated wallpaper (including real `video.pause()`) when measured frame rate drops. Every change is scoped and restored when healthy or when auto relief is disabled.

It **does not** stop the built-in chat React tree from creating, updating or retaining off-screen rows, fibers or message memory. `content-visibility` only defers layout and paint. Large actively streaming sessions may remain slow even when wallpaper and decoration costs are removed. True row virtualization or a supported unmount/renderer contract requires a DSH core change or an official extension point; see [the official request](docs/OFFICIAL_REQUEST.md). Measurements come from one Windows desktop machine and varying live sessions, not a guaranteed frame-rate target. The plugin relies on DOM conventions of specific widget versions; unrelated UI and chat remain usable if those selectors stop matching. Distribution is currently GitHub source/Release only and has not been published to npm; the desktop built-in market accepts npm packages only. Licensed under MIT.