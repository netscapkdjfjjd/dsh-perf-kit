// Focused tests for the version-gated, official-API-only client.
// Run with Node 22+: node dev/smoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const RELIEF_PREFIX = '.dpk-frame[data-dpk-relief="calm"]';
let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('ok', name);
}

function makeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
    dump() { return Object.fromEntries(data); },
  };
}

function makeReact() {
  const Fragment = Symbol('Fragment');
  return {
    Fragment,
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } };
    },
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot(); },
    useRef(value) { return { current: value }; },
    useState(value) { return [value, () => {}]; },
    useEffect() {},
  };
}

function loadClient({ storage = makeStorage(), reactDom = null } = {}) {
  const React = makeReact();
  let exported = null;
  const window = {
    __DSH_PERF_TESTING__: true,
    localStorage: storage,
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 2; },
    clearInterval() {},
    requestAnimationFrame() { return 3; },
    cancelAnimationFrame() {},
  };
  const document = {
    getElementById() { return null; },
    createElement() { return { id: '', textContent: '', parentNode: null }; },
    head: { appendChild(node) { node.parentNode = this; } },
    documentElement: { appendChild() {} },
    getElementsByTagName() { return { length: 0 }; },
  };
  const sandbox = {
    window, document, console,
    navigator: { language: 'zh-CN' },
    performance: { now: () => 0, memory: null },
  };
  sandbox.globalThis = sandbox;
  window.__ModuleLoader__ = { load(def) {
    assert.equal(def.id, 'dsh-perf-kit');
    exported = def.factory((name) => {
      if (name === 'react') return React;
      if (name === 'react-dom') return reactDom;
      throw new Error('unexpected require ' + name);
    });
  } };
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  return { exported, React, window, document, storage };
}

const loaded = loadClient();
const api = loaded.exported.__testing;
const VERIFIED = { version: '0.3.0-rc.4' };
const NEWER = { version: '0.3.1' };

test('package and client versions agree at 0.9.0', () => {
  assert.equal(api.VERSION, pkg.version);
  assert.equal(api.VERSION, '0.9.0');
  assert.deepEqual({ ...api.DEFAULTS }, { rows: true, blocks: true, fences: true, autoRelief: true });
});

test('optimisation CSS is attribute-owned, host-scoped and inert while idle', () => {
  const css = api.CSS;
  assert.match(css, /\.dpk-frame,\.dpk-fence\{display:contents\}/);
  assert.match(css, /\.dpk-frame\[data-dpk-active="1"\]\{--dpk-row-estimate:480px\}/);
  assert.equal(/\.dpk-(?:frame|fence)\{[^}]*display:(?!contents)/.test(css), false, 'wrappers must never create a layout box');
  assert.ok(css.includes('.dpk-frame[data-dpk-active="1"][data-dpk-rows="1"] [data-chat-flow] > [data-slot="conversation.chat.flow"] > [data-chat-flow-key]:not(:nth-last-child(-n+3)){content-visibility:auto;contain-intrinsic-block-size:auto var(--dpk-row-estimate,480px)}'));
  assert.equal(css.includes('[data-chat-flow] [data-chat-flow]'), false, 'nested rows must stay untouched after the 0.8.0 rollback');
  assert.ok(css.includes('.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"] [data-chat-flow-key] [class*="markdown"] > :is(p,pre,table,blockquote,ul,ol,h1,h2,h3,h4,h5,h6,figure,dl,details){content-visibility:auto;contain-intrinsic-block-size:auto 40px}'));
  assert.ok(css.includes('.dpk-frame[data-dpk-active="1"][data-dpk-blocks="1"] [data-chat-flow-key] [class*="markdown"] :is(ul,ol) > li{content-visibility:auto;contain-intrinsic-block-size:auto 28px}'));
  assert.ok(css.includes('.dpk-fence[data-dpk-active="1"]{content-visibility:auto;contain-intrinsic-block-size:auto 160px;overflow-clip-margin:8px}'));
  for (const forbidden of ['data-dsh-perf', 'dshwv', 'we-pmx', 'wallpaper', 'video', 'backdrop-filter', '[data-pmx']) {
    assert.equal(css.includes(forbidden), false, 'CSS must not contain ' + forbidden);
  }
});

test('motion relief exists only under the calm attribute and preserves live cues', () => {
  const lines = api.CSS.split('\n');
  const relief = lines.filter((line) => line.startsWith(RELIEF_PREFIX));
  const base = lines.filter((line) => !line.startsWith(RELIEF_PREFIX)).join('\n');
  assert.equal(relief.length, 3, 'element, ::before and ::after relief rules');
  for (const line of relief) {
    assert.ok(line.includes(':not(:is(progress, progress *, [role="progressbar"]'));
    assert.ok(line.includes('[aria-busy="true"]'));
    assert.ok(line.includes('[data-dpk-keep-motion]'));
    assert.ok(line.includes('[class*="spinner" i]'));
    assert.ok(line.includes('[class*="loading" i]'));
    assert.ok(line.includes('[class*="_running" i]'));
    assert.ok(line.includes('animation-play-state:paused!important;transition:none!important}'));
  }
  assert.equal(base.includes('!important'), false, 'base UI/optimisation CSS has no !important');
  assert.equal(base.includes('animation-play-state'), false);
  assert.equal(base.includes(':root'), false);
  assert.equal(base.includes('transition:'), false);
});

