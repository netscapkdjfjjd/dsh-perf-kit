/**
 * dsh-perf-kit — client half, official-API-only edition.
 *
 * Version-gated, reversible chat optimisations:
 *  - an HOC on the official `conversation.hero.frame` slot wraps the scroll
 *    body in a plugin-owned flex wrapper; CSS scoped under that wrapper defers
 *    off-screen chat rows and long-message blocks;
 *  - an HOC on the official `conversation.chat.markdown.fence` slot defers
 *    individual code fences;
 *  - a low-FPS relief controller sets an attribute on the plugin wrapper; a
 *    `:has()`-scoped rule then pauses non-essential CSS motion and restores it
 *    on recovery.
 *  - an opt-in lightweight view registers its own `conversation.view` tab and
 *    its own plain-text conversation target through the official registries.
 *    It never subscribes to Chat/Trajectory's target and never replaces the
 *    official renderer; leaving the tab returns to the untouched official UI.
 * No host node is edited, cloned or replaced. Disabled wrappers use
 * `display: contents`, so toggling does not remount the host subtree.
 *
 * The optimisation is allowed only while the host release is explicitly
 * verified. An unknown version, a missing release or a host/page release change
 * disables it automatically. Turning the preference off returns the original
 * children unchanged. The pill and panel are the plugin's own diagnostics.
 */
