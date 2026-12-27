# dsh-perf-kit 设计说明（0.9.1）

## 目标与取舍

0.6 只做代码块延迟渲染。0.7 改为“默认四项全开、全部可逆、失败自动关闭”的前端渲染减负插件：

1. 会话行视口外跳过渲染；
2. 长消息 Markdown 块视口外跳过渲染；
3. 代码块独立跳过渲染；
4. 持续低帧率时暂停非关键 CSS 动效。

`0.9.1` 是纯性能版本：`0.9.0` 的独立轻量视图及其视图、标签页、会话事件和目标注册已全部移除。插件只保留上面四项渲染减负与本地诊断，不提供自己的会话界面或数据层。

取舍是**用官方插槽包装，而不是改宿主 DOM**。包装器是一个额外 `div`，但**无论启用还是停用都保持 `display: contents`**：它不生成布局盒，不改变官方 `conversation.hero.frame` 要求的“滚动区仍是 body 的直接 flex 子项”结构。同时换来挂载稳定性：开关切换只改数据属性，不会让 React 卸载并重建子树，不丢滚动位置、焦点和组件内部状态。

## 使用的官方接口

| 接口 | 用途 |
| --- | --- |
| `ctx.slots.inject(slotName, () => ctx.slots.register(meta, Component))` | 注册 `conversation.hero.frame` 与 `conversation.chat.markdown.fence` 两个 HOC |
| `ctx.slots.inject('conversation.composer.dock', …)` | 输入框下方状态徽标与面板 |
| `ctx.locale.register(ns, { zh, en })` / `ctx.locale.getSnapshot()` | 中英文案 |
| `ctx.get('modules').manifest.release` | 读取页面启动时官方发布标识 |
| `ctx.get('modules').entries.releaseChange` | 订阅官方重载提示状态，读取 `getSnapshot()` 的 `pageRelease` |
| `ctx.effect(disposer, label)` | 生命周期清理：样式、采样、控制器、版本订阅 |
| `ctx.ui.provide` / `ctx.ui.register` / `ctx.ui.update` | 状态徽标和面板的注册、更新、销毁 |
| `ctx.console.scoped('dsh-perf-kit')` | 诊断日志 |

未导入任何 `@deepseek-ai/*` 内部模块，未访问 React internals、Cordis 私有字段、`__DSH_BOOT__` 或宿主 store。

## 兼容与自动降级状态机

`evaluateCompatibility(bootRelease, changeSnapshot)`：

- 只有 `bootRelease === '0.3.0-rc.4'` 才返回 `verified`。
- 如果官方 `releaseChange` 已报告 `pageRelease`，且与启动时 `bootRelease` 不同，则返回 `downgraded`，优先于 `verified`。
- 空版本、未知版本、读不到 `modules` 服务均为 `unverified`。
- `modules.entries.releaseChange` 缺失或读取异常时保持保守状态，不抛到宿主。

应用流程：

1. 先读取启动版本与当前 `releaseChange` 快照，调用 `runtime.setCompatibility(...)`。
2. 订阅 `releaseChange`（若官方快照提供 `subscribe`）。任一变化重新求值；一旦降级，本页不会自动回到 verified。
3. 仅在 `compat.active === true` 时分别尝试注册 frame、fence HOC。每个注册独立 `try/catch`；一个失败只标记该插槽，另一个继续。
4. 未验证版本不注册任何优化 HOC，因此宿主聊天树中连惰性包装器都不存在。
5. 已挂载后的降级、单插槽失败或用户关闭，都通过 `useSyncExternalStore` 触发重渲染，包装器原地变 `data-dpk-idle="1"` 并移除全部优化属性；它始终保持 `display: contents`，不会造成布局变化。

**无法证明的边界：** 官方 rc4 没有聊天行/块虚拟化能力令牌。若未来官方在不改版本号的前提下回移虚拟化，插件无法识别；它仍不修改宿主规则或节点，只从自有作用域施加包含属性。要获得确定的自动停用，需要官方发布新版本或提供公开能力标识。

## 运行时状态

```text
options: { rows, blocks, fences, autoRelief }        // 默认全 true
compat:  { state, active, bootRelease, currentRelease }
installed: { frame, fence }                          // 官方插槽是否注册成功
registrationErrors: { frame, fence }
relief: 'normal' | 'calm'
```