test('client source has no host-node mutation or media control', () => {
  for (const forbidden of ['querySelector', 'getElementsByClassName', 'getAnimations', '.pause(', '.play(', 'setAttribute', 'removeAttribute', 'data-dsh-perf', 'dshwv', 'we-pmx', 'data-pmx', 'WAAPI']) {
    assert.equal(source.includes(forbidden), false, 'source must not contain ' + forbidden);
  }
  assert.equal((source.match(/getElementsByTagName/g) || []).length, 1, 'only the DOM node count metric reads host nodes');
  assert.equal(source.includes("getElementsByTagName('*').length"), true);
});

test('compatibility accepts only the verified release', () => {
  assert.equal(api.VERIFIED_RELEASES.includes('0.3.0-rc.4'), true);
  assert.deepEqual(
    { ...api.evaluateCompatibility({ release: VERIFIED }), verified: undefined },
    { active: true, code: 'verified', release: '0.3.0-rc.4', verified: undefined });
  assert.equal(api.evaluateCompatibility({ release: { version: '0.3.0' } }).code, 'unverified');
  assert.equal(api.evaluateCompatibility({ release: { version: '0.3.0' } }).active, false);
  assert.equal(api.evaluateCompatibility({ release: { version: '' } }).code, 'unavailable');
  assert.equal(api.evaluateCompatibility({}).code, 'unavailable');
  assert.equal(api.evaluateCompatibility(null).active, false);
});

test('a host/page release change wins over the boot release', () => {
  const result = api.evaluateCompatibility({
    release: VERIFIED,
    change: { previous: VERIFIED, host: NEWER },
  });
  assert.equal(result.active, false);
  assert.equal(result.code, 'release-changed');
  assert.equal(result.previous, '0.3.0-rc.4');
  assert.equal(result.host, '0.3.1');
  const unknown = api.evaluateCompatibility({ release: VERIFIED, change: {} });
  assert.equal(unknown.code, 'release-changed');
  assert.equal(unknown.active, false);
});

test('runtime is fail-closed, independent per feature, and resets relief on downgrade', () => {
  const runtime = api.createRuntime({ initialOptions: { rows: true, blocks: true, fences: true, autoRelief: true } });
  let changes = 0;
  const off = runtime.subscribe(() => { changes += 1; });
  assert.equal(runtime.getState().compat.code, 'unavailable');
  assert.equal(runtime.isActive(), false, 'unavailable before the loader is read');
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED }));
  assert.equal(runtime.isActive(), false, 'no HOC installed yet');
  runtime.setInstalled('frame', true);
  assert.equal(runtime.isFrameActive(), true);
  assert.equal(runtime.isFenceActive(), false);
  runtime.setInstalled('fence', true);
  assert.equal(runtime.isActive(), true);
  runtime.setOptions({ rows: false, blocks: false, autoRelief: false });
  assert.equal(runtime.isFrameActive(), false);
  assert.equal(runtime.isActive(), true, 'fence feature survives frame switches');
  runtime.setOptions({ fences: false });
  assert.equal(runtime.isActive(), false);
  runtime.setOptions({ fences: true });
  assert.equal(runtime.isActive(), true);
  runtime.setOptions({ fences: 'no' });
  assert.equal(runtime.getState().options.fences, true, 'invalid values are ignored');
  runtime.setRelief('calm');
  assert.equal(runtime.getState().relief, 'calm');
  runtime.setOptions({ autoRelief: true });
  runtime.setRelief('calm');
  runtime.setOptions({ autoRelief: false });
  assert.equal(runtime.getState().relief, 'normal', 'turning relief off clears calm immediately');
  runtime.setOptions({ rows: true, autoRelief: true });
  runtime.setRelief('calm');
  runtime.setCompatibility(api.evaluateCompatibility({ release: NEWER }));
  assert.equal(runtime.isActive(), false);
  assert.equal(runtime.getState().relief, 'normal', 'downgrade clears calm immediately');
  runtime.setOptions({ fences: false });
  runtime.setOptions({ fences: true });
  assert.equal(runtime.isActive(), false, 'newer release stays off even when enabled');
  assert.ok(changes >= 10);
  off();
});

