/**
 * dsh-perf-kit — client half.
 *
 * Three jobs, all deliberately conservative:
 *
 *  1. Keep the layout and paint cost of a long conversation proportional to what
 *     is on screen. Chat rows that are off screen get `content-visibility: auto`
 *     + `contain-intrinsic-size: auto`, so the browser stops re-laying-out
 *     thousands of rows every time the streaming answer inserts a block.
 *     `contain-intrinsic-size: auto` remembers the last real height, so scroll
 *     geometry stays correct for every row that has rendered once.
 *
 *  2. Automatic relief: keep a cheap frame clock while idle, pause only known
 *     decorative animations when pacing falls, and temporarily pause an
 *     expensive wallpaper video if that was still not enough. The pause is
 *     released on sustained recovery; every touched element is restored.
 *     Probation is staged, with backoff for repeat offenders.
 *
 *  3. Make the latency attributable: a small fps pill in the composer dock opens
 *     a panel with frame rate, worst frame, long tasks, DOM size and heap.
 *
 * This module never replaces or re-renders DSH's own conversation nodes. It only
 *   - sets `data-dsh-perf*` attributes on <html> that gate its stylesheet
 *     (document flags, plus a transient `data-dsh-perf-guard` relief mode), and
 *   - renders its own pill inside the dock slot it registers.
 * Everything it creates is removed by `ctx.effect` teardown, so disabling the
 * plugin leaves no trace.
 */