- `isFrameActive = compat.active && installed.frame && (rows || blocks || autoRelief)`。
- `isFenceActive = compat.active && installed.fence && fences`。
- `setOptions` 在关闭 `autoRelief` 时把 `relief` 复位为 `normal`。
- `setCompatibility` 在不再 verified 时复位 `relief`，并清理控制器计时状态。
- `isActive` 只要任一包装器有效即为真。

## 包装器与 CSS

`FrameBoundary`：

- 总是返回 `div.dpk-frame` 包裹原始 `children`，不 clone。
- idle：`className="dpk-frame" data-dpk-idle="1"`。
- active：`data-dpk-active="1"`，按选项带 `data-dpk-rows="1"`、`data-dpk-blocks="1"`，始终带 `data-dpk-relief="normal|calm"`。

`FenceBoundary`：

- 总是返回 `div.dpk-fence` 包裹原始 `children`。
- idle：`className="dpk-fence" data-dpk-idle="1"`。
- active：`data-dpk-active="1" data-dpk-fence="1"`。

基础样式：

```css
.dpk-frame, .dpk-fence { display: contents; }
.dpk-frame[data-dpk-active="1"] { --dpk-row-estimate: 480px; }
.dpk-frame[data-dpk-active="1"][data-dpk-rows="1"]
  [data-chat-flow] > [data-slot="conversation.chat.flow"] > [data-chat-flow-key]:not(:nth-last-child(-n+3)) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto var(--dpk-row-estimate, 480px);
}
.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"]
  [data-chat-flow-key] [class*="markdown"] > :is(p,pre,table,blockquote,ul,ol,h1,h2,h3,h4,h5,h6,figure,dl,details) {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 40px;
}
.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"]
  [data-chat-flow-key] [class*="markdown"] > :is(ul,ol) > li {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 28px;
}
.dpk-fence[data-dpk-active="1"][data-dpk-fence="1"] {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 160px;
  overflow-clip-margin: 8px;
}
```

- 顶层行选择器只命中官方聊天流插槽锚点（渲染器文档化的稳定 `data-slot` 接缝，且自身为 `display: contents`）的直接子行；排除最后 3 行，保证流式追加位置完整渲染。
- `0.8.1` 回退了 `0.8.0` 的嵌套行规则。该规则曾命中过程分组内部第二层 `[data-chat-flow]` 的直接 `[data-chat-flow-key]` 子行并设 `220px` 估计；实机反馈明显变卡，因此规则已完整移除，过程分组内部行不再被插件延迟或设置占位高度。
- 块选择器限定在 `[data-chat-flow-key]` 的 Markdown 直接子块；列表项单独处理，避免给整张长列表设一个大占位。
- `content-visibility` 在隐藏时跳过布局/绘制；`contain-intrinsic-block-size: auto <估计值>` 在元素首次渲染后记忆真实高度，减少滚动条跳动。
- 包装器始终不生成布局盒，只通过自有数据属性限定后代选择器；没有 `!important` 用于覆盖宿主布局（仅 calm 动效规则使用，且作用域限定在 calm 存在时）。

## 低帧率自动减负

`createReliefController(runtime, monitor)` 只消费监控器的 `fps` 与 `fpsSample`：

- 前 2 个有效帧率样本仅用于预热，不触发状态变化。
- 连续 2 个样本 `< 48 FPS`：`normal → calm`。
- 连续 4 个样本 `>= 52 FPS`：`calm → normal`。
- 中间值或样本不足：保持原状态。
- 关闭开关、兼容失效、frame 未安装：控制器忽略样本并把状态复位为 normal。

calm 样式只匹配 `.dpk-frame[data-dpk-relief="calm"]` 后代中、未被保护选择器排除的元素及其 `::before` / `::after`。`display: contents` 只影响布局盒，不影响 DOM 祖先关系，所以该作用域仍成立；它不会波及侧栏、浮层或其他插件的子树：

```css
animation-play-state: paused !important;
transition: none !important;
```

保护选择器排除：`progress`、`[role="progressbar"]`、`[aria-busy="true"]`、`[data-dpk-keep-motion]`，以及 `[class*="spinner"]`、`[class*="spin-"]`、`[class*="loading"]`、`[class*="progress"]`、`[class*="shimmer"]`、`[class*="_running"]` 及其后代。保护规则必须位于暂停规则之后并具更高特异性。