test('status reports verified, partial, off and downgraded states honestly', () => {
  const runtime = api.createRuntime({ initialOptions: { ...api.DEFAULTS } });
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED }));
  assert.equal(api.statusFor(runtime.getState()).key, 'status.registration-failed');
  assert.equal(api.statusFor(runtime.getState()).active, false);
  runtime.setInstalled('frame', true);
  assert.equal(api.statusFor(runtime.getState()).key, 'status.degraded', 'fence still pending');
  runtime.setInstalled('fence', true);
  assert.equal(api.statusFor(runtime.getState()).key, 'status.verified');
  runtime.setRegistrationError('fence', true);
  assert.equal(api.statusFor(runtime.getState()).key, 'status.degraded');
  runtime.setRegistrationError('fence', false);
  runtime.setOptions({ rows: false, blocks: false, fences: false, autoRelief: false });
  assert.equal(api.statusFor(runtime.getState()).key, 'status.off');
  runtime.setOptions({ fences: true });
  assert.equal(api.statusFor(runtime.getState()).key, 'status.verified');
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED, change: { previous: VERIFIED, host: NEWER } }));
  assert.equal(api.statusFor(runtime.getState()).key, 'status.changed');
  assert.equal(api.statusFor(runtime.getState()).active, false);
});

test('HOCs wrap slot children in place, go idle with display:contents, and never clone them', () => {
  const runtime = api.createRuntime({ initialOptions: { ...api.DEFAULTS } });
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED }));
  runtime.setInstalled('frame', true);
  runtime.setInstalled('fence', true);
  const Fence = api.createFenceBoundary(runtime, loaded.React);
  const Frame = api.createFrameBoundary(runtime, loaded.React);
  const original = { type: 'pre', props: { children: 'const a = 1;' } };
  const frozen = JSON.stringify(original);

  const fence = Fence({ children: original });
  assert.equal(fence.type, 'div');
  assert.equal(fence.props.className, 'dpk-fence');
  assert.equal(fence.props['data-dpk-active'], '1');
  assert.equal(fence.props.children, original);

  const frame = Frame({ children: original });
  assert.equal(frame.type, 'div');
  assert.equal(frame.props.className, 'dpk-frame');
  assert.equal(frame.props['data-dpk-active'], '1');
  assert.equal(frame.props['data-dpk-rows'], '1');
  assert.equal(frame.props['data-dpk-blocks'], '1');
  assert.equal(frame.props['data-dpk-relief'], 'normal');
  assert.equal(frame.props.children, original);

  runtime.setRelief('calm');
  assert.equal(Frame({ children: original }).props['data-dpk-relief'], 'calm');
  runtime.setOptions({ rows: false });
  assert.equal('data-dpk-rows' in Frame({ children: original }).props, false);
  assert.equal(Frame({ children: original }).props['data-dpk-blocks'], '1');
  runtime.setOptions({ fences: false });
  const idleFence = Fence({ children: original });
  assert.equal(idleFence.type, 'div');
  assert.equal(idleFence.props.className, 'dpk-fence');
  assert.equal(idleFence.props['data-dpk-idle'], '1');
  assert.equal('data-dpk-active' in idleFence.props, false);
  assert.equal(idleFence.props.children, original);

  runtime.setOptions({ blocks: false, autoRelief: false });
  const idleFrame = Frame({ children: original });
  assert.equal(idleFrame.type, 'div');
  assert.equal(idleFrame.props.className, 'dpk-frame');
  assert.equal(idleFrame.props['data-dpk-idle'], '1');
  assert.equal('data-dpk-active' in idleFrame.props, false);
  assert.equal(idleFrame.props.children, original);

  runtime.setOptions({ rows: true, blocks: true, fences: true, autoRelief: true });
  assert.equal(Frame({ children: original }).props['data-dpk-active'], '1');
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED, change: { previous: VERIFIED, host: NEWER } }));
  assert.equal(Frame({ children: original }).props['data-dpk-idle'], '1');
  assert.equal(Fence({ children: original }).props['data-dpk-idle'], '1');
  assert.equal(Frame({}).props.children, null);
  assert.equal(JSON.stringify(original), frozen, 'child is never cloned or mutated');
});