window.__ModuleLoader__.load({
  id: 'dsh-perf-kit',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // Portal support is what keeps the settings panel out of the composer's
    // clipping box. It is resolved defensively: without it the panel still
    // renders in place, which is better than a module that fails to load.
    let ReactDOM = null;
    try {
      ReactDOM = require('react-dom');
    } catch (error) {
      ReactDOM = null;
    }

    const NS = 'dsh-perf-kit';
    const VERSION = '0.5.2';
    const OPTIONS_KEY = 'dsh-perf-kit.options.v1';
    const STYLE_ID = NS + '/client.css';

    function warn(message, error) {
      try {
        console.warn('[dsh-perf-kit] ' + message, error);
      } catch (ignored) {
        // A host without a console must not take the plugin down.
      }
    }

    // A chat row is a direct child of the conversation flow slot host; step
    // groups repeat the same marker on their own row container.
    const ROW_SELECTOR = [
      '[data-slot="conversation.chat.flow"] > [data-chat-flow-key]',
      '[data-chat-flow] > [data-chat-flow-key]',
    ].join(', ');

    // `autoEstimate` marks a row-size value the plugin derived itself. Once the
    // user types a number, calibration stops touching it.
    const DEFAULTS = { rows: true, strict: false, blocks: true, estimate: 480, autoEstimate: true, autoGuard: true };
    const ESTIMATE_MIN = 80;
    const ESTIMATE_MAX = 1200;

    // Automatic relief. Frame windows are 0.5 s; these values were chosen
    // against real DSH sessions, where a 4K wallpaper plus animated widget
    // gradients can turn a 60 Hz page into single-digit frame rates.
    const GUARD_ATTR = 'data-dsh-perf-guard';
    const RELIEF_ATTR = 'data-dsh-perf-relief';
    const MOTION_ATTR = 'data-dsh-perf-motion';
    const PMX_LOW_POWER_ATTR = 'data-pmx-reduced-motion';
    const VIDEO_SELECTOR = '#dsh-wallpaper-engine-layer video';
    // Web Animations do not obey animation-play-state. These two decorative
    // light-bead animations are the only WAAPI targets relief pauses directly.
    const WAAPI_DECOR_SELECTOR = '[class*="_beadTail"],[class*="_beadHead"]';
    const GUARD_LOW_FPS = 48;
    const GUARD_SEVERE_FPS = 24;
    const GUARD_RECOVER_FPS = 50;
    const GUARD_FOCUS_RECOVER_FPS = 52;
    const GUARD_LOW_WINDOWS = 2;
    const GUARD_SEVERE_WINDOWS = 2;
    const GUARD_CALM_LOW_WINDOWS = 3;
    const GUARD_WARMUP_MS = 1500;
    const GUARD_FOCUS_DWELL_MS = 3000;
    const GUARD_FOCUS_HEALTHY_MS = 2000;
    const GUARD_CALM_HEALTHY_MS = 4000;
    const GUARD_RELAPSE_MS = 20000;

    // ---------------------------------------------------------------- i18n ---

    const TEXT = {
      zh: {
        'pill.aria': '性能监视',
        'pill.aria.slow': '帧率偏低',
        'pill.aria.busy': '有卡顿',
        'pill.aria.fps': '{value} 帧每秒',
        'pill.aria.guard.calm': '已自动进入轻量降载',
        'pill.aria.guard.focus': '已自动进入极简降载',
        'pill.aria.guard.restoring': '正在逐步恢复，动态壁纸仍暂停',
        'pill.guard.calm': '降载',
        'pill.guard.focus': '极简',
        'pill.guard.restoring': '恢复中',
        'panel.title': '性能监视',
        'panel.close': '关闭',
        'metric.worst10': '最近 10 秒最差帧 {value} ms',
        'metric.longTask.badge': '长任务 {count} 次 · 最长 {longest} ms',
        'metric.rows': '会话行',
        'metric.nodes': 'DOM 节点',
        'metric.heap': 'JS 堆',
        'unit.fps': 'fps',
        'unit.mb': 'MB',
        'unit.ms': 'ms',
        'metric.inp': '交互延迟 (INP)',
        'metric.cls': '布局偏移 (CLS)',
        'metric.scroll': '滚动最差帧',
        'opt.rows': '屏幕外内容延后排版（推荐）',
        'opt.rows.hint': '视口外的行不再参与布局与绘制，长会话滚动和输出更顺。消息不会丢失，滚回来立即显示。',
        'opt.blocks': '长消息内部延后排版（推荐）',
        'opt.blocks.hint': '大段回答里的代码块、表格、段落滚出视口后停止排版，流式输出长消息时更省。内容不会丢失，滚回来立即显示。',
        'opt.strict': '省性能模式',
        'opt.strict.hint': '对每一行（包括正在输出、不能延后排版的那几行）启用严格布局隔离，行内的排版变化不会再牵动整段会话。通常看不出外观差别。',
        'opt.estimate': '每行占位高度',
        'opt.estimate.hint': '从未渲染过的行先按这个高度占位；渲染过一次后会记住真实高度。调大可减少滚动跳动。',
        'opt.autoGuard': '自动救帧（推荐）',
        'opt.autoGuard.hint': '持续感知掉帧：先暂停挂件的流光、季节呼吸动画和粒子装饰；仍卡顿就真正暂停动态壁纸，并在极简档冻结页面其余动画，但进度旋转、加载和流式提示仍保持运转。对话输出、输入和按钮仍可用；流畅后先恢复装饰，再恢复壁纸。',
        'guard.normal': '自动救帧待命：低于 {low} fps 会暂停装饰动画，仍卡顿则临时暂停并隐藏动态壁纸。',
        'guard.calm': '自动救帧 · 轻量：已暂停装饰动画，动态壁纸与正文保持原样。',
        'guard.restoring': '自动救帧 · 恢复观察：装饰动画已恢复，动态壁纸暂时保持暂停；持续流畅后自动播放。',
        'guard.focus': '自动救帧 · 极简：已真正暂停并隐藏动态壁纸，并冻结页面其余动效给 GPU 让路；进度旋转和加载提示仍保持运转，文字输出照常，流畅后自动还原。',
        'action.reset': '恢复推荐设置',
        'action.copy': '复制诊断',
        'action.copied': '已复制',
        'action.copyFail': '复制失败，可手动选中',
      },
      en: {
        'pill.aria': 'Performance monitor',
        'pill.aria.slow': 'frame rate is low',
        'pill.aria.busy': 'stutters detected',
        'pill.aria.fps': '{value} frames per second',
        'pill.aria.guard.calm': 'automatic light relief is active',
        'pill.aria.guard.focus': 'automatic minimal relief is active',
        'pill.aria.guard.restoring': 'recovering gradually; the moving wallpaper is still paused',
        'pill.guard.calm': 'relief',
        'pill.guard.focus': 'minimal',
        'pill.guard.restoring': 'recovering',
        'panel.title': 'Performance monitor',
        'panel.close': 'Close',
        'metric.worst10': 'Worst frame in the last 10 s: {value} ms',
        'metric.longTask.badge': '{count} long tasks · longest {longest} ms',
        'metric.rows': 'Chat rows',
        'metric.nodes': 'DOM nodes',
        'metric.heap': 'JS heap',
        'unit.fps': 'fps',
        'unit.mb': 'MB',
        'unit.ms': 'ms',
        'metric.inp': 'Interaction latency (INP)',
        'metric.cls': 'Layout shift (CLS)',
        'metric.scroll': 'Worst scroll frame',
        'opt.rows': 'Defer offscreen rows (recommended)',
        'opt.rows.hint': 'Rows outside the viewport stop taking part in layout and paint, so long conversations scroll and stream smoothly. Nothing is lost: a row lays out again as soon as it comes back.',
        'opt.blocks': 'Defer blocks inside long messages (recommended)',
        'opt.blocks.hint': 'Code blocks, tables and paragraphs inside a long answer stop taking part in layout once they leave the viewport, which keeps streaming a long message cheap. Nothing is lost: a block lays out again as soon as it comes back.',
        'opt.strict': 'Lean mode',
        'opt.strict.hint': 'Strict containment on every row, including the ones that are streaming and therefore cannot be deferred, so layout changes inside a row stop reaching the rest of the transcript. It is normally invisible.',
        'opt.estimate': 'Placeholder row height',
        'opt.estimate.hint': 'Rows that have never rendered are reserved at this height; once a row renders, its real height is remembered. A larger value reduces scroll jumpiness.',
        'opt.autoGuard': 'Automatic relief (recommended)',
        'opt.autoGuard.hint': 'Watches frame pacing: pauses widget shine, seasonal breathing and particle decoration first, then actually pauses and hides the moving wallpaper if stutter remains. Minimal mode also freezes the remaining page animations, while progress spinners, loading and streaming indicators keep moving. Chat output, typing and controls stay usable; decoration returns first, then the wallpaper.',
        'guard.normal': 'Auto relief armed: below {low} fps decorative animations pause, then moving wallpaper playback is temporarily paused and hidden if needed.',
        'guard.calm': 'Auto relief · light: decorative animations paused; moving wallpaper and text stay in place.',
        'guard.restoring': 'Auto relief · recovery watch: decoration is back, moving wallpaper stays paused until the page remains smooth.',
        'guard.focus': 'Auto relief · minimal: moving wallpaper playback is genuinely paused and hidden, and remaining page motion is frozen to free the GPU. Progress spinners and loading indicators keep moving while text keeps streaming; restores after sustained recovery.',
        'action.reset': 'Reset to recommended',
        'action.copy': 'Copy diagnostics',
        'action.copied': 'Copied',
        'action.copyFail': 'Copy failed — select manually',
      },
    };

    function languageTag() {
      const tag = (typeof navigator === 'object' && navigator && navigator.language) || 'en';
      return String(tag).toLowerCase().startsWith('zh') ? 'zh' : 'en';
    }

    function format(template, params) {
      if (!params) return template;
      return template.replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match);
    }

    /** Self-contained translator: works with or without the locale service. */
    function translate(key, params) {
      const table = TEXT[languageTag()] || TEXT.en;
      const template = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : TEXT.en[key];
      return format(typeof template === 'string' ? template : key, params);
    }

    // ------------------------------------------------------------- options ---

    let currentOptions = Object.assign({}, DEFAULTS);
    // The live monitor (if any) is told when the relief switch changes, so a
    // manual "off" releases everything immediately instead of on a later tick.
    let activeMonitor = null;

    function readOptions() {
      const next = Object.assign({}, DEFAULTS);
      try {
        const raw = window.localStorage.getItem(OPTIONS_KEY);
        if (!raw) return next;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return next;
        if (typeof parsed.rows === 'boolean') next.rows = parsed.rows;
        if (typeof parsed.strict === 'boolean') next.strict = parsed.strict;
        if (typeof parsed.blocks === 'boolean') next.blocks = parsed.blocks;
        if (typeof parsed.autoGuard === 'boolean') next.autoGuard = parsed.autoGuard;
        const estimate = Math.round(Number(parsed.estimate));
        if (Number.isFinite(estimate) && estimate >= ESTIMATE_MIN && estimate <= ESTIMATE_MAX) {
          next.estimate = estimate;
        }
        if (typeof parsed.autoEstimate === 'boolean') {
          next.autoEstimate = parsed.autoEstimate;
        } else if (Number.isFinite(estimate) && estimate !== 240) {
          // Older releases stored no `autoEstimate`. 240 was their default, so
          // anything else in that blob is a number the user typed themselves and
          // must not be overwritten by the first calibration.
          next.autoEstimate = false;
        }
      } catch (error) {
        // A corrupt or unavailable store must not stop the plugin from loading.
      }
      return next;
    }

    function persistOptions(options) {
      try {
        window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
      } catch (error) {
        // Persisting is best effort; the current run keeps working regardless.
      }
    }

    /** Apply the attributes the stylesheet is gated on. */
    function applyOptions(options) {
      const root = document.documentElement;
      root.setAttribute('data-dsh-perf', '1');
      root.setAttribute('data-dsh-perf-rows', options.rows ? 'on' : 'off');
      root.setAttribute('data-dsh-perf-strict', options.strict ? 'on' : 'off');
      root.setAttribute('data-dsh-perf-blocks', options.blocks ? 'on' : 'off');
      if (!options.autoGuard) root.removeAttribute(GUARD_ATTR);
      root.style.setProperty('--dsh-perf-row-size', options.estimate + 'px');
      if (activeMonitor) activeMonitor.setAutoGuard(options.autoGuard === true);
    }

    // ----------------------------------------------------------- anchoring ---
    //
    // Flipping the optimisation changes the height of every row that has never
    // rendered, so the reader would land somewhere else in the conversation the
    // moment they touch the switch. Capture the first row still touching the
    // viewport, then scroll that same row back to the same offset once the new
    // geometry has settled. This is what removes the "it jumped when I turned it
    // on" impression.

    const FLOW_SELECTOR = '[data-slot="conversation.chat.flow"], [data-chat-flow]';

    function captureAnchor() {
      try {
        const flow = document.querySelector(FLOW_SELECTOR);
        if (!flow) return null;
        const rows = flow.querySelectorAll('[data-chat-flow-key]');
        for (let index = 0; index < rows.length; index += 1) {
          const rect = rows[index].getBoundingClientRect();
          // The first row whose bottom edge is still on screen.
          if (rect.bottom > 8) return { element: rows[index], top: rect.top };
        }
      } catch (error) {
        // Anchoring is a nicety; a failure here must not block the toggle.
      }
      return null;
    }

    function scrollableAncestor(element) {
      let node = element.parentElement;
      while (node && node !== document.body) {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
        node = node.parentElement;
      }
      return null;
    }

    function restoreAnchor(anchor) {
      if (!anchor || !anchor.element || !anchor.element.isConnected) return;
      const delta = anchor.element.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) < 0.5) return;
      const scroller = scrollableAncestor(anchor.element);
      if (scroller) scroller.scrollTop += delta;
    }

    /** Re-measure over a few frames: the browser settles layout lazily. */
    function keepAnchor(anchor) {
      if (!anchor) return;
      let attempts = 0;
      const step = () => {
        restoreAnchor(anchor);
        attempts += 1;
        if (attempts < 3) window.requestAnimationFrame(step);
      };
      window.requestAnimationFrame(step);
    }

    /**
     * Calibration: once enough rows have rendered for real, their median height
     * beats any constant placeholder. A single attempt can happen before the
     * transcript has mounted or while fewer than four rows are visible, so a
     * failed attempt retries instead of spending the one shot. A meaningful
     * viewport width change (rotation, split view) reopens calibration with the
     * new width's rows. Only runs while the value is still plugin-derived.
     */
    const CALIBRATE_RETRY_MS = 4000;
    const CALIBRATE_RESIZE_DEBOUNCE_MS = 400;
    const CALIBRATE_WIDTH_TOLERANCE = 80;
    let calibrated = false;
    let calibratedWidth = 0;

    function viewportWidth() {
      if (typeof window.innerWidth === 'number' && window.innerWidth > 0) return window.innerWidth;
      const root = document.documentElement;
      return root && typeof root.clientWidth === 'number' ? root.clientWidth : 0;
    }

    function calibrateEstimate() {
      let cancelled = false;
      let timer = 0;
      let lastWidth = viewportWidth();
      let onResize = null;

      function clearTimer() {
        if (!timer) return;
        window.clearTimeout(timer);
        timer = 0;
      }

      function schedule(delay) {
        clearTimer();
        if (cancelled) return;
        timer = window.setTimeout(attempt, delay);
      }

      function attempt() {
        timer = 0;
        if (cancelled) return;
        try {
          // A typed height is the user's decision: there is nothing to learn.
          if (!currentOptions.autoEstimate) return;
          // The optimisation is off: keep watching so turning it back on can
          // still calibrate without a reload.
          if (!currentOptions.rows) {
            schedule(CALIBRATE_RETRY_MS);
            return;
          }
          const width = viewportWidth();
          if (calibrated && (!width || Math.abs(width - calibratedWidth) < CALIBRATE_WIDTH_TOLERANCE)) return;
          const flow = document.querySelector(FLOW_SELECTOR);
          if (!flow) {
            schedule(CALIBRATE_RETRY_MS);
            return;
          }
          const rows = flow.querySelectorAll('[data-chat-flow-key]');
          const heights = [];
          for (let index = 0; index < rows.length && heights.length < 60; index += 1) {
            const rect = rows[index].getBoundingClientRect();
            // A skipped row reports the placeholder we are calibrating, not a
            // real height: sampling those made the median equal to the current
            // estimate, so long conversations never calibrated at all.
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
            if (rect.height >= 40) heights.push(rect.height);
          }
          // Fewer than four real rows visible is not evidence about the
          // transcript: leave the calibration unspent and try again later.
          if (heights.length < 4) {
            schedule(CALIBRATE_RETRY_MS);
            return;
          }
          heights.sort((left, right) => left - right);
          const median = Math.round(heights[Math.floor(heights.length / 2)]);
          if (!Number.isFinite(median) || median < ESTIMATE_MIN || median > ESTIMATE_MAX) {
            schedule(CALIBRATE_RETRY_MS);
            return;
          }
          calibrated = true;
          calibratedWidth = width;
          lastWidth = width;
          if (Math.abs(median - currentOptions.estimate) < currentOptions.estimate * 0.35) return;
          const anchor = captureAnchor();
          currentOptions = Object.assign({}, currentOptions, { estimate: median });
          persistOptions(currentOptions);
          applyOptions(currentOptions);
          keepAnchor(anchor);
        } catch (error) {
          warn('estimate calibration skipped', error);
          schedule(CALIBRATE_RETRY_MS);
        }
      }

      if (typeof window.addEventListener === 'function') {
        onResize = () => {
          if (cancelled) return;
          const width = viewportWidth();
          if (!width) return;
          const changed = calibrated
            ? Math.abs(width - calibratedWidth) >= CALIBRATE_WIDTH_TOLERANCE
            : Math.abs(width - lastWidth) >= 20;
          lastWidth = width;
          if (!changed) return;
          // Width changed: rows reflow, so the old median is no longer evidence.
          if (calibrated) calibrated = false;
          schedule(CALIBRATE_RESIZE_DEBOUNCE_MS);
        };
        window.addEventListener('resize', onResize);
      }

      schedule(4000);
      return () => {
        cancelled = true;
        clearTimer();
        if (onResize && typeof window.removeEventListener === 'function') {
          window.removeEventListener('resize', onResize);
        }
        onResize = null;
      };
    }


    // ------------------------------------------------------ automatic relief ---

    /** Fresh guard state. Timestamps come from performance.now(), not wall time. */
    function createGuardState(now) {
      return {
        mode: 'normal', low: 0, severe: 0, calmLow: 0, healthySince: null,
        enteredAt: 0, readyAt: (Number.isFinite(now) ? now : 0) + GUARD_WARMUP_MS,
        restoredAt: 0, backoff: 0, videoHold: false,
      };
    }

    function guardFactor(backoff) {
      // Cap the factor at four: a busy page gets a longer trial, not an
      // effectively permanent opt-out. Reloading resets the probation.
      return Math.pow(2, Math.min(2, Math.max(0, Number(backoff) || 0)));
    }

    function enterFocus(state, now) {
      const next = Object.assign({}, state);
      // Returning to normal inside the relapse window means the workload was
      // still too heavy. Remember it and lengthen the next trial.
      if (next.restoredAt > 0 && now - next.restoredAt < GUARD_RELAPSE_MS) {
        next.backoff = Math.min(2, (next.backoff || 0) + 1);
      }
      next.mode = 'focus';
      // Kept through the focus -> calm recovery trial: decoration returns
      // first, the heavier wallpaper only after a second healthy trial.
      next.videoHold = true;
      next.enteredAt = now;
      next.low = 0;
      next.severe = 0;
      next.calmLow = 0;
      next.healthySince = null;
      return next;
    }

    /**
     * Pure step for automatic relief. Called once per completed 0.5 s frame
     * window with that window's fps. It only decides; the monitor applies the
     * returned mode to <html> and notifies the UI on a transition.
     *
     * normal --(2 low windows)--> calm
     * normal --(2 severe windows)--> focus
     * calm --(3 still-low windows or 2 severe)--> focus
     * focus --(dwell + healthy)--> calm --(healthy)--> normal
     *
     * Null / non-positive fps means the window was not measurable (hidden or
     * resumed page): it resets streak counters but never changes the mode.
     */
    function guardStep(state, fps, now) {
      const current = state || createGuardState(now);
      if (now < current.readyAt) return current;
      if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
        return Object.assign({}, current, { low: 0, severe: 0, calmLow: 0, healthySince: null });
      }
      const next = Object.assign({}, current);
      if (next.mode === 'normal') {
        next.low = fps < GUARD_LOW_FPS ? next.low + 1 : 0;
        next.severe = fps < GUARD_SEVERE_FPS ? next.severe + 1 : 0;
        if (next.restoredAt > 0 && now - next.restoredAt >= GUARD_RELAPSE_MS) {
          next.backoff = 0;
          next.restoredAt = 0;
        }
        if (next.severe >= GUARD_SEVERE_WINDOWS) return enterFocus(next, now);
        if (next.low >= GUARD_LOW_WINDOWS) {
          next.mode = 'calm';
          next.enteredAt = now;
          next.low = 0;
          next.severe = 0;
          next.calmLow = 0;
          next.healthySince = null;
          next.videoHold = false;
        }
        return next;
      }
      if (next.mode === 'calm') {
        next.severe = fps < GUARD_SEVERE_FPS ? next.severe + 1 : 0;
        next.calmLow = fps < GUARD_LOW_FPS ? next.calmLow + 1 : 0;
        if (next.calmLow >= GUARD_CALM_LOW_WINDOWS || next.severe >= GUARD_SEVERE_WINDOWS) {
          return enterFocus(next, now);
        }
        if (fps >= GUARD_RECOVER_FPS) {
          if (next.healthySince === null || next.healthySince === undefined) next.healthySince = now;
          if (now - next.healthySince >= GUARD_CALM_HEALTHY_MS * guardFactor(next.backoff)) {
            next.mode = 'normal';
            next.enteredAt = 0;
            next.low = 0;
            next.severe = 0;
            next.calmLow = 0;
            next.healthySince = null;
            next.videoHold = false;
            next.restoredAt = now;
          }
        } else {
          // Recovery has to be sustained: neutral or low samples break it.
          next.healthySince = null;
        }
        return next;
      }
      if (next.mode === 'focus') {
        if (fps >= GUARD_FOCUS_RECOVER_FPS) {
          if (next.healthySince === null || next.healthySince === undefined) next.healthySince = now;
          const factor = guardFactor(next.backoff);
          if (now - next.enteredAt >= GUARD_FOCUS_DWELL_MS * factor
            && now - next.healthySince >= GUARD_FOCUS_HEALTHY_MS * factor) {
            // First give the animations back, while still hiding the heavier
            // wallpaper. Only a second healthy trial restores everything.
            next.mode = 'calm';
            next.enteredAt = now;
            next.low = 0;
            next.severe = 0;
            next.calmLow = 0;
            next.healthySince = null;
          }
        } else {
          next.healthySince = null;
        }
        return next;
      }
      return current;
    }

    /** Only this plugin's own html attribute changes; third-party settings stay untouched. */
    function applyGuardAttribute(mode) {
      const root = document.documentElement;
      if (mode === 'calm' || mode === 'focus') root.setAttribute(GUARD_ATTR, mode);
      else root.removeAttribute(GUARD_ATTR);
    }


    /**
     * Owns every reversible relief side effect. The guard state machine only
     * decides; this controller applies the two independent layers and can
     * always release them, including on disable, HMR and teardown.
     *
     *  - decoration: pause the whale/seasonal CSS animations and ask the PMX
     *    host to suspend its seasonal canvases via data-pmx-reduced-motion.
     *  - wallpaper: for a video that was playing, temporarily install an own
     *    play() that no-ops, call the native pause(), and take the element out
     *    of paint. The plugin's periodic auto-play cannot undo the pause.
     *    Original own descriptors and inline display are restored on release.
     *
     * During recovery calm has videoHold=true: decoration is released first,
     * wallpaper stays paused for a second healthy trial.
     */
    function createReliefController() {
      let decorOn = false;
      let screenOn = false;
      let pmxOriginal = null;
      let pmxWritten = null;
      let listening = false;
      const held = new Map();
      const heldBeads = new Set();
      let motionOn = false;
      let motionOriginal = null;
      let motionWritten = null;
      let lastBeadScan = -Infinity;

      function root() {
        return document.documentElement;
      }

      function setDecor(on) {
        const html = root();
        if (on) {
          if (!decorOn) {
            pmxOriginal = html.getAttribute(PMX_LOW_POWER_ATTR);
            pmxWritten = '1';
            html.setAttribute(PMX_LOW_POWER_ATTR, pmxWritten);
            decorOn = true;
          }
          html.setAttribute(RELIEF_ATTR, 'decor');
        } else {
          if (decorOn) {
            // Do not clobber a value another plugin changed while we held it.
            if (html.getAttribute(PMX_LOW_POWER_ATTR) === pmxWritten) {
              if (pmxOriginal === null) html.removeAttribute(PMX_LOW_POWER_ATTR);
              else html.setAttribute(PMX_LOW_POWER_ATTR, pmxOriginal);
            }
            pmxOriginal = null;
            pmxWritten = null;
            decorOn = false;
          }
          if (html.getAttribute(RELIEF_ATTR) === 'decor') html.removeAttribute(RELIEF_ATTR);
        }
      }

      function setScreenAttr() {
        const html = root();
        // In focus both layers are active: keep "decor" as the CSS gate so
        // the paused ornament rules still match. Only the recovery trial,
        // where decoration is already released, writes "video".
        if (screenOn) html.setAttribute(RELIEF_ATTR, decorOn ? 'decor' : 'video');
        else if (!decorOn && html.getAttribute(RELIEF_ATTR) === 'video') html.removeAttribute(RELIEF_ATTR);
      }

      // Minimal relief also freezes the remaining page motion. Pure CSS
      // animations stop through MOTION_ATTR, scoped to the plugin's own flag.
      // The few decorative WAAPI beads need an explicit, reversible pause.
      function setMotion(on) {
        const html = root();
        const now = typeof performance !== 'undefined' && performance && typeof performance.now === 'function' ? performance.now() : Date.now();
        if (on) {
          if (!motionOn) {
            motionOriginal = html.getAttribute(MOTION_ATTR);
            motionWritten = 'paused';
            html.setAttribute(MOTION_ATTR, motionWritten);
            motionOn = true;
            lastBeadScan = -Infinity;
          }
          // A caller may restart one of our beads. This check is cheap; the
          // full document scan for newly created animations is throttled.
          heldBeads.forEach((animation) => {
            try {
              if (animation.playState === 'running') animation.pause();
              else if (animation.playState === 'idle' || animation.playState === 'finished') heldBeads.delete(animation);
            } catch (error) {
              heldBeads.delete(animation);
            }
          });
          if (lastBeadScan === -Infinity || now - lastBeadScan >= 250) {
            lastBeadScan = now;
            let animations = [];
            try {
              animations = typeof document.getAnimations === 'function' ? Array.from(document.getAnimations() || []) : [];
            } catch (error) {
              animations = [];
            }
            animations.forEach((animation) => {
              try {
                if (animation.playState !== 'running') return;
                const target = animation.effect && animation.effect.target;
                if (!target || typeof target.matches !== 'function' || !target.matches(WAAPI_DECOR_SELECTOR)) return;
                animation.pause();
                heldBeads.add(animation);
              } catch (error) {
                // Exotic or already-cancelled animations are left alone.
              }
            });
          }
          return;
        }
        if (!motionOn) return;
        heldBeads.forEach((animation) => {
          try {
            // Resume only animations this controller actually paused.
            if (animation.playState === 'paused') animation.play();
          } catch (error) {
            // The owner may have cancelled it in the meantime.
          }
        });
        heldBeads.clear();
        if (html.getAttribute(MOTION_ATTR) === motionWritten) {
          if (motionOriginal === null) html.removeAttribute(MOTION_ATTR);
          else html.setAttribute(MOTION_ATTR, motionOriginal);
        }
        motionOriginal = null;
        motionWritten = null;
        motionOn = false;
        lastBeadScan = -Infinity;
      }

      function hold(video) {
        if (held.has(video)) return;
        const record = {
          video: video, wasPlaying: true, hadOwn: false, ownDesc: null,
          wrapped: false, wrapper: null, nativePlay: null, nativePause: null,
          originalDisplay: '', originalPriority: '',
        };
        try {
          const own = Object.getOwnPropertyDescriptor(video, 'play');
          record.hadOwn = Boolean(own);
          record.ownDesc = own || null;
        } catch (error) {
          // An exotic media shim may refuse introspection; native prototype
          // methods below still let us pause and later resume.
        }
        const proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
        try {
          record.nativePlay = (proto && typeof proto.play === 'function' ? proto.play : null)
            || (!record.hadOwn && typeof video.play === 'function' ? video.play : null);
          record.nativePause = (proto && typeof proto.pause === 'function' ? proto.pause : null)
            || (typeof video.pause === 'function' ? video.pause : null);
        } catch (error) {
          record.nativePlay = null;
          record.nativePause = null;
        }
        try {
          const style = video.style;
          if (style && typeof style.getPropertyValue === 'function') {
            record.originalDisplay = style.getPropertyValue('display') || '';
            record.originalPriority = typeof style.getPropertyPriority === 'function' ? style.getPropertyPriority('display') || '' : '';
          } else if (style && typeof style.display === 'string' && style.display !== 'none') {
            record.originalDisplay = style.display;
          }
        } catch (error) {
          // Restoring an absent style is still safe: removeProperty below.
        }
        // Install the blocker BEFORE pause: wallpaper-engine's own effect may
        // run while this work is being done. Never touch play on the prototype.
        try {
          const noReplay = function () { return Promise.resolve(); };
          Object.defineProperty(video, 'play', {
            configurable: true,
            enumerable: record.hadOwn && record.ownDesc ? Boolean(record.ownDesc.enumerable) : false,
            writable: true,
            value: noReplay,
          });
          record.wrapper = noReplay;
          record.wrapped = true;
        } catch (error) {
          // Non-configurable own play(): pause still helps, and the capture
          // listener below catches a subsequent native play event.
        }
        try {
          if (record.nativePause) record.nativePause.call(video);
          else if (typeof video.pause === 'function') video.pause();
        } catch (error) {
          // A detached or unready element can reject pause; hiding still helps.
        }
        try {
          video.style.setProperty('display', 'none', 'important');
        } catch (error) {
          try {
            if (video.style) video.style.display = 'none';
          } catch (ignored) {
            // A read-only style shim: original playback was already paused.
          }
        }
        held.set(video, record);
      }

      function release(video, record) {
        held.delete(video);
        // Only undo a wrapper that is still ours. If the plugin replaced it
        // meanwhile, its newer intent wins and we leave that function alone.
        try {
          const current = Object.getOwnPropertyDescriptor(video, 'play');
          if (record.wrapped && current && current.value === record.wrapper) {
            if (record.hadOwn) Object.defineProperty(video, 'play', record.ownDesc);
            else delete video.play;
          }
        } catch (error) {
          // Best effort on a host with unusual own descriptors.
        }
        try {
          if (record.originalDisplay) video.style.setProperty('display', record.originalDisplay, record.originalPriority || '');
          else video.style.removeProperty('display');
        } catch (error) {
          // ignore
        }
        // Never start a video the user/plugin had already paused or ended.
        try {
          if (record.wasPlaying && video.isConnected !== false && !video.ended && record.nativePlay) {
            const resumed = record.nativePlay.call(video);
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
          }
        } catch (error) {
          // Autoplay policy or disposal can reject resume; no retry loop.
        }
      }

      function releaseAll() {
        Array.from(held.entries()).forEach(([video, record]) => release(video, record));
      }

      function reconcile() {
        let videos = [];
        try {
          videos = Array.from(document.querySelectorAll(VIDEO_SELECTOR) || []);
        } catch (error) {
          videos = [];
        }
        const present = new Set(videos);
        Array.from(held.keys()).forEach((video) => {
          if (!screenOn || !present.has(video)) release(video, held.get(video));
        });
        if (!screenOn) return;
        videos.forEach((video) => {
          if (!held.has(video)) {
            try {
              if (!video.paused && !video.ended) hold(video);
            } catch (error) {
              // ignore malformed media
            }
          } else {
            // A direct call to HTMLMediaElement.prototype.play can bypass the
            // instance blocker. A native 'play' event lands here as well.
            try {
              if (!video.paused && !video.ended) {
                const record = held.get(video);
                if (record.nativePause) record.nativePause.call(video);
                video.style.setProperty('display', 'none', 'important');
              }
            } catch (error) {
              // ignore
            }
          }
        });
      }

      function onPlay() {
        if (screenOn) reconcile();
      }

      return {
        apply(mode, holdVideo) {
          const wantDecor = mode === 'focus' || (mode === 'calm' && holdVideo !== true);
          const wantScreen = mode === 'focus' || (mode === 'calm' && holdVideo === true);
          try {
            setDecor(wantDecor);
          } catch (error) {
            warn('could not change decoration relief', error);
          }
          if (wantScreen && !listening) {
            try {
              document.addEventListener('play', onPlay, true);
              listening = true;
            } catch (error) {
              // The 500 ms reconcile below still handles replacements.
            }
          } else if (!wantScreen && listening) {
            try {
              document.removeEventListener('play', onPlay, true);
            } catch (error) {
              // ignore
            }
            listening = false;
          }
          screenOn = wantScreen;
          try {
            setScreenAttr();
          } catch (error) {
            warn('could not mark wallpaper relief', error);
          }
          try {
            setMotion(mode === 'focus');
          } catch (error) {
            warn('could not freeze page motion', error);
          }
          try {
            reconcile();
          } catch (error) {
            warn('wallpaper relief reconcile skipped', error);
          }
        },
        restore() {
          screenOn = false;
          if (listening) {
            try {
              document.removeEventListener('play', onPlay, true);
            } catch (error) {
              // ignore
            }
            listening = false;
          }
          releaseAll();
          try {
            setMotion(false);
            setDecor(false);
            const html = root();
            if (html.getAttribute(RELIEF_ATTR) === 'video') html.removeAttribute(RELIEF_ATTR);
          } catch (error) {
            // A torn-down document has nothing to restore.
          }
        },
        inspect() {
          return { decor: decorOn, screen: screenOn, held: held.size, motion: motionOn, beads: heldBeads.size };
        },
      };
    }

    // ------------------------------------------------------------- monitor ---

    function createMonitor() {
      const relief = createReliefController();
      let guardMode = 'normal';
      let guardStage = 'normal';
      let guard = null;
      let snapshot = {
        fps: 0,
        guard: 'normal',
        worstFrame: 0,
        scrollWorst: 0,
        inp: 0,
        cls: 0,
        history: [],
        longTaskCount: 0,
        longestTask: 0,
        rows: 0,
        nodes: 0,
        heap: 0,
        sampling: false,
      };
      const listeners = new Set();
      let frameHandle = 0;
      let ticker = 0;
      let observer = null;
      let typedObservers = [];
      let recentInteractions = [];
      // CLS is the worst session window (1 s gap, 5 s cap), not the lifetime
      // sum: one bad burst early in a long session must not mark it forever.
      let clsSession = 0;
      let clsMax = 0;
      let clsWindowStart = 0;
      let clsLastShiftAt = -Infinity;
      let scrollWorstInWindow = 0;
      let lastScrollAt = -Infinity;
      let onScroll = null;
      let onVisibility = null;
      let lastFrameAt = 0;
      let windowStart = 0;
      let framesInWindow = 0;
      let worstInWindow = 0;
      let recentWindows = [];
      let recentTasks = [];
      let heavyViews = 0;
      let running = false;
      // While the panel is closed nothing needs a per-frame readout: a 300 ms
      // burst every two seconds is enough to know whether the view is healthy.
      // A permanently mounted 60 Hz loop would make the performance plugin its
      // own performance problem.
      const SAMPLE_MS = 500;
      const IDLE_SAMPLE_MS = 2000;
      const IDLE_BURST_MS = 300;
      let burstEnd = 0;
      // With autoGuard on and the panel closed, one bounded probe burst runs
      // every IDLE_SAMPLE_MS: the rAF loop parks in between instead of burning
      // a permanent 60 Hz callback just to sample frame pacing.
      let nextProbeAt = Infinity;
      // -Infinity means "due now": the first tick always reports.
      let lastIdleAt = -Infinity;

      function notify(patch) {
        snapshot = Object.assign({}, snapshot, patch);
        listeners.forEach((listener) => {
          try {
            listener();
          } catch (error) {
            // One broken subscriber must not stop sampling.
          }
        });
      }

      function onFrame(now) {
        frameHandle = 0;
        if (!running) return;
        if (lastFrameAt > 0) {
          const delta = now - lastFrameAt;
          // Ignore gaps that come from the window being hidden or suspended.
          if (delta > 0 && delta < 2000) {
            if (framesInWindow === 0) windowStart = lastFrameAt;
            framesInWindow += 1;
            if (delta > worstInWindow) worstInWindow = delta;
            // A frame that lands right after a scroll event is part of the
            // scroll's own jank; keep it apart from the general worst frame.
            if (now - lastScrollAt < 250 && delta > scrollWorstInWindow) scrollWorstInWindow = delta;
          }
        }
        lastFrameAt = now;
        // Only an open panel or an active burst keeps the frame loop alive.
        // autoGuard itself runs on short probe bursts scheduled by the sampler,
        // so the loop parks between probes.
        if (heavyViews > 0 || now < burstEnd) {
          frameHandle = window.requestAnimationFrame(onFrame);
        }
      }

      function pumpFrames() {
        if (!running) return;
        if (frameHandle !== 0) return;
        if (document.visibilityState === 'hidden') return;
        if (heavyViews === 0 && window.performance.now() >= burstEnd) return;
        // The loop was parked between bursts, so the gap since the previous
        // burst's last frame is idle time, not a dropped frame. Measuring it
        // would report a ~1.7 s worst frame and an fps around 10 on the first
        // tick after every idle period — a permanent false "the app is dying"
        // reading on the pill. Start the window over instead.
        lastFrameAt = 0;
        framesInWindow = 0;
        worstInWindow = 0;
        windowStart = 0;
        frameHandle = window.requestAnimationFrame(onFrame);
      }

      function readHeap() {
        const memory = window.performance && window.performance.memory;
        if (!memory || !memory.usedJSHeapSize) return 0;
        return Math.round(memory.usedJSHeapSize / 1048576);
      }

      function sample() {
        if (!running) return;
        const now = window.performance.now();
        if (document.visibilityState === 'hidden') {
          // A hidden window stops painting: drop the partial window and go quiet
          // until it is back. The interval keeps ticking but does no work.
          if (frameHandle) {
            window.cancelAnimationFrame(frameHandle);
            frameHandle = 0;
          }
          framesInWindow = 0;
          worstInWindow = 0;
          windowStart = 0;
          lastFrameAt = 0;
          // A suspension is not a slow frame, but it must break any recovery
          // streak; otherwise a page hidden for a minute could "recover" on the
          // first frame after it returns.
          if (guard) guard = guardStep(guard, null, now);
          return;
        }
        let fps = snapshot.fps;
        // Only a fresh, completed window is evidence for the guard. A stale
        // healthy reading must never mask a window in which rAF did not run.
        let measuredFps = null;
        const span = windowStart > 0 && lastFrameAt > windowStart ? lastFrameAt - windowStart : 0;
        if (framesInWindow > 0 && span >= 150) {
          fps = Math.round((framesInWindow * 1000) / span);
          measuredFps = fps;
          recentWindows.push({
            at: now,
            fps: fps,
            worst: Math.min(2000, Math.round(worstInWindow)),
            scrollWorst: Math.min(2000, Math.round(scrollWorstInWindow)),
          });
          while (recentWindows.length > 40) recentWindows.shift();
          framesInWindow = 0;
          worstInWindow = 0;
          scrollWorstInWindow = 0;
          windowStart = 0;
        }
        const heavy = heavyViews > 0;
        const guardOn = currentOptions.autoGuard === true;
        // Idle autoGuard: start one short probe burst when due. Each burst
        // provides exactly one fresh frame window for the relief state machine;
        // between bursts there is no rAF callback at all.
        if (!heavy && guardOn && now >= nextProbeAt - 1e-6) {
          nextProbeAt = now + IDLE_SAMPLE_MS;
          burstEnd = now + IDLE_BURST_MS;
          pumpFrames();
        }
        // Idle without autoGuard: refresh at most every two seconds and never
        // notify when nothing is due.
        if (!heavy && !guardOn && now - lastIdleAt < IDLE_SAMPLE_MS - 1e-6) return;
        if (guardOn) {
          if (!guard) {
            guard = createGuardState(now);
            if (guardMode !== 'normal' || guardStage !== 'normal') {
              guardMode = 'normal';
              guardStage = 'normal';
              applyGuardAttribute('normal');
              relief.apply('normal', false);
              notify({ guard: 'normal' });
            }
          }
          // Only completed probe windows are evidence. A tick between probes
          // must not feed the guard a synthetic null reading, or every idle
          // interval would erase the low-frame streak it is counting toward.
          if (measuredFps !== null) {
            const nextGuard = guardStep(guard, measuredFps, now);
            guard = nextGuard;
            if (nextGuard.mode !== guardMode) {
              guardMode = nextGuard.mode;
              applyGuardAttribute(guardMode);
            }
          }
          // Idempotent every tick: catches a newly mounted/replaced wallpaper
          // video, not only mode transitions. The guard's calm trial after
          // focus keeps videoHold, so decorations return before wallpaper.
          relief.apply(guardMode, guard.videoHold === true);
          const nextStage = guardMode === 'calm' && guard.videoHold === true ? 'restoring' : guardMode;
          if (nextStage !== guardStage) {
            guardStage = nextStage;
            // Stage changes are rare and user-visible: tell the pill now rather
            // than waiting up to two seconds for the next idle panel refresh.
            notify({ guard: guardStage });
          }
        } else if (guard || guardMode !== 'normal' || guardStage !== 'normal') {
          // Turning the option off releases every paused element at once.
          guard = null;
          guardMode = 'normal';
          guardStage = 'normal';
          applyGuardAttribute('normal');
          relief.restore();
        }
        if (!heavy && now - lastIdleAt < IDLE_SAMPLE_MS - 1e-6) return;
        lastIdleAt = now;
        const horizon = now - 10000;
        while (recentWindows.length > 1 && recentWindows[0].at < horizon) recentWindows.shift();
        while (recentTasks.length > 0 && recentTasks[0].at < horizon) recentTasks.shift();

        let worstFrame = 0;
        let scrollWorst = 0;
        for (let index = 0; index < recentWindows.length; index += 1) {
          if (recentWindows[index].worst > worstFrame) worstFrame = recentWindows[index].worst;
          if (recentWindows[index].scrollWorst > scrollWorst) scrollWorst = recentWindows[index].scrollWorst;
        }
        while (recentInteractions.length > 0 && recentInteractions[0].at < horizon) recentInteractions.shift();
        // Approximate INP: one duration per interaction (the slowest event it
        // contained), then the 98th percentile of those interactions, instead
        // of the single slowest event. With only a few interactions this
        // naturally falls back to the maximum.
        const interactionDurations = recentInteractions
          .map((entry) => entry.duration)
          .sort((left, right) => left - right);
        let inp = 0;
        if (interactionDurations.length > 0) {
          const rank = Math.min(
            interactionDurations.length - 1,
            Math.max(0, Math.ceil(interactionDurations.length * 0.98) - 1),
          );
          inp = interactionDurations[rank];
        }
        let longestTask = 0;
        for (let index = 0; index < recentTasks.length; index += 1) {
          if (recentTasks[index].duration > longestTask) longestTask = recentTasks[index].duration;
        }

        const patch = {
          fps: fps,
          guard: guardStage,
          sampling: true,
          worstFrame: Math.round(worstFrame),
          scrollWorst: Math.round(scrollWorst),
          inp: Math.round(inp),
          cls: Math.round(clsMax * 1000) / 1000,
          history: recentWindows.slice(-30).map((entry) => entry.fps),
          longTaskCount: recentTasks.length,
          longestTask: Math.round(longestTask),
        };
        if (heavyViews > 0) {
          patch.rows = document.querySelectorAll(ROW_SELECTOR).length;
          patch.nodes = document.getElementsByTagName('*').length;
          patch.heap = readHeap();
        }
        notify(patch);
        // Keep sampling while the panel is open. Without autoGuard an idle
        // refresh gets one short burst. With autoGuard idle, bursts are owned
        // by the probe schedule above, so this refresh must not restart one.
        if (heavy) {
          burstEnd = Infinity;
          pumpFrames();
        } else if (!guardOn) {
          burstEnd = now + IDLE_BURST_MS;
          pumpFrames();
        }
      }

      function start() {
        if (running) return;
        running = true;
        const now = window.performance.now();
        guard = currentOptions.autoGuard === true ? createGuardState(now) : null;
        guardMode = 'normal';
        guardStage = 'normal';
        relief.restore();
        applyGuardAttribute('normal');
        lastFrameAt = 0;
        windowStart = 0;
        framesInWindow = 0;
        worstInWindow = 0;
        lastIdleAt = -Infinity;
        burstEnd = now + IDLE_BURST_MS;
        nextProbeAt = now + IDLE_SAMPLE_MS;
        lastScrollAt = -Infinity;
        scrollWorstInWindow = 0;
        frameHandle = window.requestAnimationFrame(onFrame);
        ticker = window.setInterval(sample, SAMPLE_MS);
        try {
          if (typeof window.PerformanceObserver === 'function') {
            observer = new window.PerformanceObserver((list) => {
              const entries = list.getEntries();
              for (let index = 0; index < entries.length; index += 1) {
                recentTasks.push({ at: entries[index].startTime, duration: entries[index].duration });
              }
            });
            observer.observe({ entryTypes: ['longtask'] });
          }
        } catch (error) {
          observer = null;
        }
        // Interaction latency and layout stability need typed observers (they
        // are not exposed through entryTypes). Every one is optional: a host
        // without the entry type just keeps that metric at zero.
        const addTypedObserver = (type, options, handle) => {
          if (typeof window.PerformanceObserver !== 'function') return;
          try {
            const typed = new window.PerformanceObserver((list) => {
              try {
                handle(list.getEntries());
              } catch (error) {
                // One malformed entry list must not stop the other observers.
              }
            });
            typed.observe(Object.assign({ type: type, buffered: true }, options));
            typedObservers.push(typed);
          } catch (error) {
            // Unsupported entry type on this host.
          }
        };
        addTypedObserver('event', { durationThreshold: 40 }, (entries) => {
          for (let index = 0; index < entries.length; index += 1) {
            const entry = entries[index];
            if (entry.entryType !== 'event' || !(entry.duration > 0)) continue;
            // Keep only real interactions when the browser reports them; a
            // pointer move or a synthetic timing entry is not an interaction.
            if (entry.interactionId === undefined || entry.interactionId === 0) continue;
            // One interaction can report several events (pointerup, click...).
            // Its INP candidate is the slowest event, not their sum.
            let interaction = null;
            for (let index = 0; index < recentInteractions.length; index += 1) {
              if (recentInteractions[index].id === entry.interactionId) {
                interaction = recentInteractions[index];
                break;
              }
            }
            if (interaction) {
              if (entry.duration > interaction.duration) interaction.duration = entry.duration;
              if (entry.startTime > interaction.at) interaction.at = entry.startTime;
            } else {
              recentInteractions.push({ id: entry.interactionId, at: entry.startTime, duration: entry.duration });
              while (recentInteractions.length > 200) recentInteractions.shift();
            }
          }
        });
        addTypedObserver('layout-shift', {}, (entries) => {
          for (let index = 0; index < entries.length; index += 1) {
            const entry = entries[index];
            if (entry.entryType !== 'layout-shift' || entry.hadRecentInput) continue;
            if (!(entry.value > 0)) continue;
            // Standard CLS session windows: shifts less than 1 s apart belong
            // to the same burst, and a burst is capped at 5 s. Keep the worst
            // burst ever seen instead of summing the whole page lifetime.
            const at = entry.startTime;
            if (
              clsSession === 0
              || at - clsLastShiftAt >= 1000
              || at - clsWindowStart >= 5000
            ) {
              clsWindowStart = at;
              clsSession = entry.value;
            } else {
              clsSession += entry.value;
            }
            clsLastShiftAt = at;
            if (clsSession > clsMax) clsMax = clsSession;
          }
        });
        // Scroll jank attribution: remember when a scroll last happened, so the
        // frame loop can tell scroll frames apart from idle ones. Capture phase
        // because the scroll container is not the window.
        lastScrollAt = -Infinity;
        scrollWorstInWindow = 0;
        if (typeof window.addEventListener === 'function') {
          onScroll = () => {
            lastScrollAt = window.performance.now();
          };
          window.addEventListener('scroll', onScroll, { capture: true, passive: true });
        }
        // Hidden windows do not paint: cancel the current burst and reset any
        // recovery streak immediately. On return, start one fresh probe.
        if (typeof document.addEventListener === 'function') {
          onVisibility = () => {
            if (!running) return;
            const at = window.performance.now();
            if (document.visibilityState === 'hidden') {
              if (frameHandle) {
                window.cancelAnimationFrame(frameHandle);
                frameHandle = 0;
              }
              framesInWindow = 0;
              worstInWindow = 0;
              scrollWorstInWindow = 0;
              windowStart = 0;
              lastFrameAt = 0;
              if (guard) guard = guardStep(guard, null, at);
            } else {
              lastIdleAt = -Infinity;
              nextProbeAt = at + IDLE_SAMPLE_MS;
              burstEnd = at + IDLE_BURST_MS;
              pumpFrames();
            }
          };
          document.addEventListener('visibilitychange', onVisibility);
        }
      }

      function stop() {
        if (!running) return;
        running = false;
        if (frameHandle) window.cancelAnimationFrame(frameHandle);
        if (ticker) window.clearInterval(ticker);
        if (observer) {
          try {
            observer.disconnect();
          } catch (error) {
            // ignore
          }
        }
        for (let index = 0; index < typedObservers.length; index += 1) {
          try {
            typedObservers[index].disconnect();
          } catch (error) {
            // ignore
          }
        }
        typedObservers = [];
        if (onScroll && typeof window.removeEventListener === 'function') {
          window.removeEventListener('scroll', onScroll, true);
          onScroll = null;
        }
        if (onVisibility && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', onVisibility);
          onVisibility = null;
        }
        nextProbeAt = Infinity;
        frameHandle = 0;
        ticker = 0;
        observer = null;
        guard = null;
        guardMode = 'normal';
        guardStage = 'normal';
        relief.restore();
        try {
          applyGuardAttribute('normal');
        } catch (error) {
          // A torn-down document no longer has attributes to restore.
        }
        lastScrollAt = -Infinity;
        scrollWorstInWindow = 0;
      }

      return {
        subscribe(listener) {
          listeners.add(listener);
          return function unsubscribe() {
            listeners.delete(listener);
          };
        },
        getSnapshot() {
          return snapshot;
        },
        setAutoGuard(enabled) {
          if (!running) return;
          if (enabled) {
            if (!guard) {
              const now = window.performance.now();
              guard = createGuardState(now);
              guardMode = 'normal';
              guardStage = 'normal';
              relief.restore();
              applyGuardAttribute('normal');
              burstEnd = heavyViews > 0 ? Infinity : now + IDLE_BURST_MS;
              nextProbeAt = now + IDLE_SAMPLE_MS;
              lastIdleAt = -Infinity;
              pumpFrames();
            }
          } else {
            // Disabling is immediate: release the wallpaper and animations,
            // forget the streaks, and let an in-flight frame park itself.
            guard = null;
            relief.restore();
            if (guardMode !== 'normal' || guardStage !== 'normal') {
              guardMode = 'normal';
              guardStage = 'normal';
              applyGuardAttribute('normal');
              notify({ guard: 'normal' });
            }
            burstEnd = window.performance.now();
            nextProbeAt = Infinity;
          }
        },
        setHeavy(active) {
          const next = Math.max(0, heavyViews + (active ? 1 : -1));
          if (next === heavyViews) return;
          heavyViews = next;
          if (heavyViews > 0) {
            // The panel just opened: resume the full frame readout immediately
            // instead of waiting for the next two-second tick.
            burstEnd = Infinity;
            nextProbeAt = Infinity;
            lastIdleAt = -Infinity;
            pumpFrames();
          } else {
            // The panel closed: stop needing a per-frame readout. autoGuard
            // gets one short burst now and then returns to sparse probes.
            const now = window.performance.now();
            lastIdleAt = -Infinity;
            if (currentOptions.autoGuard === true && guard) {
              burstEnd = now + IDLE_BURST_MS;
              nextProbeAt = now + IDLE_SAMPLE_MS;
              pumpFrames();
            } else {
              burstEnd = now;
              nextProbeAt = Infinity;
            }
          }
        },
        start,
        stop,
      };
    }

    // -------------------------------------------------------------- markup ---

    function useSnapshot(monitor) {
      return React.useSyncExternalStore(monitor.subscribe, monitor.getSnapshot, monitor.getSnapshot);
    }

    function GaugeIcon() {
      return h('svg', {
        className: 'dpk-pill-icon',
        width: 12,
        height: 12,
        viewBox: '0 0 12 12',
        'aria-hidden': true,
        focusable: false,
      },
        h('path', {
          d: 'M1.6 9.4a4.4 4.4 0 1 1 8.8 0',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M6 9.4 8.1 5.9',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
        }));
    }

    function CloseIcon() {
      return h('svg', {
        width: 12,
        height: 12,
        viewBox: '0 0 12 12',
        'aria-hidden': true,
        focusable: false,
      },
        h('path', {
          d: 'M2.5 2.5 9.5 9.5M9.5 2.5 2.5 9.5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }));
    }

    function Metric(props) {
      const value = props.value === null || props.value === undefined ? '—' : String(props.value);
      return h('div', { className: 'dpk-metric', title: props.title || undefined },
        h('span', { className: 'dpk-metric-label' }, props.label),
        h('span', { className: 'dpk-metric-value' },
          value,
          props.unit ? h('span', { className: 'dpk-metric-unit' }, props.unit) : null));
    }

    function Toggle(props) {
      return h('div', { className: 'dpk-opt' },
        h('div', {
          className: 'dpk-opt-text',
          onClick: () => props.onChange(!props.checked),
          role: 'presentation',
        },
          h('span', { className: 'dpk-opt-label' }, props.label),
          props.hint ? h('span', { className: 'dpk-opt-hint' }, props.hint) : null),
        h('button', {
          type: 'button',
          role: 'switch',
          className: 'dpk-switch',
          'data-on': props.checked ? '1' : '0',
          'aria-checked': props.checked,
          'aria-label': props.label,
          title: props.label,
          onClick: () => props.onChange(!props.checked),
        }, h('span', { className: 'dpk-switch-knob' })));
    }

    function panelBox(anchor) {
      const margin = 12;
      const width = Math.round(Math.min(344, Math.max(272, window.innerWidth - 2 * margin)));
      if (!anchor) return { right: margin, bottom: 96, width };
      const rect = anchor.getBoundingClientRect();
      const right = Math.min(Math.max(margin, window.innerWidth - rect.right), Math.max(margin, window.innerWidth - width - margin));
      const bottom = Math.max(margin, window.innerHeight - rect.top + 8);
      return { right: Math.round(right), bottom: Math.round(bottom), width };
    }

    function PerfPanel(props) {
      const t = props.t;
      const monitor = props.monitor;
      const anchor = props.anchorRef;
      const snapshot = useSnapshot(monitor);
      const [options, setOptions] = React.useState(() => currentOptions);
      const [copyState, setCopyState] = React.useState('idle');
      const [fallbackText, setFallbackText] = React.useState('');
      const [draft, setDraft] = React.useState(() => String(currentOptions.estimate));
      const [box, setBox] = React.useState(() => panelBox(anchor.current));
      const surfaceRef = React.useRef(null);
      const copiedTimer = React.useRef(0);
      // Clipboard writes settle asynchronously, possibly after the panel closed.
      const alive = React.useRef(true);
      const titleId = 'dpk-panel-title-' + (React.useId ? React.useId() : '0');

      React.useEffect(() => {
        monitor.setHeavy(true);
        return () => monitor.setHeavy(false);
      }, [monitor]);

      React.useEffect(() => {
        const update = () => setBox(panelBox(anchor.current));
        update();
        window.addEventListener('resize', update);
        // The composer only moves or resizes when its own box changes. Watching
        // it directly beats a capture-phase scroll listener that re-measured and
        // re-rendered the panel on every frame of a long conversation scroll.
        let observer = null;
        try {
          if (typeof window.ResizeObserver === 'function' && anchor.current) {
            observer = new window.ResizeObserver(update);
            observer.observe(anchor.current);
          }
        } catch (error) {
          observer = null;
        }
        return () => {
          window.removeEventListener('resize', update);
          if (observer) {
            try {
              observer.disconnect();
            } catch (error) {
              // ignore
            }
          }
        };
      }, [anchor]);

      // It is a dialog, so focus moves in on open. It only moves back out when
      // the panel was dismissed on purpose (Esc, the close button, the pill):
      // clicking into the composer to keep typing must not have the focus torn
      // back to the pill, which would also break the start of a selection.
      const restoreFocus = React.useRef(true);
      React.useEffect(() => {
        const surface = surfaceRef.current;
        if (surface && typeof surface.focus === 'function') surface.focus();
        return () => {
          if (!restoreFocus.current) return;
          const button = anchor.current;
          if (button && button.isConnected && typeof button.focus === 'function') button.focus();
        };
      }, [anchor]);

      // `props` is a fresh object on every render, and this panel re-renders on
      // every sample, so the handlers stay mounted once and read the latest
      // close callback through a ref.
      const closeRef = React.useRef(props.onClose);
      closeRef.current = props.onClose;

      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            restoreFocus.current = true;
            closeRef.current();
          }
        };
        const onPointerDown = (event) => {
          const surface = surfaceRef.current;
          const button = anchor.current;
          if (surface && surface.contains(event.target)) return;
          if (button && button.contains(event.target)) return;
          // Clicking away is a deliberate move to somewhere else in the page.
          restoreFocus.current = false;
          closeRef.current();
        };
        document.addEventListener('keydown', onKeyDown, true);
        document.addEventListener('pointerdown', onPointerDown, true);
        return () => {
          document.removeEventListener('keydown', onKeyDown, true);
          document.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [anchor]);

      React.useEffect(() => () => {
        alive.current = false;
        if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
      }, []);

      function change(patch) {
        // Merge onto the live options, not the snapshot this panel mounted with:
        // the 4 s calibration can change the estimate while the panel is open,
        // and merging onto the stale copy would quietly undo it.
        const next = Object.assign({}, currentOptions, patch);
        // Anything that changes row geometry gets the same treatment the reader
        // would expect: keep the row they are looking at exactly where it is.
        const moves = patch.rows !== undefined || patch.strict !== undefined || patch.blocks !== undefined || patch.estimate !== undefined;
        const anchorRow = moves ? captureAnchor() : null;
        setOptions(next);
        // The input is a draft, so it does not follow the options on its own:
        // reset and calibration both have to push the new value into it.
        if (next.estimate !== currentOptions.estimate) setDraft(String(next.estimate));
        currentOptions = next;
        persistOptions(next);
        applyOptions(next);
        keepAnchor(anchorRow);
      }

      function commitEstimate() {
        const value = Math.round(Number(draft));
        if (draft.trim() === '' || !Number.isFinite(value)) {
          setDraft(String(options.estimate));
          return;
        }
        const clamped = Math.min(ESTIMATE_MAX, Math.max(ESTIMATE_MIN, value));
        setDraft(String(clamped));
        if (clamped === options.estimate && !options.autoEstimate) return;
        // A typed number is the user's decision; calibration stops overriding it.
        change({ estimate: clamped, autoEstimate: false });
      }

      function copy() {
        const payload = {
          plugin: NS,
          version: VERSION,
          capturedAt: new Date().toISOString(),
          metrics: snapshot,
          options: options,
          matchedRows: document.querySelectorAll(ROW_SELECTOR).length,
          userAgent: navigator.userAgent,
        };
        const text = JSON.stringify(payload, null, 2);
        const done = (ok) => {
          if (!alive.current) return;
          setCopyState(ok ? 'ok' : 'fail');
          setFallbackText(ok ? '' : text);
          if (copiedTimer.current) window.clearTimeout(copiedTimer.current);
          if (ok) copiedTimer.current = window.setTimeout(() => setCopyState('idle'), 1600);
        };
        // `writeText` rejects asynchronously, so a synchronous try/catch around
        // it would claim success even when nothing was written.
        let pending;
        try {
          pending = navigator.clipboard && typeof navigator.clipboard.writeText === 'function'
            ? navigator.clipboard.writeText(text)
            : Promise.reject(new Error('clipboard unavailable'));
        } catch (error) {
          pending = Promise.reject(error);
        }
        Promise.resolve(pending)
          .then(() => done(true))
          .catch(() => {
            let ok = false;
            let area = null;
            try {
              area = document.createElement('textarea');
              area.value = text;
              area.setAttribute('readonly', 'readonly');
              area.style.position = 'fixed';
              area.style.top = '-1000px';
              area.style.opacity = '0';
              document.body.appendChild(area);
              area.select();
              ok = document.execCommand('copy');
            } catch (error) {
              ok = false;
            } finally {
              // Must not depend on execCommand succeeding, or a throwing copy
              // leaves an invisible textarea pinned to the body forever.
              if (area && area.parentNode) area.parentNode.removeChild(area);
            }
            done(ok);
          });
      }

      const fps = snapshot.sampling ? snapshot.fps : null;

      const surface = h('div', {
        ref: surfaceRef,
        className: 'dpk-panel',
        role: 'dialog',
        tabIndex: -1,
        'aria-labelledby': titleId,
        'data-dsh-perf-panel': '1',
        style: { right: box.right + 'px', bottom: box.bottom + 'px', width: box.width + 'px' },
      },
        h('div', { className: 'dpk-head' },
          h('span', { className: 'dpk-title', id: titleId }, t('panel.title')),
          h('button', {
            type: 'button',
            className: 'dpk-icon-button',
            'aria-label': t('panel.close'),
            title: t('panel.close'),
            onClick: () => {
              restoreFocus.current = true;
              props.onClose();
            },
          }, h(CloseIcon))),
        h('div', { className: 'dpk-hero' },
          h('span', { className: 'dpk-hero-value' }, fps === null ? '—' : String(fps)),
          h('span', { className: 'dpk-hero-unit' }, t('unit.fps')),
          h('span', { className: 'dpk-hero-sub' }, t('metric.worst10', { value: snapshot.worstFrame })),
          snapshot.longTaskCount > 0
            ? h('span', { className: 'dpk-badge' }, t('metric.longTask.badge', {
                count: snapshot.longTaskCount,
                longest: snapshot.longestTask,
              }))
            : null),
        options.autoGuard
          ? h('div', {
              className: 'dpk-guard',
              'data-mode': snapshot.guard || 'normal',
              role: 'status',
            }, t('guard.' + (snapshot.guard === 'calm' || snapshot.guard === 'focus' || snapshot.guard === 'restoring' ? snapshot.guard : 'normal'), { low: GUARD_LOW_FPS }))
          : null,
        Array.isArray(snapshot.history) && snapshot.history.length > 1
          ? h('div', { className: 'dpk-spark', 'aria-hidden': true },
              snapshot.history.map((value, index) => h('span', {
                key: index,
                className: 'dpk-spark-bar',
                'data-low': value < 45 ? '1' : undefined,
                style: { height: Math.max(6, Math.min(100, Math.round((value / 60) * 100))) + '%' },
              })))
          : null,
        h('div', { className: 'dpk-metrics' },
          h(Metric, { label: t('metric.rows'), value: snapshot.rows }),
          h(Metric, { label: t('metric.nodes'), value: snapshot.nodes }),
          h(Metric, { label: t('metric.heap'), value: snapshot.heap, unit: t('unit.mb') }),
          h(Metric, { label: t('metric.inp'), value: snapshot.inp, unit: t('unit.ms') }),
          h(Metric, { label: t('metric.cls'), value: typeof snapshot.cls === 'number' ? snapshot.cls.toFixed(3) : null }),
          h(Metric, { label: t('metric.scroll'), value: snapshot.scrollWorst, unit: t('unit.ms') })),
        h('div', { className: 'dpk-opts' },
          h(Toggle, {
            label: t('opt.autoGuard'),
            hint: t('opt.autoGuard.hint'),
            checked: options.autoGuard,
            onChange: (value) => change({ autoGuard: value }),
          }),
          h(Toggle, {
            label: t('opt.rows'),
            hint: t('opt.rows.hint'),
            checked: options.rows,
            onChange: (value) => change({ rows: value }),
          }),
          h(Toggle, {
            label: t('opt.blocks'),
            hint: t('opt.blocks.hint'),
            checked: options.blocks,
            onChange: (value) => change({ blocks: value }),
          }),
          h(Toggle, {
            label: t('opt.strict'),
            hint: t('opt.strict.hint'),
            checked: options.strict,
            onChange: (value) => change({ strict: value }),
          }),
          h('div', { className: 'dpk-opt' },
            h('div', { className: 'dpk-opt-text' },
              h('span', { className: 'dpk-opt-label' }, t('opt.estimate')),
              h('span', { className: 'dpk-opt-hint' }, t('opt.estimate.hint'))),
            h('label', { className: 'dpk-field' },
              h('input', {
                type: 'number',
                className: 'dpk-input',
                min: ESTIMATE_MIN,
                max: ESTIMATE_MAX,
                step: 20,
                value: draft,
                'aria-label': t('opt.estimate'),
                // Clamping on every keystroke made 240 impossible to type and
                // made the field impossible to clear; commit on blur / Enter.
                onChange: (event) => setDraft(event.target.value),
                onBlur: commitEstimate,
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitEstimate();
                  }
                },
              }),
              h('span', { className: 'dpk-metric-unit' }, 'px')))),
        h('div', { className: 'dpk-footer' },
          h('button', {
            type: 'button',
            className: 'dpk-action',
            onClick: () => change(Object.assign({}, DEFAULTS)),
          }, t('action.reset')),
          h('button', {
            type: 'button',
            className: 'dpk-action',
            onClick: copy,
          }, copyState === 'ok' ? t('action.copied') : copyState === 'fail' ? t('action.copyFail') : t('action.copy'))),
        fallbackText ? h('textarea', {
          className: 'dpk-fallback',
          readOnly: true,
          value: fallbackText,
          'aria-label': t('action.copyFail'),
          onFocus: (event) => event.target.select(),
          onClick: (event) => event.target.select(),
        }) : null);

      return ReactDOM && typeof ReactDOM.createPortal === 'function'
        ? ReactDOM.createPortal(surface, document.body)
        : surface;
    }

    /**
     * Pure state step for the pill's warning level.
     *
     * Entering the warning level needs two consecutive bad windows, so a single
     * slow frame does not repaint the pill; leaving it needs two consecutive
     * healthy ones. Keeping this pure is what lets the smoke test drive the
     * hysteresis without a renderer.
     */
    function pillLevel(level, fps, streak) {
      if (fps === null || fps <= 0) return { level, streak: 0 };
      const next = level === 'warn' ? (fps > 40 ? 'ok' : 'warn') : (fps < 30 ? 'warn' : 'ok');
      if (next === level) return { level, streak: 0 };
      const raised = streak + 1;
      return raised >= 2 ? { level: next, streak: 0 } : { level, streak: raised };
    }

    function PerfPill(props) {
      const t = props.t;
      const monitor = props.monitor;
      const snapshot = useSnapshot(monitor);
      const [open, setOpen] = React.useState(false);
      const anchorRef = React.useRef(null);

      const fps = snapshot.sampling ? snapshot.fps : null;
      // Hysteresis: enter "warn" below 30, leave it above 40, and require two
      // consecutive windows before switching, so 29/30 cannot flash at 2 Hz.
      const [level, setLevel] = React.useState('ok');
      const streak = React.useRef(0);
      React.useEffect(() => {
        const tick = pillLevel(level, fps, streak.current);
        streak.current = tick.streak;
        if (tick.level !== level) setLevel(tick.level);
      }, [fps, level]);

      // A single 50 ms task is not a stutter; two of them, or one really long
      // one, is worth a muted warning — not the red "something broke" dot.
      const stuttering = snapshot.longestTask >= 100 && snapshot.longTaskCount >= 2;
      // A permanent "60 fps" reads like a game counter, jitters by one every
      // window, and drowns out the restrained pills next to it. It appears
      // below 45 and stays until 52, so 44/45 cannot flash the number in and
      // out twice a second.
      const shown = React.useRef(false);
      const showValue = fps !== null && (fps < 45 || (shown.current && fps < 52));
      shown.current = showValue;
      // Colour is never the only signal: the state is also in the label, and
      // the number is only in the label because its own spans are aria-hidden.
      const guardMode = snapshot.guard === 'calm' || snapshot.guard === 'focus' || snapshot.guard === 'restoring' ? snapshot.guard : 'normal';
      const label = [t('pill.aria')]
        .concat(guardMode !== 'normal' ? [t('pill.aria.guard.' + guardMode)] : [])
        .concat(showValue ? [t('pill.aria.fps', { value: fps })] : [])
        .concat(level === 'warn' ? [t('pill.aria.slow')] : [])
        .concat(stuttering ? [t('pill.aria.busy')] : [])
        .join(' · ');

      return h(React.Fragment, null,
        h('button', {
          ref: anchorRef,
          type: 'button',
          className: 'dpk-pill',
          'data-dsh-perf-pill': '1',
          'data-level': level,
          'data-guard': guardMode,
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': label,
          title: t('panel.title'),
          onClick: () => setOpen((value) => !value),
        },
          h(GaugeIcon),
          guardMode !== 'normal'
            ? h('span', { className: 'dpk-pill-guard', 'aria-hidden': true }, t('pill.guard.' + guardMode))
            : null,
          // Always mounted with a reserved width: inserting/removing the fps
          // number and unit changed the pill's width at the 45/52 hysteresis
          // edges and reflowed the composer controls around it.
          h('span', { className: 'dpk-pill-metric', 'aria-hidden': true },
            showValue ? h('span', { className: 'dpk-pill-value' }, String(fps)) : null,
            showValue ? h('span', { className: 'dpk-pill-unit' }, 'fps') : null),
          level === 'warn' ? h('span', { className: 'dpk-dot', 'aria-hidden': true }) : null,
          stuttering ? h('span', { className: 'dpk-dot', 'data-kind': 'task', 'aria-hidden': true }) : null),
        open ? h(PerfPanel, {
          t,
          monitor,
          anchorRef,
          onClose: () => setOpen(false),
        }) : null);
    }

    // -------------------------------------------------------------- styles ---

    const CSS = [
      '.dpk-pill{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);font-family:var(--dsw-font-family,system-ui);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:18px;font-variant-numeric:tabular-nums;cursor:pointer}',
      '.dpk-pill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.dpk-pill:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',
      '.dpk-pill[data-level="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309)}',
      '.dpk-pill-icon{opacity:.75;flex:0 0 auto}',
      '.dpk-pill-guard{font-weight:550}',
      '.dpk-pill[data-guard="calm"]{color:var(--dsw-alias-state-business-primary,#6ea8ff)}',
      '.dpk-pill[data-guard="focus"]{color:var(--dsw-alias-state-warn-primary,#e0a04a)}',
      '.dpk-pill-metric{display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;flex:0 0 auto;width:calc(5ch + 5px);overflow:hidden;white-space:nowrap}',
      '.dpk-pill-value{display:inline-block;min-width:2ch;text-align:right}',
      '.dpk-pill-unit{display:inline-block;opacity:.7}',
      '.dpk-dot{width:5px;height:5px;border-radius:999px;background:var(--dsw-alias-state-warn-primary,#b45309);flex:0 0 auto;margin-left:1px}',
      '.dpk-dot[data-kind="task"]{background:var(--dsw-alias-label-tertiary,#8a8f98)}',

      '.dpk-panel{position:fixed;z-index:1000;max-height:calc(100vh - 24px);overflow:auto;outline:none;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-2,#22252a);box-shadow:var(--dsw-elevation-panel,0 10px 30px rgba(0,0,0,.3));color:var(--dsw-alias-label-primary,#e6e8eb);font-family:var(--dsw-font-family,system-ui);font-size:12px;line-height:1.5}',
      '.dpk-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.dpk-title{font-size:13px;font-weight:600}',
      '.dpk-icon-button{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border:0;padding:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer}',
      '.dpk-icon-button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-icon-button:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',

      '.dpk-hero{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 4px}',
      '.dpk-hero-value{font-size:26px;font-weight:650;line-height:1.05;font-variant-numeric:tabular-nums}',
      '.dpk-hero-unit{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-hero-sub{flex:1 1 100%;font-size:11px;color:var(--dsw-alias-label-secondary,#9aa1ab)}',
      '.dpk-spark{display:flex;align-items:flex-end;gap:2px;height:28px;padding:2px 0}',
      '.dpk-spark-bar{flex:1 1 0;min-height:2px;border-radius:1px;background:var(--dsw-alias-state-business-primary,#4d7cfe);opacity:.55}',
      '.dpk-spark-bar[data-low="1"]{background:var(--dsw-alias-state-warn-primary,#b45309);opacity:.8}',
      '.dpk-badge{flex:0 0 auto;padding:0 5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.12));font-size:11px;color:var(--dsw-alias-state-warn-primary,#b45309)}',
      '.dpk-guard{padding:5px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.09));color:var(--dsw-alias-label-secondary,#9aa1ab);font-size:11px;line-height:1.5}',
      '.dpk-guard[data-mode="calm"]{color:var(--dsw-alias-state-business-primary,#8ab4ff)}',
      '.dpk-guard[data-mode="focus"]{color:var(--dsw-alias-state-warn-primary,#e0a04a)}',
      '.dpk-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}',
      '.dpk-metric{display:flex;flex-direction:column;gap:1px;min-width:0;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.09))}',
      '.dpk-metric-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dpk-metric-value{font-size:15px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dpk-metric-unit{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-left:3px}',

      '.dpk-opts{display:flex;flex-direction:column;gap:10px;padding-top:2px}',
      '.dpk-opt{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}',
      '.dpk-opt-text{display:flex;flex-direction:column;gap:1px;min-width:0;cursor:pointer}',
      '.dpk-opt-label{color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-opt-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-field{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto}',
      '.dpk-input{width:58px;padding:2px 6px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,#191b1f);color:inherit;font:inherit;font-variant-numeric:tabular-nums}',
      '.dpk-fallback{width:100%;height:74px;resize:vertical;box-sizing:border-box;padding:6px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.4));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,#191b1f);color:var(--dsw-alias-label-secondary,#9aa1ab);font-family:ui-monospace,monospace;font-size:11px;line-height:1.4}',

      '.dpk-switch{position:relative;flex:0 0 auto;width:30px;height:18px;margin-top:1px;border:0;padding:0;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.45));cursor:pointer;transition:background .15s ease}',
      '.dpk-switch[data-on="1"]{background:var(--dsw-alias-state-business-primary,#4d7cfe)}',
      '.dpk-switch:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.6));outline-offset:2px}',
      '.dpk-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:999px;background:#fff;transition:transform .15s ease}',
      '.dpk-switch[data-on="1"] .dpk-switch-knob{transform:translateX(12px)}',

      '.dpk-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18))}',
      '.dpk-action{border:0;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#9aa1ab);font:inherit;cursor:pointer}',
      '.dpk-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-action:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',

      // The optimisation itself. Off screen rows stop taking part in layout and
      // paint; `auto` in contain-intrinsic-size remembers the measured height so
      // scrolling and turn jumps keep the geometry they already learned. The last
      // three rows are always laid out for real because they are the ones the
      // viewport grows with while an answer streams in.
      ':root[data-dsh-perf="1"][data-dsh-perf-rows="on"] :is([data-slot="conversation.chat.flow"] > [data-chat-flow-key],[data-chat-flow] > [data-chat-flow-key]):not(:nth-last-child(-n+3)){content-visibility:auto;contain-intrinsic-size:auto var(--dsh-perf-row-size,480px)}',
      // Lean mode: containment on every row, including the live ones.
      // No `paint` — it turns each row into a clip box, which would hide code
      // block toolbars and any position:fixed descendant. No `*` descendant
      // rule either: the previous version stripped box-shadow from every node
      // inside the conversation, which removed focus rings along with the
      // decoration. And no backdrop-filter rule: nothing inside a chat row
      // actually uses one (the only match in ui-chat is a modal), so it would
      // have been a no-op that still cost a style pass over every row.
      ':root[data-dsh-perf="1"][data-dsh-perf-strict="on"] :is([data-slot="conversation.chat.flow"] > [data-chat-flow-key],[data-chat-flow] > [data-chat-flow-key]){contain:layout style}',
      // Long-message internals: row-level skipping cannot help the one row that
      // is on screen, and that is exactly where a long answer streams. Its
      // markdown blocks (code blocks, tables, paragraphs, lists) get their own
      // content-visibility so only the part near the viewport is laid out. The
      // markdown root class carries a build hash, so match the stable local name
      // instead of the whole hashed class.
      ':root[data-dsh-perf="1"][data-dsh-perf-blocks="on"] [data-chat-flow-key] [class*="markdown"] > :is(p,pre,table,blockquote,ul,ol,h1,h2,h3,h4,h5,h6,figure,dl,details){content-visibility:auto;contain-intrinsic-size:auto 40px}',
      ':root[data-dsh-perf="1"][data-dsh-perf-blocks="on"] [data-chat-flow-key] [class*="markdown"] :is(ul,ol) > li{content-visibility:auto;contain-intrinsic-size:auto 28px}',

      // Automatic relief, light stage: named decorative animations in the
      // optional whale and seasonal ornaments are frozen. The rest of the page
      // keeps its motion in calm (relief="decor"), and during the recovery
      // trial (relief="video", decoration already released).
      ':root[data-dsh-perf="1"][data-dsh-perf-relief="decor"] .dshwv-root,:root[data-dsh-perf="1"][data-dsh-perf-relief="decor"] .dshwv-root *,:root[data-dsh-perf="1"][data-dsh-perf-relief="decor"] .dshwv-root *::before,:root[data-dsh-perf="1"][data-dsh-perf-relief="decor"] .dshwv-root *::after{animation-play-state:paused!important;transition:none!important}',
      ':root[data-dsh-perf="1"][data-dsh-perf-relief="decor"] .we-pmx-sprop-inner{animation-play-state:paused!important}',
      // Extreme stage only (relief="decor" AND motion="paused"): after the
      // wallpaper has been genuinely paused, remaining page CSS motion also
      // stops. Real-session A/B showed this cuts GPU process CPU by ~65% and
      // 3D engine time by ~57% versus pausing the wallpaper and ornaments alone.
      // Progress, loading and streaming indicators are excluded: freezing a
      // spinner makes a working app look hung. The :not(:is(... *)) form also
      // exempts descendants of a busy/progress element, and since excluded
      // elements never match the freeze rule their own computed motion (for
      // example an intentionally paused animation) is left untouched.
      ':root[data-dsh-perf="1"][data-dsh-perf-motion="paused"] :not(:is(progress, progress *, [role="progressbar"], [role="progressbar"] *, [aria-busy="true"], [aria-busy="true"] *, [data-shimmer-decoration], [data-shimmer-decoration] *, [class*="spinner" i], [class*="spinner" i] *, [class*="spin-" i], [class*="spin-" i] *, [class*="loading" i], [class*="loading" i] *, [class*="progress" i], [class*="progress" i] *, [class*="shimmer" i], [class*="shimmer" i] *, [class*="_running" i], [class*="_running" i] *)){animation-play-state:paused!important;transition:none!important}',
      ':root[data-dsh-perf="1"][data-dsh-perf-motion="paused"] :not(:is(progress, progress *, [role="progressbar"], [role="progressbar"] *, [aria-busy="true"], [aria-busy="true"] *, [data-shimmer-decoration], [data-shimmer-decoration] *, [class*="spinner" i], [class*="spinner" i] *, [class*="spin-" i], [class*="spin-" i] *, [class*="loading" i], [class*="loading" i] *, [class*="progress" i], [class*="progress" i] *, [class*="shimmer" i], [class*="shimmer" i] *, [class*="_running" i], [class*="_running" i] *))::before{animation-play-state:paused!important;transition:none!important}',
      ':root[data-dsh-perf="1"][data-dsh-perf-motion="paused"] :not(:is(progress, progress *, [role="progressbar"], [role="progressbar"] *, [aria-busy="true"], [aria-busy="true"] *, [data-shimmer-decoration], [data-shimmer-decoration] *, [class*="spinner" i], [class*="spinner" i] *, [class*="spin-" i], [class*="spin-" i] *, [class*="loading" i], [class*="loading" i] *, [class*="progress" i], [class*="progress" i] *, [class*="shimmer" i], [class*="shimmer" i] *, [class*="_running" i], [class*="_running" i] *))::after{animation-play-state:paused!important;transition:none!important}',

      // Stage 2 is applied by the relief controller rather than CSS: it first
      // blocks replay on that element instance, then calls the native pause()
      // and sets inline display:none!important. On sustained recovery it puts
      // back the original own-property descriptor and inline style, and only
      // resumes a video it found playing. Unpaused videos are never touched.
      // During the recovery trial the attribute is "video" (no decor pause).

    ].join('\n');

    function insertStyles() {
      const existing = document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]');
      if (existing) existing.remove();
      const tag = document.createElement('style');
      tag.dataset.plugin = NS;
      tag.dataset.pluginCss = STYLE_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
      return () => {
        if (tag.parentNode) tag.parentNode.removeChild(tag);
      };
    }

    // --------------------------------------------------------------- apply ---

    return {
      inject: ['slots'],
      apply(ctx) {
        currentOptions = readOptions();

        // Best effort i18n through the client locale service. The built-in
        // translator above is the fallback, so the panel always has text.
        let t = translate;
        try {
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined;
          if (locale && typeof locale.bind === 'function' && typeof locale.register === 'function') {
            // Only register what is actually translated. Registering en under
            // ja/es/fr/de/ru/pt would tell those users "supported" and then show
            // them English with no fallback path; the service falls back on its
            // own when a locale is absent.
            ctx.effect(() => locale.register(NS, {
              zh: TEXT.zh,
              en: TEXT.en,
            }), 'dsh-perf-kit locale');
            const bound = locale.bind(NS);
            if (typeof bound === 'function' && bound('panel.title') && bound('panel.title') !== 'panel.title') {
              t = (key, params) => bound(key, params);
            }
          }
        } catch (error) {
          t = translate;
        }

        ctx.effect(insertStyles, 'dsh-perf-kit styles');
        ctx.effect(() => {
          applyOptions(currentOptions);
          return () => {
            const root = document.documentElement;
            root.removeAttribute('data-dsh-perf');
            root.removeAttribute('data-dsh-perf-rows');
            root.removeAttribute('data-dsh-perf-strict');
            root.removeAttribute('data-dsh-perf-blocks');
            root.removeAttribute(GUARD_ATTR);
            root.removeAttribute(RELIEF_ATTR);
            root.removeAttribute(MOTION_ATTR);
            root.style.removeProperty('--dsh-perf-row-size');
          };
        }, 'dsh-perf-kit document flags');

        const monitor = createMonitor();
        try {
          activeMonitor = monitor;
          monitor.start();
          ctx.effect(() => () => {
            activeMonitor = null;
            monitor.stop();
          }, 'dsh-perf-kit monitor');
        } catch (error) {
          warn('could not start the sampling loop', error);
        }

        // Learn the real row height once a conversation has rendered, so the
        // placeholder stops being a guess. Never overrides a typed value.
        ctx.effect(() => {
          const cancel = calibrateEstimate();
          return typeof cancel === 'function' ? cancel : undefined;
        }, 'dsh-perf-kit calibration');

        // Each step above is independent: a Dock that another plugin replaced,
        // or a loader that refuses the registration, must still leave the CSS
        // optimization in place instead of failing the whole plugin.
        try {
          ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'perf-kit',
            order: 2,
            inject: () => ({ t, monitor }),
          }, PerfPill));
        } catch (error) {
          warn('could not register the dock pill; row optimization still active', error);
        }
      },
      // Internal seam for dev/smoke.mjs, only present when the test harness asks
      // for it: pure decisions that a renderer would otherwise have to be driven
      // through to test. Not a plugin API, and absent in the real page.
      ...(typeof window !== 'undefined' && window.__DSH_PERF_TESTING__ === true
        ? { __testing: { pillLevel, createGuardState, guardStep, guardFactor, createReliefController } }
        : {}),
    };
  },
});