window.__ModuleLoader__.load({
  id: 'dsh-perf-kit',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    let ReactDOM = null;
    try {
      ReactDOM = require('react-dom');
    } catch (error) {
      ReactDOM = null;
    }

    const NS = 'dsh-perf-kit';
    const VERSION = '0.9.0';
    const OPTIONS_KEY = 'dsh-perf-kit.options.v3';
    const LEGACY_OPTIONS_KEY = 'dsh-perf-kit.options.v2';
    const STYLE_ID = NS + '/client.css';
    const FENCE_SLOT = 'conversation.chat.markdown.fence';
    const FRAME_SLOT = 'conversation.hero.frame';
    const DOCK_SLOT = 'conversation.composer.dock';
    const VIEW_SLOT = 'conversation.view';
    const LITE_TARGET = 'perf-kit-lite';
    const LITE_TEXT_LIMIT = 20000;
    const LITE_TOOL_LIMIT = 800;
    const LITE_ERROR_LIMIT = 800;

    // Fail closed. Add a version here only after reviewing that release's
    // fence slot and verifying the wrapper against it.
    const VERIFIED_RELEASES = Object.freeze(['0.3.0-rc.4']);
    const DEFAULTS = Object.freeze({ rows: true, blocks: true, fences: true, autoRelief: true });
    const ROW_ESTIMATE = 480;
    const LOW_FPS = 48;
    const RECOVER_FPS = 52;
    const LOW_WINDOWS = 2;
    const RECOVER_WINDOWS = 4;
    const WARMUP_SAMPLES = 2;

    function warn(message, error) {
      try {
        console.warn('[dsh-perf-kit] ' + message, error);
      } catch (ignored) {
        // A host without a console must not take the plugin down.
      }
    }

    // ----------------------------------------------------------- i18n ---
    const TEXT = {
      zh: {
        'pill.aria': '打开性能面板',
        'panel.title': 'DSH Perf Kit',
        'panel.close': '关闭',
        'panel.compat': '自动降级',
        'panel.rowsLabel': '会话行延迟渲染',
        'panel.rowsHint': '视口外会话行跳过布局与绘制，保留最后 3 行用于流式输出。',
        'panel.blocksLabel': '长消息块延迟渲染',
        'panel.blocksHint': '仅对会话内的 Markdown 段落、代码块、表格、列表项做视口外跳过。',
        'panel.fenceLabel': '代码块独立延迟渲染',
        'panel.fenceHint': '通过官方 Markdown 插槽额外包裹代码块，可与长消息块优化同时使用。',
        'panel.reliefLabel': '低帧率自动减负',
        'panel.reliefHint': '连续低帧率时暂停非关键 CSS 动画与过渡；保留进度、加载和流式提示，恢复后自动解除。',
        'panel.reliefNormal': '自动减负：监测中',
        'panel.reliefCalm': '自动减负：已暂停非关键动效',
        'panel.reset': '恢复推荐设置',
        'panel.note': '仅在已验证版本启用；停用时包装器为 display:contents。自动减负不改 DOM、不操作视频或壁纸文件，恢复后即撤销。',
        'lite.tab': '轻量',
        'lite.region': '轻量对话',
        'lite.title': '轻量视图',
        'lite.subtitle': '纯文本 · 独立渲染，不改官方对话',
        'lite.count': '{count} 条',
        'lite.empty': '还没有可显示的消息。',
        'lite.unavailable': '轻量视图暂时无法连接当前会话。',
        'lite.inactive': '当前版本未通过验证，轻量视图已自动停用；官方视图不受影响。',
        'lite.you': '你',
        'lite.assistant': 'DSH',
        'lite.nonText': '（非文本消息）',
        'lite.thinking': '正在思考…',
        'lite.reasoningLive': '思考中',
        'lite.reasoningDone': '思考过程已折叠',
        'lite.streaming': '正在输出',
        'lite.interrupted': '已中断',
        'lite.tool': '工具',
        'lite.toolRunning': '运行中',
        'lite.toolDone': '完成',
        'lite.toolFailed': '失败',
        'lite.error': '运行错误',
        'metric.fps': '帧率',
        'metric.longTasks': '长任务（30 秒）',
        'metric.cls': '布局偏移（CLS）',
        'metric.heap': 'JS 堆',
        'metric.nodes': 'DOM 节点',
        'unit.fps': 'FPS',
        'unit.ms': 'MB',
        'status.verified': '已验证版本；当前开启的优化已生效（DSH {version}）',
        'status.off': '兼容性已确认；所有优化均已关闭（DSH {version}）',
        'status.degraded': '部分启用：一个官方插槽注册失败，其余功能继续运行（DSH {version}）',
        'status.unverified': '已自动停用：DSH {version} 尚未验证',
        'status.unavailable': '已自动停用：无法读取 DSH 版本',
        'status.changed': '已自动停用：宿主版本已从 {previous} 变为 {host}',
        'status.registration-failed': '已自动停用：官方插槽注册失败',
      },
      en: {
        'pill.aria': 'Open performance panel',
        'panel.title': 'DSH Perf Kit',
        'panel.close': 'Close',
        'panel.compat': 'Automatic fallback',
        'panel.rowsLabel': 'Deferred chat-row rendering',
        'panel.rowsHint': 'Skips layout and paint for off-screen chat rows, keeping the last 3 rows live for streaming.',
        'panel.blocksLabel': 'Deferred long-message blocks',
        'panel.blocksHint': 'Skips off-screen Markdown paragraphs, code blocks, tables and list items inside chat rows.',
        'panel.fenceLabel': 'Independent code-fence deferral',
        'panel.fenceHint': 'Additionally wraps code fences through the official Markdown slot; combines with block deferral.',
        'panel.reliefLabel': 'Automatic low-FPS relief',
        'panel.reliefHint': 'Pauses non-essential CSS animations and transitions during sustained low FPS; progress, loading and streaming cues stay live and recovery is automatic.',
        'panel.reliefNormal': 'Relief: monitoring',
        'panel.reliefCalm': 'Relief: non-essential motion paused',
        'panel.reset': 'Restore recommended settings',
        'panel.note': 'Enabled only on a verified release; disabled wrappers use display:contents. Relief edits no DOM and does not control video or wallpaper files; it is undone on recovery.',
        'lite.tab': 'Lite',
        'lite.region': 'Lightweight conversation',
        'lite.title': 'Lightweight view',
        'lite.subtitle': 'Plain text · separate renderer, official chat untouched',
        'lite.count': '{count} rows',
        'lite.empty': 'Nothing to show yet.',
        'lite.unavailable': 'The lightweight view cannot reach this conversation right now.',
        'lite.inactive': 'This release is not verified, so the lightweight view is disabled. Official views are unaffected.',
        'lite.you': 'You',
        'lite.assistant': 'DSH',
        'lite.nonText': '(non-text message)',
        'lite.thinking': 'Thinking…',
        'lite.reasoningLive': 'Thinking',
        'lite.reasoningDone': 'Reasoning folded',
        'lite.streaming': 'Streaming',
        'lite.interrupted': 'Interrupted',
        'lite.tool': 'Tool',
        'lite.toolRunning': 'Running',
        'lite.toolDone': 'Done',
        'lite.toolFailed': 'Failed',
        'lite.error': 'Run error',
        'metric.fps': 'Frame rate',
        'metric.longTasks': 'Long tasks (30 s)',
        'metric.cls': 'Layout shift (CLS)',
        'metric.heap': 'JS heap',
        'metric.nodes': 'DOM nodes',
        'unit.fps': 'FPS',
        'unit.ms': 'MB',
        'status.verified': 'Verified release; the optimisations currently enabled are active (DSH {version})',
        'status.off': 'Compatibility confirmed; all optimisations are off (DSH {version})',
        'status.degraded': 'Partially enabled: one official slot failed to register; the rest keeps running (DSH {version})',
        'status.unverified': 'Disabled automatically: DSH {version} is not verified',
        'status.unavailable': 'Disabled automatically: DSH release is unavailable',
        'status.changed': 'Disabled automatically: host changed from {previous} to {host}',
        'status.registration-failed': 'Disabled automatically: official slot registration failed',
      },
    };

    function translate(key, params) {
      let lang = 'en';
      try {
        lang = String(globalThis.navigator && globalThis.navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
      } catch (ignored) {
        lang = 'en';
      }
      const text = (TEXT[lang] && TEXT[lang][key]) || TEXT.en[key] || key;
      return String(text).replace(/\{(\w+)\}/g, (match, name) => (
        params && params[name] !== undefined && params[name] !== null ? String(params[name]) : match
      ));
    }

    // ------------------------------------------------- options / storage ---
    function normalizeOptions(value) {
      const next = Object.assign({}, DEFAULTS);
      if (value && typeof value === 'object') {
        for (const key of ['rows', 'blocks', 'fences', 'autoRelief']) {
          if (typeof value[key] === 'boolean') next[key] = value[key];
        }
      }
      return next;
    }

    function readOptions() {
      try {
        const raw = window.localStorage.getItem(OPTIONS_KEY);
        if (raw) return normalizeOptions(JSON.parse(raw));
        const legacy = window.localStorage.getItem(LEGACY_OPTIONS_KEY);
        if (legacy) {
          const parsed = JSON.parse(legacy);
          // v0.6 had one switch. Carry that explicit choice into the new key;
          // the newly introduced optimisations start at their safe defaults.
          if (parsed && typeof parsed === 'object' && typeof parsed.fences === 'boolean') {
            return normalizeOptions({ fences: parsed.fences });
          }
        }
      } catch (error) {
        // Corrupt or unavailable storage falls back to the safe default.
      }
      return normalizeOptions(DEFAULTS);
    }

    function persistOptions(options) {
      try {
        window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(normalizeOptions(options)));
        window.localStorage.removeItem(LEGACY_OPTIONS_KEY);
      } catch (error) {
        // Persisting is best effort; the current run keeps working regardless.
      }
    }

    // ------------------------------------------------------ compatibility ---
    function normalizeRelease(value) {
      if (!value || typeof value !== 'object' || typeof value.version !== 'string') return null;
      const version = value.version.trim();
      if (!version) return null;
      return { version };
    }

    /**
     * Pure fail-closed decision. `change` is the host-mismatch value published
     * by the official module loader after the page has booted.
     */
    function evaluateCompatibility(input) {
      const source = input || {};
      const verified = Array.isArray(source.verified) ? source.verified.slice() : VERIFIED_RELEASES.slice();
      const change = source.change;
      if (change) {
        const previous = normalizeRelease(change.previous) || normalizeRelease(change.page);
        const host = normalizeRelease(change.host);
        return {
          active: false,
          code: 'release-changed',
          release: host ? host.version : null,
          previous: previous ? previous.version : 'unknown',
          host: host ? host.version : 'unknown',
          verified,
        };
      }
      const release = normalizeRelease(source.release);
      if (!release) return { active: false, code: 'unavailable', release: null, verified };
      if (!verified.includes(release.version)) {
        return { active: false, code: 'unverified', release: release.version, verified };
      }
      return { active: true, code: 'verified', release: release.version, verified };
    }

    function sameCompatibility(a, b) {
      return a.active === b.active && a.code === b.code && a.release === b.release
        && a.previous === b.previous && a.host === b.host
        && a.verified.length === b.verified.length && a.verified.every((item, i) => item === b.verified[i]);
    }

    function createRuntime(config) {
      const source = config || {};
      const verified = Array.isArray(source.verified) ? source.verified.slice() : VERIFIED_RELEASES.slice();
      let state = {
        options: normalizeOptions(source.initialOptions || DEFAULTS),
        compat: evaluateCompatibility({ verified }),
        installed: { frame: false, fence: false },
        registrationErrors: { frame: false, fence: false },
        relief: 'normal',
      };
      const listeners = new Set();
      const emit = () => {
        for (const listener of Array.from(listeners)) {
          try { listener(); } catch (error) { warn('state listener failed', error); }
        }
      };
      const frameActive = () => !!(state.compat.active && state.installed.frame
        && (state.options.rows || state.options.blocks || state.options.autoRelief));
      const fenceActive = () => !!(state.compat.active && state.installed.fence && state.options.fences);
      return {
        getState() { return state; },
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        isFrameActive: frameActive,
        isFenceActive: fenceActive,
        isActive() { return frameActive() || fenceActive(); },
        setOptions(patch) {
          const next = normalizeOptions(Object.assign({}, state.options, patch || {}));
          const changed = ['rows', 'blocks', 'fences', 'autoRelief'].some((key) => next[key] !== state.options[key]);
          if (!changed) return;
          const update = { options: next };
          if (!next.autoRelief) update.relief = 'normal';
          state = Object.assign({}, state, update);
          emit();
        },
        setCompatibility(next) {
          if (!next || !Array.isArray(next.verified) || sameCompatibility(state.compat, next)) return;
          const update = { compat: next };
          if (!next.active) update.relief = 'normal';
          state = Object.assign({}, state, update);
          emit();
        },
        setInstalled(kind, installed) {
          if (kind !== 'frame' && kind !== 'fence') return;
          const next = !!installed;
          if (next === state.installed[kind]) return;
          state = Object.assign({}, state, { installed: Object.assign({}, state.installed, { [kind]: next }) });
          emit();
        },
        setRegistrationError(kind, failed) {
          if (kind !== 'frame' && kind !== 'fence') return;
          const next = !!failed;
          if (next === state.registrationErrors[kind]) return;
          state = Object.assign({}, state, {
            registrationErrors: Object.assign({}, state.registrationErrors, { [kind]: next }),
          });
          emit();
        },
        setRelief(level) {
          const next = level === 'calm' ? 'calm' : 'normal';
          if (next === state.relief) return;
          state = Object.assign({}, state, { relief: next });
          emit();
        },
      };
    }

    // ---------------------------------------------------------- slot HOCs ---
    /**
     * Both HOCs are registered only on a verified host. They add only their own
     * wrapper around slot-supplied children. When a feature is switched off or
     * the host downgrades at runtime, the wrapper stays mounted with
     * `display: contents` and no optimisation attributes: no host node is
     * edited or cloned, and React does not remount the host subtree.
     */
    function createFenceBoundary(runtime, react) {
      return function DpkFenceBoundary(props) {
        react.useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
        const children = props && props.children !== undefined ? props.children : null;
        if (!runtime.isFenceActive()) {
          return react.createElement('div', { className: 'dpk-fence', 'data-dpk-idle': '1' }, children);
        }
        return react.createElement('div', {
          className: 'dpk-fence', 'data-dpk-active': '1', 'data-dpk-fence': '1',
        }, children);
      };
    }

    function createFrameBoundary(runtime, react) {
      return function DpkFrameBoundary(props) {
        react.useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
        const children = props && props.children !== undefined ? props.children : null;
        if (!runtime.isFrameActive()) {
          return react.createElement('div', { className: 'dpk-frame', 'data-dpk-idle': '1' }, children);
        }
        const state = runtime.getState();
        const attrs = { className: 'dpk-frame', 'data-dpk-active': '1' };
        if (state.options.rows) attrs['data-dpk-rows'] = '1';
        if (state.options.blocks) attrs['data-dpk-blocks'] = '1';
        if (state.options.autoRelief) attrs['data-dpk-relief'] = state.relief;
        return react.createElement('div', attrs, children);
      };
    }

    // ------------------------------------------------------------ styles ---
    const BASE_CSS = [
      '.dpk-pill{display:inline-flex;align-items:center;gap:5px;padding:1px 8px;border:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);font-family:var(--dsw-font-family,system-ui);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:18px;font-variant-numeric:tabular-nums;cursor:pointer}',
      '.dpk-pill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-secondary,#6b7280)}',
      '.dpk-pill:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',
      '.dpk-pill[data-level="warn"]{color:var(--dsw-alias-state-warn-primary,#b45309)}',
      '.dpk-pill-icon{opacity:.75;flex:0 0 auto}',
      '.dpk-pill-value{display:inline-block;min-width:2ch;text-align:right}',
      '.dpk-pill-unit{opacity:.7}',
      '.dpk-panel{position:fixed;z-index:1000;right:16px;bottom:64px;width:min(330px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;outline:none;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-2,#22252a);box-shadow:var(--dsw-elevation-panel,0 10px 30px rgba(0,0,0,.3));color:var(--dsw-alias-label-primary,#e6e8eb);font-family:var(--dsw-font-family,system-ui);font-size:12px;line-height:1.5}',
      '.dpk-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.dpk-title{font-size:13px;font-weight:600}',
      '.dpk-version{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-left:5px;font-weight:400}',
      '.dpk-icon-button{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border:0;padding:0;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-tertiary,#8a8f98);cursor:pointer}',
      '.dpk-icon-button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-icon-button:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',
      '.dpk-status{padding:5px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.09));color:var(--dsw-alias-label-secondary,#9aa1ab);font-size:11px;line-height:1.5}',
      '.dpk-status[data-active="1"]{color:var(--dsw-alias-state-business-primary,#8ab4ff)}',
      '.dpk-metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}',
      '.dpk-metric{display:flex;flex-direction:column;gap:1px;min-width:0;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.09))}',
      '.dpk-metric-label{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dpk-metric-value{font-size:15px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dpk-metric-unit{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary,#8a8f98);margin-left:3px}',
      '.dpk-opt{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding-top:2px}',
      '.dpk-opt-text{display:flex;flex-direction:column;gap:1px;min-width:0}',
      '.dpk-opt-label{color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-opt-hint{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-switch{position:relative;flex:0 0 auto;width:30px;height:18px;margin-top:1px;border:0;padding:0;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.45));cursor:pointer}',
      '.dpk-switch[data-on="1"]{background:var(--dsw-alias-state-business-primary,#4d7cfe)}',
      '.dpk-switch:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.6));outline-offset:2px}',
      '.dpk-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:999px;background:#fff}',
      '.dpk-switch[data-on="1"] .dpk-switch-knob{transform:translateX(12px)}',
      '.dpk-note{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18))}',
      '.dpk-action{border:0;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#9aa1ab);font:inherit;cursor:pointer}',
      '.dpk-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-action:focus-visible{outline:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.5));outline-offset:1px}',
      // Both wrappers stay layout-transparent in every state, as the official
      // hero.frame contract recommends. Active frames only carry a custom
      // property for their scoped descendants; no box is introduced.
      '.dpk-frame,.dpk-fence{display:contents}',
      '.dpk-frame[data-dpk-active="1"]{--dpk-row-estimate:480px}',
      // Deferred chat rows: only direct rows of the official chat-flow slot
      // anchor (the renderer's stable data-slot seam), keeping the final three
      // rows fully live for streaming output.
      '.dpk-frame[data-dpk-active="1"][data-dpk-rows="1"] [data-chat-flow] > [data-slot="conversation.chat.flow"] > [data-chat-flow-key]:not(:nth-last-child(-n+3)){content-visibility:auto;contain-intrinsic-block-size:auto var(--dpk-row-estimate,480px)}',
      // Deferred blocks: only Markdown rendered inside a chat-flow row.
      '.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"] [data-chat-flow-key] [class*="markdown"] > :is(p,pre,table,blockquote,ul,ol,h1,h2,h3,h4,h5,h6,figure,dl,details){content-visibility:auto;contain-intrinsic-block-size:auto 40px}',
      '.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"] [data-chat-flow-key] [class*="markdown"] :is(ul,ol) > li{content-visibility:auto;contain-intrinsic-block-size:auto 28px}',
      '.dpk-fence[data-dpk-active="1"]{content-visibility:auto;contain-intrinsic-block-size:auto 160px;overflow-clip-margin:8px}',
      // Lightweight view: only the plugin's own DOM. No selector reaches into
      // official chat, Markdown, code fences, media or other conversation views.
      '.dpk-lite{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base,var(--dsw-alias-bg-layer-1,transparent));color:var(--dsw-alias-label-primary,#e6e8eb);font-family:var(--dsw-font-family,system-ui);font-size:var(--dsh-content-font-size,14px);line-height:1.65}',
      '.dpk-lite-bar{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 18px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18));background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.04))}',
      '.dpk-lite-bar-text{display:flex;flex-direction:column;min-width:0}',
      '.dpk-lite-title{font-size:13px;font-weight:600}',
      '.dpk-lite-sub{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-lite-count{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98);font-variant-numeric:tabular-nums}',
      '.dpk-lite-list{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:10px 18px 24px;scrollbar-gutter:stable}',
      '.dpk-lite-row{content-visibility:auto;contain-intrinsic-block-size:auto 96px;padding:11px 0;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.14));overflow-wrap:anywhere}',
      '.dpk-lite-row:last-child{border-bottom:0}',
      '.dpk-lite-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-bottom:4px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#9aa1ab)}',
      '.dpk-lite-user .dpk-lite-head{color:var(--dsw-alias-state-business-primary,#6ea8fe)}',
      '.dpk-lite-meta{font-weight:400;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-lite-text{margin:0;white-space:pre-wrap;word-break:break-word;font:inherit;color:var(--dsw-alias-label-primary,#e6e8eb)}',
      '.dpk-lite-muted{font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
      '.dpk-lite-caret{display:inline-block;margin-left:2px;color:var(--dsw-alias-state-business-primary,#6ea8fe)}',
      '.dpk-lite-preview{margin:5px 0 0;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.07));white-space:pre-wrap;word-break:break-word;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,#9aa1ab)}',
      '.dpk-lite-tool[data-status="error"] .dpk-lite-head,.dpk-lite-error .dpk-lite-head{color:var(--dsw-alias-state-warn-primary,#e0a35c)}',
      '.dpk-lite-empty{padding:24px 18px;font-size:12px;color:var(--dsw-alias-label-tertiary,#8a8f98)}',
    ].join('\n');

    // Low-FPS relief is attribute-owned and scoped to descendants of the
    // plugin's own frame wrapper. It cannot match while the frame is idle,
    // after a runtime downgrade, or after uninstall, and it never reaches
    // outside the chat subtree. Progress/loading/streaming cues are kept.
    const KEEP_MOTION = ':is(progress, progress *, [role="progressbar"], [role="progressbar"] *, [aria-busy="true"], [aria-busy="true"] *, [data-dpk-keep-motion], [data-dpk-keep-motion] *, [class*="spinner" i], [class*="spinner" i] *, [class*="spin-" i], [class*="spin-" i] *, [class*="loading" i], [class*="loading" i] *, [class*="progress" i], [class*="progress" i] *, [class*="shimmer" i], [class*="shimmer" i] *, [class*="_running" i], [class*="_running" i] *)';
    const RELIEF_SCOPE = '.dpk-frame[data-dpk-relief="calm"]';
    const RELIEF_SELECTOR = RELIEF_SCOPE + ' :not(' + KEEP_MOTION + ')';
    const CSS = BASE_CSS + '\n' + [
      RELIEF_SELECTOR + '{animation-play-state:paused!important;transition:none!important}',
      RELIEF_SELECTOR + '::before{animation-play-state:paused!important;transition:none!important}',
      RELIEF_SELECTOR + '::after{animation-play-state:paused!important;transition:none!important}',
    ].join('\n');

    function insertStyles() {
      if (document.getElementById(STYLE_ID)) return undefined;
      const el = document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS;
      (document.head || document.documentElement).appendChild(el);
      return () => { if (el.parentNode) el.parentNode.removeChild(el); };
    }

    // ---------------------------------------------------------- monitor ---
    function createMonitor() {
      let snapshot = { fps: null, fpsSample: 0, longTasks: 0, cls: 0, nodes: 0, heap: null };
      const listeners = new Set();
      let started = false;
      let closed = false;
      let heavy = false;
      let rafId = 0;
      let burstTimer = 0;
      let sampleTimer = 0;
      let windowStart = 0;
      let frames = 0;
      let taskTimes = [];
      let clsValue = 0;
      let clsWindowStart = -1;
      let clsLast = -1;
      const observers = [];
      const now = () => {
        try { return performance.now(); } catch (error) { return Date.now(); }
      };
      const emit = (patch) => {
        let changed = false;
        const next = Object.assign({}, snapshot);
        for (const key of Object.keys(patch)) {
          if (!Object.is(next[key], patch[key])) { next[key] = patch[key]; changed = true; }
        }
        if (!changed) return;
        snapshot = next;
        for (const listener of Array.from(listeners)) {
          try { listener(); } catch (error) { warn('monitor listener failed', error); }
        }
      };
      const subscribe = (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      };
      const getSnapshot = () => snapshot;

      const sample = () => {
        if (closed) return;
        const patch = {};
        if (heavy) {
          try { patch.nodes = document.getElementsByTagName('*').length; } catch (error) { /* optional metric */ }
        }
        try {
          const memory = performance.memory;
          if (memory && Number.isFinite(memory.usedJSHeapSize)) {
            patch.heap = Math.round(memory.usedJSHeapSize / 104857.6) / 10;
          }
        } catch (error) { /* optional metric */ }
        if (taskTimes.length) {
          const cutoff = now() - 30000;
          taskTimes = taskTimes.filter((time) => time >= cutoff);
          patch.longTasks = taskTimes.length;
        }
        emit(patch);
      };

      const scheduleBurst = () => {
        if (closed || heavy || burstTimer || rafId) return;
        burstTimer = window.setTimeout(() => {
          burstTimer = 0;
          if (closed || heavy || rafId) return;
          let start = 0;
          let count = 0;
          const step = (ts) => {
            if (closed || heavy) { rafId = 0; return; }
            if (!start) start = ts;
            count += 1;
            const span = ts - start;
            if (span >= 500) {
              rafId = 0;
              emit({ fps: Math.round(count * 1000 / span), fpsSample: snapshot.fpsSample + 1 });
              scheduleBurst();
              return;
            }
            rafId = window.requestAnimationFrame(step);
          };
          rafId = window.requestAnimationFrame(step);
        }, 1500);
      };

      const paint = (ts) => {
        if (closed || !heavy) { rafId = 0; return; }
        if (!windowStart) { windowStart = ts; frames = 0; }
        frames += 1;
        const span = ts - windowStart;
        if (span >= 500) {
          emit({ fps: Math.round(frames * 1000 / span), fpsSample: snapshot.fpsSample + 1 });
          windowStart = ts;
          frames = 0;
        }
        rafId = window.requestAnimationFrame(paint);
      };

      const setHeavy = (on) => {
        const next = !!on;
        if (next === heavy) return;
        heavy = next;
        if (closed) return;
        if (heavy) {
          if (burstTimer) { window.clearTimeout(burstTimer); burstTimer = 0; }
          if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
          windowStart = 0;
          frames = 0;
          rafId = window.requestAnimationFrame(paint);
          sample();
        } else {
          if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
          scheduleBurst();
          sample();
        }
      };

      const observe = (type, handler) => {
        try {
          if (typeof window.PerformanceObserver !== 'function') return;
          const observer = new window.PerformanceObserver((list) => handler(list.getEntries()));
          observer.observe({ type, buffered: false });
          observers.push(observer);
        } catch (error) { /* unsupported entry type */ }
      };

      const start = () => {
        if (started || closed) return;
        started = true;
        observe('longtask', (entries) => {
          for (const entry of entries) {
            if (!entry || entry.entryType !== 'longtask') continue;
            if (Number.isFinite(entry.startTime) && entry.startTime < 0) continue;
            taskTimes.push(now());
          }
          const cutoff = now() - 30000;
          taskTimes = taskTimes.filter((time) => time >= cutoff);
          emit({ longTasks: taskTimes.length });
        });
        observe('layout-shift', (entries) => {
          for (const entry of entries) {
            if (!entry || entry.hadRecentInput || !Number.isFinite(entry.value)) continue;
            const at = Number.isFinite(entry.startTime) ? entry.startTime : now();
            if (clsLast < 0 || at - clsLast > 1000 || at - clsWindowStart > 5000) {
              clsWindowStart = at;
              clsValue = entry.value;
            } else {
              clsValue += entry.value;
            }
            clsLast = at;
            emit({ cls: Math.round(clsValue * 1000) / 1000 });
          }
        });
        sampleTimer = window.setInterval(sample, 500);
        scheduleBurst();
      };

      const stop = () => {
        if (closed) return;
        closed = true;
        if (sampleTimer) { window.clearInterval(sampleTimer); sampleTimer = 0; }
        if (burstTimer) { window.clearTimeout(burstTimer); burstTimer = 0; }
        if (rafId) { window.cancelAnimationFrame(rafId); rafId = 0; }
        for (const observer of observers) { try { observer.disconnect(); } catch (error) { /* closed */ } }
        observers.length = 0;
        listeners.clear();
      };

      return { start, stop, subscribe, getSnapshot, setHeavy };
    }

    // -------------------------------------------------- low-FPS relief ---
    function createReliefController(runtime, monitor) {
      let lastSample = monitor.getSnapshot().fpsSample || 0;
      let enabled = false;
      let stopped = false;
      let warmup = 0;
      let low = 0;
      let good = 0;
      const reset = () => { warmup = 0; low = 0; good = 0; };
      const unsubscribe = monitor.subscribe(() => {
        if (stopped) return;
        const snap = monitor.getSnapshot();
        if (snap.fpsSample === lastSample) return;
        lastSample = snap.fpsSample;
        const state = runtime.getState();
        const on = !!(state.options.autoRelief && state.compat.active && state.installed.frame);
        if (!on) {
          enabled = false;
          reset();
          runtime.setRelief('normal');
          return;
        }
        if (!enabled) {
          enabled = true;
          reset();
          return;
        }
        if (warmup < WARMUP_SAMPLES) { warmup += 1; return; }
        if (typeof snap.fps !== 'number' || !Number.isFinite(snap.fps)) return;
        if (state.relief === 'normal') {
          good = 0;
          if (snap.fps < LOW_FPS) {
            low += 1;
            if (low >= LOW_WINDOWS) { low = 0; runtime.setRelief('calm'); }
          } else {
            low = 0;
          }
        } else {
          low = 0;
          if (snap.fps >= RECOVER_FPS) {
            good += 1;
            if (good >= RECOVER_WINDOWS) { good = 0; runtime.setRelief('normal'); }
          } else {
            good = 0;
          }
        }
      });
      return {
        stop() {
          stopped = true;
          unsubscribe();
        },
      };
    }

    // --------------------------------------------------------------- UI ---
    const closeGlyph = '\u00d7';
    function GaugeIcon() {
      return h('svg', { className: 'dpk-pill-icon', width: 12, height: 12, viewBox: '0 0 12 12', 'aria-hidden': 'true' },
        h('path', { d: 'M1.5 8.5a4.5 4.5 0 1 1 9 0', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
        h('path', { d: 'M6 7.2l2.4-2.7', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }));
    }

    function statusFor(state) {
      const compat = state.compat;
      if (compat.code === 'verified') {
        const version = compat.release || 'unknown';
        const frameExpected = !!(state.options.rows || state.options.blocks || state.options.autoRelief);
        const fenceExpected = !!state.options.fences;
        const frameActive = !!(compat.active && state.installed.frame && frameExpected);
        const fenceActive = !!(compat.active && state.installed.fence && fenceExpected);
        const anyActive = frameActive || fenceActive;
        const missing = (frameExpected && !state.installed.frame) || (fenceExpected && !state.installed.fence);
        if (!anyActive) {
          return { active: false, key: missing ? 'status.registration-failed' : 'status.off', params: { version } };
        }
        const failed = missing || state.registrationErrors.frame || state.registrationErrors.fence;
        return { active: true, key: failed ? 'status.degraded' : 'status.verified', params: { version } };
      }
      return {
        active: false,
        key: compat.code === 'release-changed' ? 'status.changed' : 'status.' + compat.code,
        params: { version: compat.release || 'unknown', previous: compat.previous || 'unknown', host: compat.host || 'unknown' },
      };
    }

    function Metric(props) {
      return h('div', { className: 'dpk-metric' },
        h('span', { className: 'dpk-metric-label' }, props.label),
        h('span', { className: 'dpk-metric-value' }, props.value,
          props.unit ? h('span', { className: 'dpk-metric-unit' }, props.unit) : null));
    }

    const OPTION_ROWS = [
      ['rows', 'panel.rowsLabel', 'panel.rowsHint'],
      ['blocks', 'panel.blocksLabel', 'panel.blocksHint'],
      ['fences', 'panel.fenceLabel', 'panel.fenceHint'],
      ['autoRelief', 'panel.reliefLabel', 'panel.reliefHint'],
    ];

    function OptionRow(props) {
      return h('div', { className: 'dpk-opt' },
        h('div', { className: 'dpk-opt-text' },
          h('span', { className: 'dpk-opt-label' }, props.label),
          h('span', { className: 'dpk-opt-hint' }, props.hint)),
        h('button', {
          type: 'button', className: 'dpk-switch', role: 'switch',
          'aria-checked': props.on ? 'true' : 'false',
          'aria-label': props.label, 'data-on': props.on ? '1' : '0', onClick: props.onToggle,
        }, h('span', { className: 'dpk-switch-knob' })));
    }

    function PerfPanel(props) {
      const t = props.t;
      const monitor = props.monitor;
      const runtime = props.runtime;
      const snap = React.useSyncExternalStore(monitor.subscribe, monitor.getSnapshot, monitor.getSnapshot);
      const state = React.useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
      const panelRef = React.useRef(null);
      const status = statusFor(state);
      React.useEffect(() => {
        const doc = document;
        const previous = doc.activeElement;
        monitor.setHeavy(true);
        try { if (panelRef.current) panelRef.current.focus(); } catch (error) { /* focus is best effort */ }
        const onKey = (event) => {
          if (event.key === 'Escape') { event.stopPropagation(); props.onClose(); }
        };
        const onDown = (event) => {
          const panel = panelRef.current;
          const anchor = props.anchorRef && props.anchorRef.current;
          if (panel && panel.contains(event.target)) return;
          if (anchor && anchor.contains(event.target)) return;
          props.onClose();
        };
        doc.addEventListener('keydown', onKey, true);
        doc.addEventListener('pointerdown', onDown, true);
        return () => {
          doc.removeEventListener('keydown', onKey, true);
          doc.removeEventListener('pointerdown', onDown, true);
          monitor.setHeavy(false);
          try { if (previous && typeof previous.focus === 'function') previous.focus(); } catch (error) { /* best effort */ }
        };
      }, []);

      const toggleOption = (key) => {
        runtime.setOptions({ [key]: !runtime.getState().options[key] });
        persistOptions(runtime.getState().options);
      };
      const reset = () => {
        runtime.setOptions(Object.assign({}, DEFAULTS));
        persistOptions(runtime.getState().options);
      };
      const dash = '\u2014';
      const relief = state.options.autoRelief && state.compat.active && state.installed.frame
        ? ' \u00b7 ' + t(state.relief === 'calm' ? 'panel.reliefCalm' : 'panel.reliefNormal')
        : '';
      const body = h('div', { className: 'dpk-panel', ref: panelRef, role: 'dialog', 'aria-modal': 'false', 'aria-label': t('panel.title'), tabIndex: -1 },
        h('div', { className: 'dpk-head' },
          h('span', { className: 'dpk-title' }, t('panel.title'), h('span', { className: 'dpk-version' }, 'v' + VERSION)),
          h('button', { type: 'button', className: 'dpk-icon-button', 'aria-label': t('panel.close'), onClick: props.onClose }, closeGlyph)),
        h('div', { className: 'dpk-status', 'data-active': status.active ? '1' : '0', role: 'status' }, t(status.key, status.params) + relief),
        h('div', { className: 'dpk-metrics' },
          h(Metric, { label: t('metric.fps'), value: snap.fps === null ? dash : String(snap.fps), unit: snap.fps === null ? '' : t('unit.fps') }),
          h(Metric, { label: t('metric.longTasks'), value: String(snap.longTasks) }),
          h(Metric, { label: t('metric.cls'), value: snap.cls.toFixed(3) }),
          h(Metric, { label: t('metric.heap'), value: snap.heap === null ? dash : String(snap.heap), unit: snap.heap === null ? '' : t('unit.ms') }),
          h(Metric, { label: t('metric.nodes'), value: snap.nodes ? String(snap.nodes) : dash })),
        ...OPTION_ROWS.map(([key, label, hint]) => h(OptionRow, {
          key, label: t(label), hint: t(hint), on: !!state.options[key], onToggle: () => toggleOption(key),
        })),
        h('div', { className: 'dpk-note' }, t('panel.note')),
        h('div', { className: 'dpk-footer' },
          h('button', { type: 'button', className: 'dpk-action', onClick: reset }, t('panel.reset'))));
      try {
        if (ReactDOM && typeof ReactDOM.createPortal === 'function' && document.body) {
          return ReactDOM.createPortal(body, document.body);
        }
      } catch (error) { /* render in place */ }
      return body;
    }

    function PerfPill(props) {
      const t = props.t;
      const monitor = props.monitor;
      const runtime = props.runtime;
      const snap = React.useSyncExternalStore(monitor.subscribe, monitor.getSnapshot, monitor.getSnapshot);
      const state = React.useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
      const [open, setOpen] = React.useState(false);
      const pillRef = React.useRef(null);
      const warn = snap.fps !== null && snap.fps < 30;
      const active = runtime.isActive();
      const label = t('pill.aria') + ' · ' + (active ? 'ON' : 'OFF');
      return h(React.Fragment, null,
        h('button', {
          type: 'button', ref: pillRef, className: 'dpk-pill', 'data-level': warn ? 'warn' : undefined,
          'aria-label': label, 'aria-expanded': open ? 'true' : 'false', 'aria-haspopup': 'dialog',
          onClick: () => setOpen((value) => !value),
        },
        h(GaugeIcon),
        h('span', { className: 'dpk-pill-value' }, snap.fps === null ? '\u2014' : String(snap.fps)),
        h('span', { className: 'dpk-pill-unit' }, t('unit.fps'))),
        open ? h(PerfPanel, { t, monitor, runtime, anchorRef: pillRef, onClose: () => setOpen(false) }) : null);
    }

    // ------------------------------------------------------ lightweight view ---
    // The lite view is a separate official `conversation.view` tab. It owns a
    // private view target, its own event definitions and its own DOM. It never
    // subscribes to, wraps, replaces or reads from the official Chat or
    // Trajectory targets, so the official renderers keep their own lifecycle.

    function liteClip(value, limit) {
      const text = typeof value === 'string' ? value : '';
      return text.length > limit ? text.slice(0, limit) + '\u2026' : text;
    }

    function liteRawText(content, separator) {
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      const parts = [];
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      }
      return parts.join(separator);
    }

    function liteHasReasoning(content) {
      return Array.isArray(content) && content.some((block) => (
        block && (block.type === 'reasoning' || block.type === 'thinking')
      ));
    }

    function liteErrorText(value) {
      if (!value) return '';
      if (typeof value === 'string') return value;
      if (typeof value.message === 'string' && value.message) return value.message;
      if (value.error) return liteErrorText(value.error);
      try { return JSON.stringify(value); } catch (error) { return String(value); }
    }

    function liteAssistantBase(event) {
      const data = event.data || {};
      return {
        kind: 'assistant',
        turn: typeof data.turn === 'number' ? data.turn : 0,
        step: typeof data.step === 'number' ? data.step : 0,
        seq: event.seq,
        blocks: [],
        reasoning: false,
        done: false,
        interrupted: false,
      };
    }

    function liteAppendText(blocks, index, delta) {
      if (typeof delta !== 'string' || !delta) return blocks;
      const previous = blocks[index];
      if (previous && previous.kind === 'text' && previous.truncated) return blocks;
      const base = previous && previous.kind === 'text' ? previous.text : '';
      const room = Math.max(0, LITE_TEXT_LIMIT - base.length);
      let text = base;
      let truncated = false;
      if (delta.length > room) {
        text += delta.slice(0, room) + '\u2026';
        truncated = true;
      } else {
        text += delta;
      }
      const next = blocks.slice();
      next[index] = { kind: 'text', text, truncated };
      return next;
    }

    function reduceLiteAssistant(state, event) {
      const type = event && event.type;
      const data = (event && event.data) || {};
      if (type === 'step/start') return state || liteAssistantBase(event);
      if (type === 'assistant/message') {
        const message = data.message || {};
        const content = message.content;
        const base = liteAssistantBase(event);
        const text = liteRawText(content, '\n\n');
        return {
          ...base,
          seq: state ? state.seq : event.seq,
          blocks: text.trim() ? [{ kind: 'text', text: liteClip(text, LITE_TEXT_LIMIT), truncated: text.length > LITE_TEXT_LIMIT }] : [],
          reasoning: liteHasReasoning(content),
          done: true,
          interrupted: data.interrupted === true || message.interrupted === true,
        };
      }
      let next = state || liteAssistantBase(event);
      if (type === 'step/end') {
        return next.done ? next : { ...next, done: true, interrupted: true };
      }
      if (type !== 'assistant/live-chunk') return next;
      const chunk = data.chunk;
      if (!chunk || typeof chunk.type !== 'string') return next;
      const index = Number.isInteger(chunk.index) && chunk.index >= 0 ? chunk.index : 0;
      if (chunk.type === 'block-start') {
        if (chunk.blockType === 'reasoning' || chunk.blockType === 'thinking') {
          return next.reasoning ? next : { ...next, reasoning: true };
        }
        return next;
      }
      if (chunk.type === 'reasoning-delta') {
        return next.reasoning ? next : { ...next, reasoning: true };
      }
      if (chunk.type === 'text-delta') {
        const blocks = liteAppendText(next.blocks, index, chunk.text);
        return blocks === next.blocks ? next : { ...next, blocks };
      }
      return next;
    }

    function liteAssistantData(state) {
      if (!state) return null;
      const text = state.blocks
        .filter((block) => block && block.kind === 'text' && block.text)
        .map((block) => block.text)
        .join('\n\n');
      const visible = text.trim().length > 0;
      if (state.done && !visible && !state.reasoning) return null;
      return {
        kind: 'assistant',
        seq: state.seq,
        text: visible ? text : '',
        reasoning: !!state.reasoning,
        streaming: !state.done,
        interrupted: !!state.interrupted,
      };
    }

    function liteToolBase(event) {
      const data = event.data || {};
      return {
        kind: 'tool',
        seq: event.seq,
        callId: data.callId === undefined || data.callId === null ? '' : String(data.callId),
        name: liteClip(String(data.name || ''), 80),
        status: 'running',
        preview: '',
      };
    }

    function reduceLiteTool(state, event) {
      const data = event.data || {};
      if (event.type === 'tool/call') {
        const base = state || liteToolBase(event);
        const name = liteClip(String(data.name || ''), 80);
        return name && name !== base.name ? { ...base, name } : base;
      }
      if (event.type !== 'tool/result') return state || liteToolBase(event);
      const message = data.message || {};
      const source = message.source || {};
      const callId = source.callId !== undefined && source.callId !== null
        ? String(source.callId)
        : (state ? state.callId : '');
      const base = state || { ...liteToolBase(event), callId };
      let status = message.isError ? 'error' : 'done';
      let preview = '';
      if (data.error) {
        status = 'error';
        preview = liteClip(liteErrorText(data.error), LITE_TOOL_LIMIT);
      } else {
        preview = liteClip(liteRawText(message.content, '\n'), LITE_TOOL_LIMIT);
      }
      return { ...base, callId, status, preview };
    }

    function liteToolData(state) {
      if (!state) return null;
      return {
        kind: 'tool',
        seq: state.seq,
        callId: state.callId,
        name: state.name,
        status: state.status,
        preview: state.preview,
      };
    }

    function liteNode(context, data) {
      return {
        key: context.key,
        kind: context.kind,
        id: context.id,
        target: LITE_TARGET,
        data,
      };
    }

    function createLiteView() {
      const userDefinition = {
        kind: NS + '/lite-user',
        target: LITE_TARGET,
        match(event) {
          if (!event || event.type !== 'user/message') return null;
          const data = event.data || {};
          if (!data.source || data.source.kind !== 'user') return null;
          return { id: String(event.seq), role: 'start' };
        },
        start(context, match) {
          const event = match.event;
          const data = event.data || {};
          return {
            kind: 'user',
            seq: event.seq,
            text: liteClip(liteRawText(data.content, '\n'), LITE_TEXT_LIMIT),
          };
        },
        update(context) { return context.state; },
        buildViewNode(context) {
          const state = context.state;
          if (!state) return null;
          return liteNode(context, { kind: 'user', seq: state.seq, text: state.text });
        },
      };

      const assistantDefinition = {
        kind: NS + '/lite-assistant',
        target: LITE_TARGET,
        match(event) {
          if (!event || !event.data) return null;
          if (!['step/start', 'assistant/live-chunk', 'assistant/message', 'step/end'].includes(event.type)) return null;
          if (event.data.turn === undefined || event.data.step === undefined) return null;
          return { id: String(event.data.turn) + ':' + String(event.data.step), role: 'start' };
        },
        start(context, match) {
          return reduceLiteAssistant(undefined, match.event);
        },
        update(context, match) {
          return reduceLiteAssistant(context.state, match.event);
        },
        publication(match) {
          const event = match.event;
          if (event.type !== 'assistant/live-chunk') return 'immediate';
          const chunk = event.data && event.data.chunk;
          if (!chunk) return 'none';
          if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') return 'animation-frame';
          return 'none';
        },
        buildViewNode(context) {
          const data = liteAssistantData(context.state);
          return data ? liteNode(context, data) : null;
        },
      };

      const toolDefinition = {
        kind: NS + '/lite-tool',
        target: LITE_TARGET,
        match(event) {
          if (!event || !event.data) return null;
          if (event.type === 'tool/call') {
            if (event.data.callId === undefined || event.data.callId === null) return null;
            return { id: String(event.data.callId), role: 'start' };
          }
          if (event.type === 'tool/result') {
            const message = event.data.message || {};
            const callId = message.source && message.source.callId;
            if (callId === undefined || callId === null || String(callId) === '') return null;
            return { id: String(callId), role: 'start' };
          }
          return null;
        },
        start(context, match) {
          return reduceLiteTool(undefined, match.event);
        },
        update(context, match) {
          return reduceLiteTool(context.state, match.event);
        },
        buildViewNode(context) {
          const data = liteToolData(context.state);
          return data ? liteNode(context, data) : null;
        },
      };

      const errorDefinition = {
        kind: NS + '/lite-error',
        target: LITE_TARGET,
        match(event) {
          if (!event || event.type !== 'turn/end') return null;
          const data = event.data || {};
          if (!data.reason || data.reason.kind !== 'error') return null;
          return { id: String(data.turn === undefined ? event.seq : data.turn), role: 'start' };
        },
        start(context, match) {
          const event = match.event;
          const data = event.data || {};
          return {
            kind: 'error',
            seq: event.seq,
            text: liteClip(liteErrorText(data.reason && data.reason.error), LITE_ERROR_LIMIT),
          };
        },
        update(context) { return context.state; },
        buildViewNode(context) {
          const state = context.state;
          if (!state) return null;
          return liteNode(context, { kind: 'error', seq: state.seq, text: state.text });
        },
      };

      return {
        definitions: [userDefinition, assistantDefinition, toolDefinition, errorDefinition],
        view: {
          target: LITE_TARGET,
          create: createLiteBuilder,
          isActive(snapshot) { return !!(snapshot && snapshot.rows && snapshot.rows.length); },
        },
      };
    }

    function createLiteBuilder() {
      const nodes = new Map();
      const empty = { rows: [] };
      const commit = () => {
        const sorted = Array.from(nodes.values()).sort((left, right) => {
          const delta = (left.data && left.data.seq || 0) - (right.data && right.data.seq || 0);
          return delta || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
        });
        return { rows: sorted.map((node) => ({ key: node.key, ...node.data })) };
      };
      return {
        empty,
        replace(input) {
          nodes.clear();
          const list = input && Array.isArray(input.nodes) ? input.nodes : [];
          for (const node of list) {
            if (node && node.target === LITE_TARGET && node.key) nodes.set(node.key, node);
          }
          return commit();
        },
        apply(input) {
          const list = input && Array.isArray(input.upserts) ? input.upserts : [];
          for (const node of list) {
            if (node && node.target === LITE_TARGET && node.key) nodes.set(node.key, node);
          }
          return commit();
        },
      };
    }

    const EMPTY_LITE_SNAPSHOT = Object.freeze({ rows: Object.freeze([]) });
    const EMPTY_LITE_SOURCE = Object.freeze({
      subscribe() { return () => {}; },
      getSnapshot() { return EMPTY_LITE_SNAPSHOT; },
    });

    function LiteRow(props) {
      const row = props.row;
      const t = props.t;
      if (row.kind === 'user') {
        return h('div', { className: 'dpk-lite-row dpk-lite-user' },
          h('div', { className: 'dpk-lite-head' }, t('lite.you')),
          h('div', { className: 'dpk-lite-text' }, row.text || t('lite.nonText')));
      }
      if (row.kind === 'assistant') {
        const badges = [];
        if (row.reasoning) {
          badges.push(h('span', { className: 'dpk-lite-meta', key: 'reasoning' },
            t(row.streaming ? 'lite.reasoningLive' : 'lite.reasoningDone')));
        }
        if (row.interrupted) {
          badges.push(h('span', { className: 'dpk-lite-meta', key: 'interrupted' }, t('lite.interrupted')));
        }
        const waiting = row.streaming && !row.text;
        return h('div', { className: 'dpk-lite-row dpk-lite-assistant' },
          h('div', { className: 'dpk-lite-head' }, h('span', null, t('lite.assistant')), ...badges),
          waiting
            ? h('div', { className: 'dpk-lite-muted' }, t('lite.thinking'))
            : h('div', { className: 'dpk-lite-text' }, row.text,
              row.streaming ? h('span', { className: 'dpk-lite-caret', 'aria-hidden': 'true' }, '\u258d') : null));
      }
      if (row.kind === 'tool') {
        const statusKey = row.status === 'running' ? 'lite.toolRunning' : row.status === 'error' ? 'lite.toolFailed' : 'lite.toolDone';
        return h('div', { className: 'dpk-lite-row dpk-lite-tool', 'data-status': row.status },
          h('div', { className: 'dpk-lite-head' },
            h('span', null, t('lite.tool') + (row.name ? ' \u00b7 ' + row.name : '')),
            h('span', { className: 'dpk-lite-meta' }, t(statusKey))),
          row.preview ? h('div', { className: 'dpk-lite-preview' }, row.preview) : null);
      }
      if (row.kind === 'error') {
        return h('div', { className: 'dpk-lite-row dpk-lite-error' },
          h('div', { className: 'dpk-lite-head' }, t('lite.error')),
          h('div', { className: 'dpk-lite-text' }, row.text || t('lite.error')));
      }
      return null;
    }

    function LiteConversation(props) {
      const t = props.t || translate;
      const source = props.liteSource || EMPTY_LITE_SOURCE;
      const snapshot = React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
      const runtime = props.runtime || null;
      const runtimeState = runtime
        ? React.useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState)
        : null;
      const rows = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : EMPTY_LITE_SNAPSHOT.rows;
      const listRef = React.useRef(null);
      const followRef = React.useRef(true);
      React.useEffect(() => {
        const el = listRef.current;
        if (el && followRef.current) el.scrollTop = el.scrollHeight;
      }, [rows]);
      const onScroll = (event) => {
        const el = event.currentTarget;
        followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      };
      if (runtimeState && !runtimeState.compat.active) {
        return h('div', { className: 'dpk-lite', role: 'region', 'aria-label': t('lite.region'), 'data-dpk-lite': 'inactive' },
          h('div', { className: 'dpk-lite-empty', role: 'status' }, t('lite.inactive')));
      }
      if (!props.liteSource) {
        return h('div', { className: 'dpk-lite', role: 'region', 'aria-label': t('lite.region') },
          h('div', { className: 'dpk-lite-empty', role: 'status' }, t('lite.unavailable')));
      }
      return h('div', { className: 'dpk-lite', role: 'region', 'aria-label': t('lite.region') },
        h('div', { className: 'dpk-lite-bar' },
          h('div', { className: 'dpk-lite-bar-text' },
            h('span', { className: 'dpk-lite-title' }, t('lite.title')),
            h('span', { className: 'dpk-lite-sub' }, t('lite.subtitle'))),
          h('span', { className: 'dpk-lite-count' }, t('lite.count', { count: rows.length }))),
        rows.length
          ? h('div', { className: 'dpk-lite-list', ref: listRef, role: 'log', 'aria-label': t('lite.region'), onScroll },
            rows.map((row) => h(LiteRow, { key: row.key, row, t })))
          : h('div', { className: 'dpk-lite-empty' }, t('lite.empty')));
    }

    // ------------------------------------------------------------- plugin ---
    return {
      inject: ['slots'],
      apply(ctx) {
        const runtime = createRuntime({ initialOptions: readOptions() });
        const FenceBoundary = createFenceBoundary(runtime, React);
        const FrameBoundary = createFrameBoundary(runtime, React);
        const monitor = createMonitor();
        const relief = createReliefController(runtime, monitor);

        let t = translate;
        try {
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined;
          if (locale && typeof locale.bind === 'function' && typeof locale.register === 'function') {
            ctx.effect(() => locale.register(NS, { zh: TEXT.zh, en: TEXT.en }), 'dsh-perf-kit locale');
            const bound = locale.bind(NS);
            if (typeof bound === 'function' && bound('panel.title') && bound('panel.title') !== 'panel.title') {
              t = (key, params) => bound(key, params);
            }
          }
        } catch (error) {
          t = translate;
        }

        ctx.effect(() => insertStyles(), 'dsh-perf-kit styles');
        ctx.effect(() => () => relief.stop(), 'dsh-perf-kit relief');
        try {
          monitor.start();
          ctx.effect(() => () => monitor.stop(), 'dsh-perf-kit monitor');
        } catch (error) {
          warn('could not start the sampling loop', error);
        }

        // Read the official module-loader release and subscribe to host
        // mismatches. No version means no optimisation.
        let modules = null;
        try {
          modules = typeof ctx.get === 'function' ? ctx.get('modules') : null;
        } catch (error) {
          modules = null;
        }
        const readChange = () => {
          try {
            const entry = modules && modules.entries && modules.entries.releaseChange;
            return entry && typeof entry.getSnapshot === 'function' ? entry.getSnapshot() : undefined;
          } catch (error) {
            return { previous: null, host: null, unreadable: true };
          }
        };
        // Once this page has observed a host/page mismatch, stay disabled for
        // the rest of its lifetime. The official loader clears releaseChange
        // when the user dismisses its reload prompt; that dismissal is not a
        // compatibility proof for the newer host. Only a page reload re-evaluates.
        let mismatchSeen = null;
        const refreshCompatibility = () => {
          let release = null;
          try { release = modules && modules.manifest ? modules.manifest.release : null; } catch (error) { release = null; }
          const observed = readChange();
          if (observed) mismatchSeen = observed;
          runtime.setCompatibility(evaluateCompatibility({ release, change: mismatchSeen || undefined }));
        };
        refreshCompatibility();
        try {
          const entry = modules && modules.entries && modules.entries.releaseChange;
          if (entry && typeof entry.subscribe === 'function') {
            ctx.effect(() => entry.subscribe(() => { refreshCompatibility(); }), 'dsh-perf-kit release watcher');
          }
        } catch (error) {
          warn('could not watch the host release', error);
        }

        // Register HOCs only when the release was verified at apply time. Each
        // is independent: one failed official slot must not take down the
        // other optimisations or the dock pill.
        if (runtime.getState().compat.active) {
          try {
            ctx.slots.inject(FRAME_SLOT, () => ctx.slots.register({
              name: FRAME_SLOT,
              id: NS + '/frame',
              order: -100,
            }, FrameBoundary));
            runtime.setInstalled('frame', true);
          } catch (error) {
            warn('could not register the official frame boundary; row/block/relief features stay off', error);
            runtime.setRegistrationError('frame', true);
          }
          try {
            ctx.slots.inject(FENCE_SLOT, () => ctx.slots.register({
              name: FENCE_SLOT,
              id: NS + '/fence',
              order: -100,
            }, FenceBoundary));
            runtime.setInstalled('fence', true);
          } catch (error) {
            warn('could not register the official fence boundary; fence feature stays off', error);
            runtime.setRegistrationError('fence', true);
          }
        }

        // Opt-in lightweight view. It is a separate official view target and
        // is offered only on the same verified release gate as the HOCs. Its
        // registration is independent: failure here never disables chat
        // deferral, and uninstalling disposes every registry contribution.
        if (runtime.getState().compat.active) {
          try {
            const conversation = typeof ctx.get === 'function' ? ctx.get('uiConversation') : null;
            if (conversation
              && conversation.events && typeof conversation.events.register === 'function'
              && conversation.views && typeof conversation.views.register === 'function'
              && typeof conversation.binding === 'function') {
              const lite = createLiteView();
              ctx.effect(() => {
                const disposers = [];
                try {
                  for (const definition of lite.definitions) {
                    disposers.push(conversation.events.register(definition));
                  }
                  disposers.push(conversation.views.register(lite.view));
                } catch (error) {
                  for (const dispose of disposers.reverse()) {
                    try { dispose(); } catch (ignored) { /* best-effort rollback */ }
                  }
                  throw error;
                }
                return () => {
                  for (const dispose of disposers.reverse()) {
                    try { dispose(); } catch (ignored) { /* already disposed */ }
                  }
                };
              }, 'dsh-perf-kit lite target');
              ctx.slots.inject(VIEW_SLOT, () => ctx.slots.register({
                name: VIEW_SLOT,
                id: NS + '/lite',
                order: -100,
                label: () => t('lite.tab'),
                inject: (sessionId) => {
                  let liteSource = null;
                  try {
                    liteSource = conversation.binding(sessionId).target(LITE_TARGET);
                  } catch (error) {
                    warn('could not bind the lightweight view to this session', error);
                  }
                  return { liteSource, t, runtime };
                },
              }, LiteConversation));
            }
          } catch (error) {
            warn('could not register the lightweight view; official views stay untouched', error);
          }
        }

        try {
          ctx.slots.inject(DOCK_SLOT, () => ctx.slots.register({
            name: DOCK_SLOT,
            id: 'perf-kit',
            order: 2,
            inject: () => ({ t, monitor, runtime }),
          }, PerfPill));
        } catch (error) {
          warn('could not register the dock pill', error);
        }
      },
      ...(typeof window !== 'undefined' && window.__DSH_PERF_TESTING__ === true
        ? { __testing: {
          VERSION, VERIFIED_RELEASES, DEFAULTS, OPTIONS_KEY, LEGACY_OPTIONS_KEY, FENCE_SLOT, FRAME_SLOT,
          VIEW_SLOT, LITE_TARGET, LITE_TEXT_LIMIT, LITE_TOOL_LIMIT, LITE_ERROR_LIMIT,
          ROW_ESTIMATE, LOW_FPS, RECOVER_FPS, LOW_WINDOWS, RECOVER_WINDOWS, WARMUP_SAMPLES, CSS,
          evaluateCompatibility, createRuntime, createFenceBoundary, createFrameBoundary, createMonitor,
          createReliefController, normalizeOptions, readOptions, persistOptions, statusFor,
          createLiteView, createLiteBuilder, reduceLiteAssistant, liteAssistantData, reduceLiteTool,
          LiteConversation, LiteRow,
        } }
        : {}),
    };
  },
});