test('relief controller requires warmup, sustained low FPS, and sustained recovery', () => {
  const runtime = api.createRuntime({ initialOptions: { ...api.DEFAULTS } });
  runtime.setCompatibility(api.evaluateCompatibility({ release: VERIFIED }));
  runtime.setInstalled('frame', true);
  let snapshot = { fps: null, fpsSample: 0 };
  const listeners = new Set();
  const monitor = {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(fps) {
      snapshot = { fps, fpsSample: snapshot.fpsSample + 1 };
      for (const fn of Array.from(listeners)) fn();
    },
  };
  const relief = api.createReliefController(runtime, monitor);
  const emit = (fps, count = 1) => { for (let i = 0; i < count; i += 1) monitor.emit(fps); };
  emit(30, 3);
  assert.equal(runtime.getState().relief, 'normal', 'warmup samples do not trigger');
  emit(30, 1);
  assert.equal(runtime.getState().relief, 'normal', 'one low window is not sustained');
  emit(60, 1);
  emit(30, 1);
  assert.equal(runtime.getState().relief, 'normal', 'a good window resets the low streak');
  emit(30, 1);
  assert.equal(runtime.getState().relief, 'calm', 'two consecutive low windows trigger calm');
  emit(60, 3);
  assert.equal(runtime.getState().relief, 'calm', 'recovery is hysteretic');
  emit(50, 2);
  assert.equal(runtime.getState().relief, 'calm', '50 FPS is below the recovery threshold');
  emit(60, 4);
  assert.equal(runtime.getState().relief, 'normal', 'four consecutive good windows recover');
  emit(30, 2);
  assert.equal(runtime.getState().relief, 'calm');
  runtime.setOptions({ autoRelief: false });
  emit(10, 2);
  assert.equal(runtime.getState().relief, 'normal');
  runtime.setOptions({ autoRelief: true });
  emit(30, 4);
  assert.equal(runtime.getState().relief, 'normal', 're-enabling starts with a fresh warmup');
  emit(30, 2);
  assert.equal(runtime.getState().relief, 'calm');
  relief.stop();
  emit(60, 10);
  assert.equal(runtime.getState().relief, 'calm', 'stopped controller no longer reacts');
});

test('options storage is scoped to v3, migrates the v2 switch and tolerates corruption', () => {
  const storage = makeStorage({ 'dsh-perf-kit.options.v3': '{broken' });
  const first = loadClient({ storage }).exported.__testing;
  assert.deepEqual({ ...first.readOptions() }, { rows: true, blocks: true, fences: true, autoRelief: true });
  first.persistOptions({ rows: false, blocks: true, fences: false, autoRelief: true, strict: true, estimate: 999 });
  assert.deepEqual(JSON.parse(storage.getItem('dsh-perf-kit.options.v3')), { rows: false, blocks: true, fences: false, autoRelief: true });
  assert.deepEqual({ ...first.readOptions() }, { rows: false, blocks: true, fences: false, autoRelief: true });

  const legacyStorage = makeStorage({ 'dsh-perf-kit.options.v2': JSON.stringify({ fences: false }) });
  const migrated = loadClient({ storage: legacyStorage }).exported.__testing;
  assert.deepEqual({ ...migrated.readOptions() }, { rows: true, blocks: true, fences: false, autoRelief: true });
  migrated.persistOptions(migrated.readOptions());
  assert.equal(legacyStorage.getItem('dsh-perf-kit.options.v2'), null);
  assert.equal(legacyStorage.getItem('dsh-perf-kit.options.v3') !== null, true);

  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  const second = loadClient({ storage: throwing }).exported.__testing;
  assert.deepEqual({ ...second.readOptions() }, { rows: true, blocks: true, fences: true, autoRelief: true });
  assert.doesNotThrow(() => second.persistOptions({ fences: false }));
});

function makeModules(version) {
  let snapshot;
  const listeners = new Set();
  return {
    manifest: version === undefined ? {} : { release: { version } },
    entries: {
      releaseChange: {
        getSnapshot() { return snapshot; },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      },
    },
    change(next) { snapshot = next; for (const fn of Array.from(listeners)) fn(); },
    listenerCount() { return listeners.size; },
  };
}

function applyPlugin(env, { version = '0.3.0-rc.4', modules, failFrame = false, failFence = false, conversation = null } = {}) {
  const registrations = [];
  const disposers = [];
  const styles = [];
  env.document.getElementById = (id) => styles.find((node) => node.id === id && node.parentNode) || null;
  env.document.createElement = () => ({ id: '', textContent: '', parentNode: null });
  env.document.head.appendChild = (node) => { node.parentNode = env.document.head; styles.push(node); };
  env.document.head.removeChild = (node) => { node.parentNode = null; };
  const mods = modules === undefined ? makeModules(version) : modules;
  const ctx = {
    get(name) {
      if (name === 'modules') return mods;
      if (name === 'uiConversation') return conversation;
      return undefined;
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose; },
    slots: {
      inject(name, fn) {
        if ((failFrame && name === api.FRAME_SLOT) || (failFence && name === api.FENCE_SLOT)) throw new Error('slot unavailable');
        return fn();
      },
      register(spec, component) { registrations.push({ ...spec, component }); return () => {}; },
    },
  };
  env.exported.apply(ctx);
  const frame = registrations.find((item) => item.name === api.FRAME_SLOT);
  const fence = registrations.find((item) => item.name === api.FENCE_SLOT);
  const dock = registrations.find((item) => item.name === 'conversation.composer.dock');
  const view = registrations.find((item) => item.name === api.VIEW_SLOT);
  return {
    registrations, styles, mods, frame, fence, dock, view,
    runtime: dock && dock.inject().runtime,
    dispose() { while (disposers.length) disposers.pop()(); },
  };
}