没有 `play()/pause()`、没有 DOM 媒体查询、没有对任何宿主节点写 `style`。

## 监控与面板

- 采样器仅在 `document.visibilityState === 'visible'` 时累计；页面隐藏后重置 burst 与 FPS 窗口。
- 帧率由 `requestAnimationFrame` 间隔计算；长任务用 `PerformanceObserver('longtask')` 统计最近 30 秒；CLS 用 `layout-shift`（排除 `hadRecentInput`）；堆取 `performance.memory.usedJSHeapSize`（Chromium）；DOM 节点取 `document.getElementsByTagName('*').length`。
- 面板显示 FPS、30 秒长任务、CLS、JS 堆、DOM 节点、兼容/注册状态与“监控中/已触发减负”，四个渲染优化开关与“恢复推荐设置”。
- 面板与徽标是诊断入口，不属于性能卖点。

## 选项与迁移

- 新键：`dsh-perf-kit.options.v3`，保存四个布尔值。
- 迁移：读取旧键 `dsh-perf-kit.options.v2`；仅当存在布尔 `fences` 时映射到新 `fences`，其余新字段用默认值。迁移成功后删除旧键；失败静默忽略。
- 旧版 `rows`、`blocks`、`autoGuard`、`estimate` 等字段不再生效，避免把旧实验行为带入 0.7。
- 损坏 JSON、不可用 localStorage、非对象值均回退默认值，不阻止插件加载。
- 卸载时移除自己注册的 UI、样式和监听；不删除选项键（惰性数据）。

## 默认安装候选的依据

- 默认值直接对应实际优化，不靠用户手动调参才生效。
- 失败路径明确：未知版本零 HOC；单插槽故障隔离；版本变化本页锁存降级；全部关闭时包装器无布局效果。
- 不替代官方职责：不实现官方聊天渲染器、输入、消息虚拟化引擎，不接管流式调度/存储/推理/安装推荐；只做渲染提示与动效降级，不注册视图、标签页或会话事件。
- 可审查、可测试、无第三方依赖。

## 自动化测试（16 项）

1. 包与客户端版本均为 0.9.1。
2. 优化 CSS 均由自有属性拥有、作用域限定，idle 时无优化规则命中。
3. calm 动效仅存在于 calm 属性下，并保留进度/加载等活提示。
4. 客户端源码无宿主节点变更或媒体控制。
5. 仅验证版本被接受。
6. 宿主/页面发布变化覆盖启动版本。
7. 运行时可独立启停功能、失败关闭、降级时复位减负。
8. verified / partial / off / downgraded 状态诚实。
9. HOC 原地包裹 children，启用与停用均为 `display: contents`，不 clone。
10. 减负控制器要求预热、持续低帧率与持续恢复。
11. v3 存储作用域、v2 开关迁移、损坏容错。
12. verified 版本注册两个官方 HOC 与 dock 诊断。
13. 未验证版本不注册任何优化 HOC。
14. 读不到模块加载器发布信息时失败关闭且不破坏徽标。
15. 单插槽失败保留另一个优化；两个都失败则全关。
16. 全部运行时代码位于官方插件生命周期内；源码不注册视图或会话服务，且仅注册两个优化插槽与诊断插槽。

## 真实环境验证记录与待复核项

自动测试基于 Node 与伪运行时，不等于真实浏览器验证。`0.9.1` 已通过 16 项自动测试；独立视图及其注册已移除，不再作为功能或验证项。本次没有做帧率对比，也不把下面场景写成已实测：

- 超长会话首屏、快速滚动、程序化跳转与回到底部；
- 流式输出最后一行及最后 3 行高度变化；
- 代码块复制、换行、横向滚动、长代码展开/折叠；
- 宽表格、嵌套列表、引用、折叠块、图片加载后的高度重估；
- 查找、焦点环、键盘导航、输入法候选与 composer 浮层；
- 四项逐项关闭及全部关闭后的布局与滚动位置；
- 低帧率注入下 calm 触发/恢复，以及进度、加载、流式提示是否继续动；
- 版本变化事件后本页停用、重载后按新版本重新判断；
- 插件卸载/停用后样式、监听、UI 是否清理干净。

若真实环境发现某类内容不兼容，优先缩小该选择器范围或默认关闭对应项，而不是加 `!important` 硬压宿主样式。