test('verified release registers both official HOCs and dock diagnostics', () => {
  const env = loadClient();
  const run = applyPlugin(env);
  assert.equal(run.frame.id, 'dsh-perf-kit/frame');
  assert.equal(run.frame.order, -100);
  assert.equal(typeof run.frame.component, 'function');
  assert.equal(run.fence.id, 'dsh-perf-kit/fence');
  assert.equal(run.fence.order, -100);
  assert.equal(typeof run.fence.component, 'function');
  assert.equal(run.runtime.isActive(), true);
  assert.equal(run.styles.length, 1);
  const child = { type: 'code', props: {} };
  assert.equal(run.frame.component({ children: child }).props['data-dpk-active'], '1');
  assert.equal(run.fence.component({ children: child }).props['data-dpk-active'], '1');
  // Simulate a live host/page mismatch: both HOCs become layout-free idle
  // wrappers without replacing or remounting their children.
  run.mods.change({ previous: VERIFIED, host: { version: '0.3.0' } });
  assert.equal(run.runtime.getState().compat.code, 'release-changed');
  assert.equal(run.runtime.isActive(), false);
  const idleFrame = run.frame.component({ children: child });
  const idleFence = run.fence.component({ children: child });
  assert.equal(idleFrame.props['data-dpk-idle'], '1');
  assert.equal(idleFrame.props.children, child);
  assert.equal(idleFence.props['data-dpk-idle'], '1');
  assert.equal(idleFence.props.children, child);
  // The official loader clears releaseChange when its prompt is dismissed.
  // That is not proof of compatibility: the mismatch stays latched on this page.
  run.mods.change(undefined);
  assert.equal(run.runtime.getState().compat.code, 'release-changed');
  assert.equal(run.runtime.isActive(), false);
  assert.equal(run.frame.component({ children: child }).props['data-dpk-idle'], '1');
  run.dispose();
  assert.equal(run.styles[0].parentNode, null, 'stylesheet is removed by ctx.effect teardown');
  assert.equal(run.mods.listenerCount(), 0, 'release watcher is removed');
});

test('unverified release registers no optimisation HOC at all', () => {
  const env = loadClient();
  const run = applyPlugin(env, { version: '0.3.0' });
  assert.equal(run.frame, undefined);
  assert.equal(run.fence, undefined);
  assert.ok(run.dock, 'diagnostics remain available');
  assert.equal(run.runtime.isActive(), false);
  assert.equal(run.runtime.getState().compat.code, 'unverified');
  run.dispose();
});

test('missing module-loader release fails closed without breaking the pill', () => {
  const env = loadClient();
  const run = applyPlugin(env, { modules: null });
  assert.equal(run.frame, undefined);
  assert.equal(run.fence, undefined);
  assert.ok(run.dock);
  assert.equal(run.runtime.getState().compat.code, 'unavailable');
  run.dispose();
});

test('one failed official slot leaves the other optimisation running; both failing stays off', () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const env = loadClient();
    const noFrame = applyPlugin(env, { failFrame: true });
    assert.equal(noFrame.frame, undefined);
    assert.ok(noFrame.fence);
    assert.equal(noFrame.runtime.isFrameActive(), false);
    assert.equal(noFrame.runtime.isFenceActive(), true);
    assert.equal(noFrame.runtime.isActive(), true);
    assert.equal(api.statusFor(noFrame.runtime.getState()).key, 'status.degraded');
    assert.ok(noFrame.dock);
    noFrame.dispose();

    const noFence = applyPlugin(env, { failFence: true });
    assert.ok(noFence.frame);
    assert.equal(noFence.fence, undefined);
    assert.equal(noFence.runtime.isFrameActive(), true);
    assert.equal(noFence.runtime.isFenceActive(), false);
    assert.equal(noFence.runtime.isActive(), true);
    assert.equal(api.statusFor(noFence.runtime.getState()).key, 'status.degraded');
    assert.ok(noFence.dock);
    noFence.dispose();

    const none = applyPlugin(env, { failFrame: true, failFence: true });
    assert.equal(none.frame, undefined);
    assert.equal(none.fence, undefined);
    assert.equal(none.runtime.isActive(), false);
    assert.equal(api.statusFor(none.runtime.getState()).key, 'status.registration-failed');
    assert.ok(none.dock);
    none.dispose();
  } finally {
    console.warn = originalWarn;
  }
});

function makeConversation({ failKind = null, failView = false } = {}) {
  const eventMap = new Map();
  const viewMap = new Map();
  const targets = new Map();
  const bindings = [];
  const events = {
    register(definition) {
      if (definition.kind === failKind) throw new Error('event registration failed');
      if (eventMap.has(definition.kind)) throw new Error('duplicate kind');
      eventMap.set(definition.kind, definition);
      return () => { if (eventMap.get(definition.kind) === definition) eventMap.delete(definition.kind); };
    },
  };
  const views = {
    register(definition) {
      if (failView) throw new Error('view registration failed');
      if (viewMap.has(definition.target)) throw new Error('duplicate target');
      viewMap.set(definition.target, definition);
      return () => { if (viewMap.get(definition.target) === definition) viewMap.delete(definition.target); };
    },
  };
  return {
    events,
    views,
    binding(sessionId) {
      bindings.push(sessionId);
      return {
        target(target) {
          let snapshot = { rows: [] };
          const source = {
            target,
            getSnapshot() { return snapshot; },
            subscribe() { return () => {}; },
            setSnapshot(next) { snapshot = next; },
          };
          targets.set(target, source);
          return source;
        },
      };
    },
    eventMap, viewMap, targets, bindings,
  };
}

function runLiteDefinition(definition, events) {
  let state;
  let started = false;
  let startMatch;
  for (const event of events) {
    const match = definition.match(event);
    if (!match) continue;
    if (!started) {
      started = true;
      startMatch = match;
      state = definition.start({}, { event, role: match.role });
    } else {
      state = definition.update({ state }, { event, role: match.role });
    }
  }
  if (!started) return null;
  const context = { key: definition.kind + ':' + startMatch.id, kind: definition.kind, id: startMatch.id, state };
  return { state, node: definition.buildViewNode(context) };
}

function renderedText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join('');
  if (typeof node.type === 'function') return renderedText(node.type(node.props));
  return renderedText(node.props && node.props.children);
}

test('lite view owns a separate target, plain-text projections and bounded snapshots', () => {
  const lite = api.createLiteView();
  assert.equal(lite.view.target, api.LITE_TARGET);
  assert.equal(lite.definitions.length, 4);
  assert.equal(lite.definitions.every((definition) => definition.target === api.LITE_TARGET), true);
  const [user, assistant, tool, error] = lite.definitions;

  const userEvent = {
    type: 'user/message', seq: 1,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }, { type: 'reasoning', text: 'must not appear' }] },
  };
  assert.equal(user.match({ type: 'user/message', seq: 0, data: { source: { kind: 'assistant' }, content: [] } }), null);
  const userResult = runLiteDefinition(user, [userEvent]);
  assert.equal(userResult.node.key, user.kind + ':1');
  assert.equal(userResult.node.kind, user.kind);
  assert.equal(userResult.node.id, '1');
  assert.equal(userResult.node.target, api.LITE_TARGET);
  assert.deepEqual({ ...userResult.node.data }, { kind: 'user', seq: 1, text: '你好' });

  const turn = { turn: 1, step: 1 };
  const start = { type: 'step/start', seq: 2, data: turn };
  const delta = (seq, text) => ({ type: 'assistant/live-chunk', seq, data: { ...turn, chunk: { type: 'text-delta', index: 0, text } } });
  const reasoning = { type: 'assistant/live-chunk', seq: 4, data: { ...turn, chunk: { type: 'reasoning-delta', index: 1, text: 'private chain of thought' } } };
  const partial = runLiteDefinition(assistant, [start, delta(3, 'Hel'), delta(4, 'lo'), reasoning]);
  assert.equal(partial.node.data.streaming, true);
  assert.equal(partial.node.data.text, 'Hello');
  assert.equal(partial.node.data.reasoning, true);
  assert.equal(assistant.publication({ event: delta(5, 'x') }), 'animation-frame');
  assert.equal(assistant.publication({ event: reasoning }), 'animation-frame');
  assert.equal(assistant.publication({ event: { type: 'assistant/live-chunk', data: { chunk: { type: 'finish' } } } }), 'none');
  const interrupted = runLiteDefinition(assistant, [start, delta(3, 'Hel'), { type: 'step/end', seq: 5, data: turn }]);
  assert.equal(interrupted.node.data.streaming, false);
  assert.equal(interrupted.node.data.interrupted, true);
  assert.equal(interrupted.node.data.text, 'Hel');

  const finalEvent = {
    type: 'assistant/message', seq: 6,
    data: { ...turn, message: { content: [{ type: 'reasoning', text: 'hidden reasoning body' }, { type: 'text', text: 'Final answer' }] } },
  };
  const completed = runLiteDefinition(assistant, [start, delta(3, 'partial'), finalEvent, { type: 'step/end', seq: 7, data: turn }]);
  assert.equal(completed.node.data.text, 'Final answer');
  assert.equal(completed.node.data.streaming, false);
  assert.equal(completed.node.data.interrupted, false);
  assert.equal(completed.node.data.reasoning, true);
  assert.equal(JSON.stringify(completed.state).includes('hidden reasoning body'), false, 'reasoning bodies are never retained');
  assert.equal(JSON.stringify(completed.state).includes('partial'), false, 'the final message replaces streamed text');
  assert.equal(runLiteDefinition(assistant, [finalEvent]).node.data.text, 'Final answer', 'a loaded window without step/start still projects');
  assert.equal(runLiteDefinition(assistant, [{ type: 'step/end', seq: 8, data: turn }]).node, null, 'tool-only or empty steps create no assistant row');

  const huge = 'z'.repeat(api.LITE_TEXT_LIMIT + 50);
  const truncated = runLiteDefinition(assistant, [{ type: 'assistant/message', seq: 9, data: { ...turn, message: { content: [{ type: 'text', text: huge }] } } }]);
  assert.equal(truncated.node.data.text.length, api.LITE_TEXT_LIMIT + 1);
  assert.equal(truncated.node.data.text.endsWith('\u2026'), true);

  const call = { type: 'tool/call', seq: 10, data: { callId: 'call-1', name: 'shell', arguments: { secret: 'not retained' } } };
  const running = runLiteDefinition(tool, [call]);
  assert.equal(running.node.data.name, 'shell');
  assert.equal(running.node.data.status, 'running');
  assert.equal(JSON.stringify(running.state).includes('not retained'), false, 'tool arguments are never retained');
  const result = {
    type: 'tool/result', seq: 11,
    data: { message: { source: { callId: 'call-1' }, content: [{ type: 'text', text: 'o'.repeat(api.LITE_TOOL_LIMIT + 30) }] } },
  };
  const done = runLiteDefinition(tool, [call, result]);
  assert.equal(done.node.data.status, 'done');
  assert.equal(done.node.data.preview.length, api.LITE_TOOL_LIMIT + 1);
  assert.equal(done.node.data.preview.endsWith('\u2026'), true);
  const failed = runLiteDefinition(tool, [call, { type: 'tool/result', seq: 12, data: { message: { source: { callId: 'call-1' }, isError: true, content: [{ type: 'text', text: 'exit 1' }] } } }]);
  assert.equal(failed.node.data.status, 'error');
  assert.equal(failed.node.data.preview, 'exit 1');
  const late = runLiteDefinition(tool, [result]);
  assert.equal(late.node.data.name, '');
  assert.equal(late.node.data.status, 'done');
  assert.equal(tool.match({ type: 'tool/result', seq: 0, data: { message: { content: [] } } }), null);

  const runError = runLiteDefinition(error, [{ type: 'turn/end', seq: 20, data: { turn: 2, reason: { kind: 'error', error: { message: 'provider unavailable' } } } }]);
  assert.deepEqual({ ...runError.node.data }, { kind: 'error', seq: 20, text: 'provider unavailable' });
  assert.equal(error.match({ type: 'turn/end', seq: 21, data: { turn: 2, reason: { kind: 'completed' } } }), null);
  assert.equal(assistant.match({ type: 'assistant/message', seq: 22, data: { message: { content: [] } } }), null);
});

test('lite builder sorts its own nodes, updates in place and ignores foreign targets', () => {
  const lite = api.createLiteView();
  const [user, assistant] = lite.definitions;
  const userNode = runLiteDefinition(user, [{ type: 'user/message', seq: 10, data: { source: { kind: 'user' }, content: 'later' } }]).node;
  const assistantNode = runLiteDefinition(assistant, [{ type: 'assistant/message', seq: 2, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'first' }] } } }]).node;
  const builder = lite.view.create();
  assert.equal(JSON.stringify(builder.empty), JSON.stringify({ rows: [] }));
  const first = builder.apply({ upserts: [userNode, assistantNode, { ...userNode, key: 'foreign', target: 'chat' }] });
  assert.deepEqual(Array.from(first.rows, (row) => row.kind), ['assistant', 'user']);
  assert.deepEqual(Array.from(first.rows, (row) => row.seq), [2, 10]);
  assert.equal(lite.view.isActive(first), true);
  assert.equal(lite.view.isActive(builder.empty), false);
  const updated = builder.apply({ upserts: [{ ...assistantNode, data: { ...assistantNode.data, text: 'updated' } }] });
  assert.equal(updated.rows.length, 2);
  assert.equal(updated.rows[0].text, 'updated');
  const replaced = builder.replace({ nodes: [userNode] });
  assert.deepEqual(Array.from(replaced.rows, (row) => row.kind), ['user']);
  assert.deepEqual(Array.from(first.rows, (row) => row.kind), ['assistant', 'user'], 'earlier snapshots are not mutated');
});

test('verified release registers the opt-in lite view and teardown removes every contribution', () => {
  const env = loadClient();
  const conversation = makeConversation();
  const run = applyPlugin(env, { conversation });
  assert.equal(run.view.id, 'dsh-perf-kit/lite');
  assert.equal(run.view.order, -100);
  assert.equal(typeof run.view.label, 'function');
  assert.equal(run.view.label(), '轻量');
  assert.equal(conversation.eventMap.size, 4);
  assert.equal(conversation.viewMap.size, 1);
  assert.ok(conversation.viewMap.has(api.LITE_TARGET));
  assert.equal(run.dock.id, 'perf-kit', 'diagnostics remain independent');

  const injected = run.view.inject('session-1');
  assert.deepEqual(conversation.bindings, ['session-1']);
  assert.equal(injected.liteSource, conversation.targets.get(api.LITE_TARGET));
  const emptyTree = api.LiteConversation(injected);
  assert.equal(emptyTree.props.className, 'dpk-lite');
  assert.equal(renderedText(emptyTree).includes('还没有可显示的消息'), true);
  injected.liteSource.setSnapshot({ rows: [
    { key: 'a', kind: 'user', seq: 1, text: '你好' },
    { key: 'b', kind: 'assistant', seq: 2, text: '回答', reasoning: true, streaming: false, interrupted: false },
    { key: 'c', kind: 'tool', seq: 3, name: 'shell', status: 'done', preview: 'ok' },
    { key: 'd', kind: 'error', seq: 4, text: 'boom' },
  ] });
  const filled = renderedText(api.LiteConversation(injected));
  for (const expected of ['轻量视图', '4 条', '你好', '回答', '思考过程已折叠', '工具 · shell', '完成', 'ok', '运行错误', 'boom']) {
    assert.equal(filled.includes(expected), true, 'rendered view includes ' + expected);
  }
  assert.equal(api.LiteConversation({ t: injected.t, liteSource: null }).props.className, 'dpk-lite');
  assert.equal(injected.runtime, run.runtime);
  run.mods.change({ previous: VERIFIED, host: { version: '0.3.0' } });
  const disabled = api.LiteConversation(injected);
  assert.equal(disabled.props['data-dpk-lite'], 'inactive');
  assert.equal(renderedText(disabled).includes('轻量视图已自动停用'), true, 'a live release mismatch also disables the lite view');

  run.dispose();
  assert.equal(conversation.eventMap.size, 0, 'all event definitions are disposed');
  assert.equal(conversation.viewMap.size, 0, 'the view target is disposed');
});

test('lite view is absent on unverified releases and rolls back atomically on registration failure', () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const env = loadClient();
    const unverified = makeConversation();
    const off = applyPlugin(env, { version: '0.3.0', conversation: unverified });
    assert.equal(off.view, undefined);
    assert.equal(unverified.eventMap.size, 0);
    assert.equal(unverified.viewMap.size, 0);
    assert.ok(off.dock);
    off.dispose();

    const failing = makeConversation({ failKind: 'dsh-perf-kit/lite-tool' });
    const partial = applyPlugin(env, { conversation: failing });
    assert.equal(partial.view, undefined, 'no tab is exposed when its target is incomplete');
    assert.equal(failing.eventMap.size, 0, 'definitions registered before the failure are rolled back');
    assert.equal(failing.viewMap.size, 0);
    assert.ok(partial.frame);
    assert.ok(partial.fence);
    assert.ok(partial.dock);
    assert.equal(partial.runtime.isActive(), true, 'chat optimisations are unaffected');
    partial.dispose();

    const failingView = makeConversation({ failView: true });
    const noTarget = applyPlugin(env, { conversation: failingView });
    assert.equal(noTarget.view, undefined);
    assert.equal(failingView.eventMap.size, 0, 'definitions are rolled back when the view target fails');
    assert.ok(noTarget.frame);
    noTarget.dispose();
  } finally {
    console.warn = originalWarn;
  }
});

test('all runtime code stays inside the official plugin lifecycle', () => {
  assert.deepEqual([...loaded.exported.inject], ['slots']);
  assert.equal(source.includes('window.__ModuleLoader__.load'), true);
  assert.equal(source.includes('ctx.slots.inject(FRAME_SLOT'), true);
  assert.equal(source.includes('ctx.slots.inject(FENCE_SLOT'), true);
  assert.equal(source.includes("ctx.get('modules')"), true);
  assert.equal(source.includes('releaseChange'), true);
  assert.equal(api.FRAME_SLOT, 'conversation.hero.frame');
  assert.equal(api.FENCE_SLOT, 'conversation.chat.markdown.fence');
  assert.equal(api.VIEW_SLOT, 'conversation.view');
  assert.equal(source.includes("ctx.get('uiConversation')"), true);
  assert.equal(source.includes('conversation.events.register(definition)'), true);
  assert.equal(source.includes('conversation.views.register(lite.view)'), true);
});

console.log('\n' + passed + ' tests passed');
