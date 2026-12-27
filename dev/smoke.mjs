/**
 * Headless smoke test for dsh-perf-kit/client.js.
 *
 * There is no browser and no live page available here, so this harness fakes the
 * small surface the client module touches (window/document/React/portal) and
 * asserts the parts that do not need pixels:
 *
 *   - the module evaluates and registers exactly one dock entry
 *   - appyling the plugin writes the <html> flags and the row-size variable
 *   - the monitor produces a frame rate and counts long tasks
 *   - the pill and the panel render without throwing, with the expected text
 *   - the stylesheet contains the content-visibility rules, gated correctly
 *   - teardown removes the flags and the stylesheet
 *
 * It is a shim, not a visual verification.
 */
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log('  ok   ' + label);
    return;
  }
  failures += 1;
  console.log('  FAIL ' + label + (detail === undefined ? '' : ' -> ' + detail));
}

// ------------------------------------------------------------------ clock ---

let clock = 0;
const rafQueue = [];
const intervals = new Map();
let intervalSeq = 0;
let timeoutSeq = 0;
let rafSeq = 0;
const timeouts = new Map();

// ------------------------------------------------------------------- dom ---

const attributes = new Map();
const styleProps = new Map();
const listeners = [];
const stylesheetTags = [];

function makeStyleTag() {
  return {
    tagName: 'STYLE',
    dataset: {},
    textContent: '',
    parentNode: null,
  };
}

const head = {
  children: [],
  appendChild(element) {
    element.parentNode = head;
    head.children.push(element);
    if (element.tagName === 'STYLE') stylesheetTags.push(element);
    return element;
  },
  removeChild(element) {
    element.parentNode = null;
    head.children = head.children.filter((child) => child !== element);
    return element;
  },
};

const body = {
  appendChild: (element) => element,
  removeChild: (element) => element,
  contains: () => false,
};

const documentElement = {
  attributes,
  style: {
    values: styleProps,
    setProperty(name, value) {
      styleProps.set(name, value);
    },
    removeProperty(name) {
      styleProps.delete(name);
    },
  },
  setAttribute(name, value) {
    attributes.set(name, String(value));
  },
  getAttribute(name) {
    return attributes.has(name) ? attributes.get(name) : null;
  },
  removeAttribute(name) {
    attributes.delete(name);
  },
};

const fakeRows = [{ id: 1 }, { id: 2 }, { id: 3 }];
let fakeVideos = [];
let fakeAnimations = [];

// Minimal media surface used by the wallpaper-relief tests. Native play/pause
// live on the prototype, like HTMLMediaElement, so an own play() blocker is
// observable and removable without touching the prototype itself.
class FakeMedia {
  constructor({ paused = false, display = '', priority = '', ended = false } = {}) {
    this.paused = paused;
    this.ended = ended;
    this.isConnected = true;
    this.playCalls = 0;
    this.pauseCalls = 0;
    const props = new Map();
    if (display) props.set('display', { value: display, priority });
    this.style = {
      getPropertyValue: (name) => (props.get(name) ? props.get(name).value : ''),
      getPropertyPriority: (name) => (props.get(name) ? props.get(name).priority : ''),
      setProperty: (name, value, priority = '') => { props.set(name, { value: String(value), priority }); },
      removeProperty: (name) => { props.delete(name); },
    };
  }
  play() { this.playCalls += 1; this.paused = false; return Promise.resolve(); }
  pause() { this.pauseCalls += 1; this.paused = true; }
}

// Minimal WAAPI animation fixture: only decorative bead targets should ever be
// paused by the controller; ordinary CSS animations are handled by stylesheet.
class FakeAnimation {
  constructor({ targetClass = '', playState = 'running' } = {}) {
    this.targetClass = targetClass;
    this.playState = playState;
    this.pauseCalls = 0;
    this.playCalls = 0;
    this.effect = { target: { matches: (selector) => selector.split(',').some((part) => {
      const match = part.match(/\[class\*="([^"]+)"\]/);
      return Boolean(match && this.targetClass.includes(match[1]));
    }) } };
  }
  pause() { this.pauseCalls += 1; if (this.playState === 'running') this.playState = 'paused'; }
  play() { this.playCalls += 1; if (this.playState === 'paused') this.playState = 'running'; }
}

const document = {
  documentElement,
  head,
  body,
  visibilityState: 'visible',
  hidden: false,
  createElement(tag) {
    return tag === 'style' ? makeStyleTag() : { tagName: String(tag).toUpperCase(), dataset: {}, children: [], parentNode: null };
  },
  querySelector(selector) {
    if (selector.startsWith('style[data-plugin-css=')) {
      return stylesheetTags.find((tag) => tag.parentNode === head) || null;
    }
    return null;
  },
  querySelectorAll(selector) {
    if (selector.includes('data-chat-flow-key')) return fakeRows;
    if (selector === '#dsh-wallpaper-engine-layer video') return fakeVideos;
    return [];
  },
  getAnimations() { return fakeAnimations; },
  getElementsByTagName(name) {
    return name === '*' ? new Array(900).fill(0) : [];
  },
  addEventListener(type, handler) {
    listeners.push({ type, handler });
  },
  removeEventListener(type, handler) {
    const index = listeners.findIndex((entry) => entry.type === type && entry.handler === handler);
    if (index >= 0) listeners.splice(index, 1);
  },
};

// --------------------------------------------------------------- window ---

const window = {
  // The module only exposes its pure test seam when the harness asks for it.
  __DSH_PERF_TESTING__: true,
  innerWidth: 1280,
  innerHeight: 800,
  document,
  HTMLMediaElement: { prototype: { play: FakeMedia.prototype.play, pause: FakeMedia.prototype.pause } },
  localStorage: {
    store: new Map(),
    getItem(key) {
      return this.store.has(key) ? this.store.get(key) : null;
    },
    setItem(key, value) {
      this.store.set(key, String(value));
    },
  },
  performance: {
    now: () => clock,
    memory: { usedJSHeapSize: 268435456 },
  },
  requestAnimationFrame(callback) {
    rafSeq += 1;
    // Keep driving by function while still honouring the id: cancelling one
    // frame must not silently drop every other scheduled frame.
    callback.__rafId = rafSeq;
    rafQueue.push(callback);
    return rafSeq;
  },
  cancelAnimationFrame(id) {
    const index = rafQueue.findIndex((callback) => callback.__rafId === id);
    if (index >= 0) rafQueue.splice(index, 1);
  },
  setInterval(callback, ms) {
    intervalSeq += 1;
    intervals.set(intervalSeq, { callback, ms });
    return intervalSeq;
  },
  clearInterval(id) {
    intervals.delete(id);
  },
  setTimeout(callback) {
    timeoutSeq += 1;
    timeouts.set(timeoutSeq, callback);
    return timeoutSeq;
  },
  clearTimeout(id) {
    timeouts.delete(id);
  },
  PerformanceObserver: class {
    constructor(callback) {
      this.callback = callback;
      this.observed = false;
    }
    observe(options) {
      void options;
      this.observed = true;
      this.callback({ getEntries: () => [
        { startTime: 10, duration: 180 },
        { startTime: 400, duration: 95 },
      ] });
    }
    disconnect() {
      this.observed = false;
    }
  },
};

const navigator = {
  language: 'zh-CN',
  userAgent: 'smoke-test',
  clipboard: { writeText: (text) => { navigator.clipboard.last = text; } },
};

// --------------------------------------------------------------- react ---

const ELEMENT = 'react.element';
function createElement(type, props, ...children) {
  return { $$typeof: ELEMENT, type, props: props || {}, children: children.flat(Infinity) };
}
const hooks = { effects: [], refs: [] };
const React = {
  Fragment: Symbol('react.fragment'),
  createElement,
  useState(initial) {
    const value = typeof initial === 'function' ? initial() : initial;
    return [value, () => {}];
  },
  useRef(initial) {
    const ref = { current: initial };
    hooks.refs.push(ref);
    return ref;
  },
  useEffect(effect) {
    hooks.effects.push(effect);
    return undefined;
  },
  useSyncExternalStore(subscribe, getSnapshot) {
    subscribe(() => {});
    return getSnapshot();
  },
};

const ReactDOM = {
  createPortal(children, container) {
    return { $$typeof: ELEMENT, type: 'portal', props: { container }, children: [children] };
  },
};

// --------------------------------------------------------------- loader ---

const modules = { react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': { jsx: createElement, jsxs: createElement } };
let loaded = null;
window.__ModuleLoader__ = {
  load(spec) {
    loaded = spec;
    loaded.exports = spec.factory((name) => {
      if (!Object.prototype.hasOwnProperty.call(modules, name)) throw new Error('unknown module: ' + name);
      return modules[name];
    });
  },
};

globalThis.window = window;
globalThis.document = document;
// Node ships a read-only `navigator` global, so replace the property instead of
// assigning to it.
Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true, writable: true });

// Render helpers: walk the fake element tree without pulling in a renderer.
function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node.type === 'function') return textOf(node.type(Object.assign({}, node.props, { children: node.children })));
  return (node.children || []).map(textOf).join('');
}

function findAll(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    node.forEach((child) => findAll(child, predicate, found));
    return found;
  }
  if (predicate(node)) found.push(node);
  (node.children || []).forEach((child) => findAll(child, predicate, found));
  return found;
}

/** Instantiate function components so the tree can be inspected structurally. */
function expand(node) {
  if (node === null || node === undefined) return [];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (typeof node !== 'object') return [node];
  if (typeof node.type === 'function') {
    return expand(node.type(Object.assign({}, node.props, { children: node.children })));
  }
  return [Object.assign({}, node, { children: (node.children || []).flatMap(expand) })];
}

// --------------------------------------------------------------- run ---

console.log('evaluating client module');
new Function(source)();
check('module registered itself', loaded !== null && loaded.id === 'dsh-perf-kit', loaded && loaded.id);

const moduleExports = loaded.exports;
check('module exposes inject + apply', Array.isArray(moduleExports.inject) && typeof moduleExports.apply === 'function');
// The test seam must never reach a real page: it is behind the harness flag.
check('test seam is flag gated', source.includes('__DSH_PERF_TESTING__ === true') && moduleExports.__testing !== undefined);
const { createGuardState, guardStep, guardFactor, createReliefController } = moduleExports.__testing;
const GUARD_TEST_WARMUP = createGuardState(0).readyAt;

// --- automatic relief: pure decision table --------------------------------
// Warm-up: startup frames are noisy and must not trigger relief.
const warmed = guardStep(createGuardState(0), 5, GUARD_TEST_WARMUP - 1);
check('guard waits out warm-up before judging frames', warmed.mode === 'normal' && warmed.low === 0 && warmed.severe === 0, JSON.stringify(warmed));
// Calm: one low window is not enough, a healthy window clears the streak.
let calmProbe = guardStep(createGuardState(0), 40, 1500);
check('one low window stays normal', calmProbe.mode === 'normal' && calmProbe.low === 1, JSON.stringify(calmProbe));
calmProbe = guardStep(calmProbe, 60, 2000);
check('a healthy window resets the low streak', calmProbe.mode === 'normal' && calmProbe.low === 0, JSON.stringify(calmProbe));
calmProbe = guardStep(calmProbe, 40, 2500);
calmProbe = guardStep(calmProbe, 40, 3000);
check('two low windows enter calm', calmProbe.mode === 'calm' && calmProbe.enteredAt === 3000, JSON.stringify(calmProbe));
calmProbe = guardStep(calmProbe, 40, 3500);
calmProbe = guardStep(calmProbe, 40, 4000);
check('calm tolerates two still-low windows', calmProbe.mode === 'calm' && calmProbe.calmLow === 2, JSON.stringify(calmProbe));
calmProbe = guardStep(calmProbe, 40, 4500);
check('three still-low windows in calm escalate to focus', calmProbe.mode === 'focus' && calmProbe.enteredAt === 4500, JSON.stringify(calmProbe));
// Severe: two sub-24 windows skip calm and hide the expensive layer first.
let severeProbe = guardStep(createGuardState(0), 20, 1500);
check('one severe window stays normal', severeProbe.mode === 'normal' && severeProbe.severe === 1, JSON.stringify(severeProbe));
severeProbe = guardStep(severeProbe, 20, 2000);
check('two severe windows go straight to focus', severeProbe.mode === 'focus' && severeProbe.enteredAt === 2000, JSON.stringify(severeProbe));
let calmSevere = createGuardState(0);
calmSevere = guardStep(calmSevere, 40, 1500);
calmSevere = guardStep(calmSevere, 40, 2000);
calmSevere = guardStep(calmSevere, 20, 2500);
check('one severe window in calm does not escalate', calmSevere.mode === 'calm' && calmSevere.severe === 1, JSON.stringify(calmSevere));
calmSevere = guardStep(calmSevere, 20, 3000);
check('two severe windows in calm escalate to focus', calmSevere.mode === 'focus', JSON.stringify(calmSevere));
// Recovery needs both settled dwell and sustained healthy samples.
let settle = createGuardState(0);
settle = guardStep(settle, 20, 1500);
settle = guardStep(settle, 20, 2000);
settle = guardStep(settle, 60, 2500);
let settleMid = guardStep(settle, 60, 4999);
check('focus stays until dwell and healthy time both pass', settleMid.mode === 'focus', JSON.stringify(settleMid));
let settleCalm = guardStep(settleMid, 60, 5500);
check('first healthy trial gives animations back (focus to calm)', settleCalm.mode === 'calm' && settleCalm.healthySince === null, JSON.stringify(settleCalm));
let settleCalm2 = guardStep(settleCalm, 60, 6000);
let settleStillCalm = guardStep(settleCalm2, 60, 9999);
check('calm keeps the wallpaper hidden through the second trial', settleStillCalm.mode === 'calm', JSON.stringify(settleStillCalm));
let settleNormal = guardStep(settleCalm2, 60, 10000);
check('second healthy trial restores normal', settleNormal.mode === 'normal' && settleNormal.restoredAt === 10000, JSON.stringify(settleNormal));
// Recovery is broken by a bad or unmeasurable window.
let interrupted = createGuardState(0);
interrupted = guardStep(interrupted, 20, 1500);
interrupted = guardStep(interrupted, 20, 2000);
interrupted = guardStep(interrupted, 60, 2500);
let interruptedBad = guardStep(interrupted, 40, 3000);
check('a low sample breaks the recovery streak', interruptedBad.mode === 'focus' && interruptedBad.healthySince === null, JSON.stringify(interruptedBad));
interrupted = guardStep(interruptedBad, 60, 7000);
let interruptedTooSoon = guardStep(interrupted, 60, 8999);
check('recovery streak restarts from the first good sample', interruptedTooSoon.mode === 'focus', JSON.stringify(interruptedTooSoon));
let interruptedFresh = guardStep(interrupted, 60, 9000);
check('fresh sustained streak eventually gives animations back', interruptedFresh.mode === 'calm', JSON.stringify(interruptedFresh));
let hidden = createGuardState(0);
hidden = guardStep(hidden, 20, 1500);
hidden = guardStep(hidden, 20, 2000);
hidden = guardStep(hidden, 60, 2500);
let hiddenNull = guardStep(hidden, null, 5000);
check('a hidden or unmeasurable window never advances recovery', hiddenNull.mode === 'focus' && hiddenNull.healthySince === null && hiddenNull.low === 0, JSON.stringify(hiddenNull));
// Relapse: returning to normal and dropping again lengthens the next trial.
check('relief factor is bounded', guardFactor(0) === 1 && guardFactor(1) === 2 && guardFactor(2) === 4 && guardFactor(99) === 4, [guardFactor(0), guardFactor(1), guardFactor(2)].join());
let relapse = guardStep(settleNormal, 20, 10500);
relapse = guardStep(relapse, 20, 11000);
check('relapse inside 20 seconds doubles the next trial', relapse.mode === 'focus' && relapse.backoff === 1, JSON.stringify(relapse));
let backoffHealthy = guardStep(relapse, 60, 11500);
let backoffMid = guardStep(backoffHealthy, 60, 16999);
check('backoff extends the focus dwell and healthy requirement', backoffHealthy.mode === 'focus' && backoffMid.mode === 'focus', JSON.stringify(backoffMid));
let backoffCalm = guardStep(backoffHealthy, 60, 17500);
check('focus releases to calm only at the doubled threshold', backoffCalm.mode === 'calm', JSON.stringify(backoffCalm));
let backoffCalmHealthy = guardStep(backoffCalm, 60, 18000);
let backoffStillCalm = guardStep(backoffCalmHealthy, 60, 25999);
check('calm recovery is also stretched by backoff', backoffStillCalm.mode === 'calm', JSON.stringify(backoffStillCalm));
let backoffNormal = guardStep(backoffCalmHealthy, 60, 26000);
check('longer calm trial eventually restores normal', backoffNormal.mode === 'normal', JSON.stringify(backoffNormal));
let relapseAgain = guardStep(backoffNormal, 20, 26500);
relapseAgain = guardStep(relapseAgain, 20, 27000);
check('repeated relapse grows backoff to the cap', relapseAgain.mode === 'focus' && relapseAgain.backoff === 2, JSON.stringify(relapseAgain));
let stableNormal = guardStep(backoffNormal, 60, 46000);
check('20 seconds of stable normal clears the relapse history', stableNormal.mode === 'normal' && stableNormal.backoff === 0 && stableNormal.restoredAt === 0, JSON.stringify(stableNormal));
const unknownMode = guardStep(Object.assign({}, settleNormal, { mode: 'unexpected' }), 5, 20000);
check('unknown guard mode is left untouched', unknownMode.mode === 'unexpected');

// Every service the plugin touches has to be declared, or it only starts by
// accident through another plugin's dependencies.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const declared = manifest.dsh.client.inject || [];
const needed = ['@deepseek-ai/dsh-client-ui-conversation', '@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-locale'];
check('manifest declares every client dependency', needed.every((name) => declared.includes(name)), declared.join(','));

const disposers = [];
const registrations = [];
const localeRegistrations = [];
const ctx = {
  get(name) {
    if (name === 'locale') {
      return {
        register: (ns, dict) => { localeRegistrations.push({ ns, dict }); },
        bind: () => (key) => 'locale:' + key,
      };
    }
    return undefined;
  },
  effect(fn) {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
  },
  slots: {
    inject(name, callback) {
      check('dock slot injected', name === 'conversation.composer.dock', name);
      callback();
    },
    register(options, Component) {
      registrations.push({ options, Component });
      return () => {};
    },
  },
};

moduleExports.apply(ctx);
check('one dock entry registered', registrations.length === 1, registrations.length);
const entry = registrations[0];
check('dock entry id is stable', entry && entry.options.id === 'perf-kit', entry && entry.options.id);
check('dock entry keeps a non-conflicting order', entry && entry.options.order === 2, entry && entry.options.order);
check('stylesheet inserted', stylesheetTags.length === 1 && stylesheetTags[0].parentNode === head);
check('stylesheet is namespaced', stylesheetTags[0].dataset.pluginCss === 'dsh-perf-kit/client.css');

const css = stylesheetTags[0].textContent;
check('css skips offscreen rows', css.includes('content-visibility:auto') && css.includes('contain-intrinsic-size:auto'));
check('css keeps the tail rows laid out', css.includes(':not(:nth-last-child(-n+3))'));
check('css has no dead follow-tail guard', !css.includes('[data-chat-following-tail]'));
check('strict mode does not clip paint', !css.includes('contain:layout paint'));
check('strict mode contains without clipping', css.includes('contain:layout style'));
// The panel draws its own elevation, so this only has to hold for the rules
// that touch chat rows.
const rowRules = css.split('\n').filter((line) => line.includes('[data-chat-flow-key]'));
check('row rules never touch shadows or blur', rowRules.length > 0 && rowRules.every((rule) => !rule.includes('box-shadow') && !rule.includes('backdrop-filter')), rowRules.length);
check('css is gated on the rows flag', css.includes(':root[data-dsh-perf="1"][data-dsh-perf-rows="on"]'));
check('css defers blocks inside long messages', css.includes(':root[data-dsh-perf="1"][data-dsh-perf-blocks="on"] [data-chat-flow-key] [class*="markdown"] > :is('));
const pausedRules = css.split('\n').filter((line) => line.includes('animation-play-state:paused'));
const ornamentPauseRules = pausedRules.filter((rule) => !rule.includes('[data-dsh-perf-motion='));
const motionPauseRules = pausedRules.filter((rule) => rule.includes('[data-dsh-perf-motion='));
check('light relief has one scoped pause rule for each decorative ornament', ornamentPauseRules.length === 2 && ornamentPauseRules.some((rule) => rule.includes('.dshwv-root')) && ornamentPauseRules.some((rule) => rule.includes('.we-pmx-sprop-inner')), ornamentPauseRules.length);
check('light relief never pauses every animation on the page', ornamentPauseRules.every((rule) => (rule.includes('.dshwv-root') || rule.includes('.we-pmx-sprop-inner')) && !rule.includes('_2Bcuda') && !rule.includes('_0KdI3W') && rule.startsWith(':root[data-dsh-perf="1"]')), ornamentPauseRules.join('\n'));
const motionFreezeBase = motionPauseRules[0] ? motionPauseRules[0].slice(0, motionPauseRules[0].indexOf('{')) : '';
check('minimal relief freezes page motion except progress indicators', motionPauseRules.length === 3 && motionFreezeBase.startsWith(':root[data-dsh-perf="1"][data-dsh-perf-motion="paused"] :not(:is(') && motionPauseRules.every((rule) => rule.includes('animation-play-state:paused!important') && rule.includes('transition:none!important') && rule.includes('[role="progressbar"]') && rule.includes('[aria-busy="true"]') && rule.includes('[data-shimmer-decoration]') && rule.includes('[class*="_running" i]')), motionPauseRules.join('\n'));
check('minimal relief covers elements and both pseudo-elements', motionPauseRules.some((rule) => rule.startsWith(motionFreezeBase + '{')) && motionPauseRules.some((rule) => rule.startsWith(motionFreezeBase + '::before{')) && motionPauseRules.some((rule) => rule.startsWith(motionFreezeBase + '::after{')), motionPauseRules.join('\n'));
check('minimal motion freeze is scoped to this plugin and cannot run in calm', motionPauseRules.every((rule) => rule.startsWith(':root[data-dsh-perf="1"][data-dsh-perf-motion="paused"]') && !rule.includes('data-dsh-perf-relief="decor"] *') && !rule.includes('_2Bcuda') && !rule.includes('_0KdI3W')), motionPauseRules.join('\n'));
check('wallpaper hiding is not left to a CSS-only approximation', !css.includes('#dsh-wallpaper-engine-layer video'));
check('light relief rules are gated on this plugin and its reversible controller', ornamentPauseRules.every((rule) => rule.startsWith(':root[data-dsh-perf="1"][data-dsh-perf-relief="decor"]')) && !css.includes('data-dsh-perf-guard="focus"] #dsh-wallpaper'));
check('no relief attribute is written before the monitor decides', !attributes.has('data-dsh-perf-guard'), attributes.get('data-dsh-perf-guard'));
check('block deferral targets paragraphs and code', css.includes('> :is(p,pre,table') && css.includes('contain-intrinsic-size:auto 40px'));
check('css targets both row containers', css.includes('[data-slot="conversation.chat.flow"] > [data-chat-flow-key]') && css.includes('[data-chat-flow] > [data-chat-flow-key]'));
check('css has no template leftovers', !css.includes('${') && !css.includes('undefined'));

// --- reversible wallpaper relief: own play blocker, no prototype edits -----
const reliefCtl = createReliefController();
check('relief controller is available behind the test seam', reliefCtl && typeof reliefCtl.apply === 'function' && typeof reliefCtl.restore === 'function');
const nativePlay = window.HTMLMediaElement.prototype.play;
const nativePause = window.HTMLMediaElement.prototype.pause;
const playListeners = () => listeners.filter((entry) => entry.type === 'play');
const plainPlaying = new FakeMedia({ display: 'inline', priority: 'important' });
const alreadyPaused = new FakeMedia({ paused: true, display: 'block' });
const alreadyEnded = new FakeMedia({ ended: true, display: 'block' });
fakeVideos = [plainPlaying, alreadyPaused, alreadyEnded];
check('relief is inert before the first apply', reliefCtl.inspect().decor === false && reliefCtl.inspect().screen === false && reliefCtl.inspect().held === 0);
attributes.set('data-pmx-reduced-motion', 'user-setting');
reliefCtl.apply('calm', false);
check('calm decor uses the PMX low-power signal and its own CSS gate', reliefCtl.inspect().decor === true && reliefCtl.inspect().screen === false && attributes.get('data-pmx-reduced-motion') === '1' && attributes.get('data-dsh-perf-relief') === 'decor');
check('calm decor leaves playback and original PMX preference untouched', plainPlaying.paused === false && plainPlaying.playCalls === 0 && reliefCtl.inspect().held === 0 && playListeners().length === 0);
reliefCtl.apply('normal', false);
check('leaving calm restores the pre-existing PMX value exactly', attributes.get('data-pmx-reduced-motion') === 'user-setting' && !attributes.has('data-dsh-perf-relief') && reliefCtl.inspect().decor === false);
attributes.delete('data-pmx-reduced-motion');
reliefCtl.apply('calm', false);
reliefCtl.apply('normal', false);
check('leaving calm removes a PMX flag it alone introduced', !attributes.has('data-pmx-reduced-motion') && !attributes.has('data-dsh-perf-relief'));
attributes.set('data-pmx-reduced-motion', 'changed-by-user');
reliefCtl.apply('focus', false);
check('focus activates both decoration and wallpaper layers', reliefCtl.inspect().decor === true && reliefCtl.inspect().screen === true && reliefCtl.inspect().held === 1 && attributes.get('data-dsh-perf-relief') === 'decor');
check('focus writes the low-power signal while decor is active', attributes.get('data-pmx-reduced-motion') === '1');
attributes.set('data-pmx-reduced-motion', 'changed-by-someone-else');
reliefCtl.apply('normal', false);
check('release preserves a third-party PMX change made while held', attributes.get('data-pmx-reduced-motion') === 'changed-by-someone-else' && !attributes.has('data-dsh-perf-relief'));
attributes.delete('data-pmx-reduced-motion');
plainPlaying.playCalls = 0;
plainPlaying.pauseCalls = 0;
reliefCtl.apply('focus', false);
check('focus pauses the playing wallpaper through its native pause', plainPlaying.paused === true && plainPlaying.pauseCalls === 1);
check('focus hides the wallpaper video with an important inline style', plainPlaying.style.getPropertyValue('display') === 'none' && plainPlaying.style.getPropertyPriority('display') === 'important');
check('focus installs one instance-level play blocker', typeof Object.getOwnPropertyDescriptor(plainPlaying, 'play').value === 'function' && window.HTMLMediaElement.prototype.play === nativePlay && window.HTMLMediaElement.prototype.pause === nativePause);
plainPlaying.play();
check('wallpaper auto-play is blocked without pausing again', plainPlaying.paused === true && plainPlaying.playCalls === 0 && plainPlaying.pauseCalls === 1);
check('an already paused video is never touched', alreadyPaused.paused === true && alreadyPaused.pauseCalls === 0 && !Object.prototype.hasOwnProperty.call(alreadyPaused, 'play') && alreadyPaused.style.getPropertyValue('display') === 'block');
check('an ended video is never touched', alreadyEnded.paused === false && alreadyEnded.pauseCalls === 0 && !Object.prototype.hasOwnProperty.call(alreadyEnded, 'play') && alreadyEnded.style.getPropertyValue('display') === 'block');
check('the capture listener is installed once for focus', playListeners().length === 1);
nativePlay.call(plainPlaying);
check('a direct native play bypasses the blocker only until the event arrives', plainPlaying.paused === false && plainPlaying.playCalls === 1);
listeners.filter((entry) => entry.type === 'play').forEach((entry) => entry.handler({ type: 'play' }));
check('native play event is caught and the wallpaper paused again', plainPlaying.paused === true && plainPlaying.pauseCalls === 2 && plainPlaying.style.getPropertyPriority('display') === 'important');
plainPlaying.isConnected = false;
const replacement = new FakeMedia({ display: 'inline', priority: 'important' });
fakeVideos = [replacement, alreadyPaused, alreadyEnded];
reliefCtl.apply('focus', false);
check('a replaced wallpaper is detected and the detached old node restored', reliefCtl.inspect().held === 1 && !Object.prototype.hasOwnProperty.call(plainPlaying, 'play') && plainPlaying.style.getPropertyValue('display') === 'inline' && plainPlaying.pauseCalls === 2);
check('the replacement wallpaper is paused and hidden', replacement.paused === true && replacement.pauseCalls === 1 && replacement.style.getPropertyValue('display') === 'none' && typeof Object.getOwnPropertyDescriptor(replacement, 'play').value === 'function');
replacement.play();
check('the replacement receives its own play blocker', replacement.paused === true && replacement.playCalls === 0);
reliefCtl.apply('calm', true);
check('recovery trial first restores PMX decoration only', !attributes.has('data-pmx-reduced-motion') && attributes.get('data-dsh-perf-relief') === 'video' && reliefCtl.inspect().decor === false && reliefCtl.inspect().screen === true);
check('recovery trial keeps the wallpaper paused, hidden and blocked', reliefCtl.inspect().held === 1 && replacement.paused === true && replacement.style.getPropertyValue('display') === 'none' && replacement.pauseCalls === 1 && replacement.playCalls === 0 && playListeners().length === 1);
reliefCtl.apply('normal', false);
check('full recovery removes the blocker and resumes the original playback', replacement.paused === false && replacement.playCalls === 1 && replacement.playCalls === 1 && !Object.prototype.hasOwnProperty.call(replacement, 'play'));
check('full recovery restores original inline display and priority', replacement.style.getPropertyValue('display') === 'inline' && replacement.style.getPropertyPriority('display') === 'important');
check('full recovery clears every flag, hold entry and capture listener', reliefCtl.inspect().held === 0 && reliefCtl.inspect().decor === false && reliefCtl.inspect().screen === false && !attributes.has('data-dsh-perf-relief') && !attributes.has('data-pmx-reduced-motion') && playListeners().length === 0);
check('Paused and ended videos stay untouched through a whole cycle', alreadyPaused.pauseCalls === 0 && alreadyPaused.playCalls === 0 && alreadyEnded.pauseCalls === 0 && alreadyEnded.playCalls === 0);

// A media element may already carry its own play(), which must be restored.
const customOwn = new FakeMedia({ display: 'none', priority: 'important' });
const originalOwn = function customPlay() { this.customCalls = (this.customCalls || 0) + 1; return Promise.resolve('custom'); };
Object.defineProperty(customOwn, 'play', { configurable: true, writable: true, enumerable: true, value: originalOwn });
fakeVideos = [customOwn];
reliefCtl.apply('focus', false);
check('an existing own play method is temporarily replaced, not lost', customOwn.paused === true && customOwn.playCalls === 0 && Object.getOwnPropertyDescriptor(customOwn, 'play').value !== originalOwn && reliefCtl.inspect().held === 1);
check('a playing video that was already hidden keeps its layout state', reliefCtl.inspect().decor === true && playListeners().length === 1 && customOwn.style.getPropertyPriority('display') === 'important');
reliefCtl.apply('normal', false);
const restoredOwn = Object.getOwnPropertyDescriptor(customOwn, 'play');
check('the original own play descriptor is restored intact', restoredOwn.value === originalOwn && restoredOwn.enumerable === true && restoredOwn.writable === true && restoredOwn.configurable === true);
check('native playback resumed even when the original own play existed', customOwn.paused === false && customOwn.playCalls === 1 && (customOwn.customCalls || 0) === 0);
check('an original hidden display value is restored verbatim', customOwn.style.getPropertyValue('display') === 'none' && customOwn.style.getPropertyPriority('display') === 'important' && reliefCtl.inspect().held === 0);

// Explicit release is the same path used by disabling the guard and teardown.
const disposal = new FakeMedia({ display: 'inline' });
fakeVideos = [disposal];
attributes.set('data-pmx-reduced-motion', 'original');
reliefCtl.apply('focus', false);
disposal.pause(); // plugin pauses the already-held video; it is still ours to restore
check('plugin-level pause while held does not lose the hold', disposal.paused === true && disposal.pauseCalls === 2 && reliefCtl.inspect().held === 1);
reliefCtl.restore();
check('explicit release restores playback and every attribute immediately', disposal.paused === false && disposal.playCalls === 1 && disposal.style.getPropertyValue('display') === 'inline' && !Object.prototype.hasOwnProperty.call(disposal, 'play') && attributes.get('data-pmx-reduced-motion') === 'original' && !attributes.has('data-dsh-perf-relief') && reliefCtl.inspect().held === 0 && reliefCtl.inspect().screen === false && playListeners().length === 0);
reliefCtl.restore();
check('release is idempotent', disposal.playCalls === 1 && attributes.get('data-pmx-reduced-motion') === 'original');
attributes.delete('data-pmx-reduced-motion');
fakeVideos = [];

// --- minimal relief: page-motion freeze + only owned decorative WAAPI holds ---
// CSS pauses page animations; WAAPI ignores animation-play-state, so only the
// two verified decorative bead targets are paused explicitly and reversibly.
const motionCtl = createReliefController();
const beadTail = new FakeAnimation({ targetClass: 'bHt3XG_beadTail other' });
const beadHead = new FakeAnimation({ targetClass: 'other bHt3XG_beadHead' });
const beadAlreadyPaused = new FakeAnimation({ targetClass: 'bHt3XG_beadTail', playState: 'paused' });
const spinningProgress = new FakeAnimation({ targetClass: '_2Bcuda_spinnerArc' });
fakeAnimations = [beadTail, beadHead, beadAlreadyPaused, spinningProgress];
motionCtl.apply('calm', false);
check('calm does not freeze page motion or touch WAAPI animations', !attributes.has('data-dsh-perf-motion') && motionCtl.inspect().motion === false && motionCtl.inspect().beads === 0 && beadTail.playState === 'running' && beadHead.playState === 'running' && beadTail.pauseCalls === 0 && beadHead.pauseCalls === 0 && spinningProgress.pauseCalls === 0);
motionCtl.apply('normal', false);
motionCtl.apply('focus', false);
check('minimal relief publishes its motion gate', attributes.get('data-dsh-perf-motion') === 'paused' && motionCtl.inspect().motion === true && motionCtl.inspect().decor === true && motionCtl.inspect().screen === true);
check('minimal relief pauses only running decorative WAAPI beads', beadTail.pauseCalls === 1 && beadTail.playState === 'paused' && beadHead.pauseCalls === 1 && beadHead.playState === 'paused' && motionCtl.inspect().beads === 2, JSON.stringify({ tail: beadTail.pauseCalls, head: beadHead.pauseCalls, inspect: motionCtl.inspect() }));
check('minimal relief never pauses progress or an already paused animation', spinningProgress.pauseCalls === 0 && spinningProgress.playState === 'running' && beadAlreadyPaused.pauseCalls === 0 && beadAlreadyPaused.playState === 'paused');
beadTail.play();
check('fixture: the decoration owner can restart its paused bead', beadTail.playState === 'running' && beadTail.playCalls === 1);
motionCtl.apply('focus', false);
check('a running held bead is paused again on the next reconcile', beadTail.playState === 'paused' && beadTail.pauseCalls === 2 && motionCtl.inspect().beads === 2);
motionCtl.apply('calm', true);
check('recovery trial returns page motion before the wallpaper', !attributes.has('data-dsh-perf-motion') && motionCtl.inspect().motion === false && motionCtl.inspect().beads === 0 && beadTail.playState === 'running' && beadHead.playState === 'running' && beadTail.playCalls === 2 && beadHead.playCalls === 1 && attributes.get('data-dsh-perf-relief') === 'video' && !attributes.has('data-pmx-reduced-motion'));
check('releasing motion restores only animations this controller paused', spinningProgress.pauseCalls === 0 && spinningProgress.playCalls === 0 && spinningProgress.playState === 'running' && beadAlreadyPaused.pauseCalls === 0 && beadAlreadyPaused.playCalls === 0 && beadAlreadyPaused.playState === 'paused');
motionCtl.apply('normal', false);
motionCtl.apply('focus', false);
check('re-entering minimal relief pauses the decorations again', attributes.get('data-dsh-perf-motion') === 'paused' && beadTail.pauseCalls === 3 && beadHead.pauseCalls === 2 && beadTail.playState === 'paused' && beadHead.playState === 'paused' && motionCtl.inspect().beads === 2);
const lateBead = new FakeAnimation({ targetClass: 'late bHt3XG_beadTail' });
fakeAnimations.push(lateBead);
motionCtl.apply('focus', false);
check('a newly created bead waits for the bounded rescan interval', lateBead.playState === 'running' && lateBead.pauseCalls === 0 && motionCtl.inspect().beads === 2);
await new Promise((resolve) => setTimeout(resolve, 280));
motionCtl.apply('focus', false);
check('a new decorative bead is discovered after the rescan interval', lateBead.playState === 'paused' && lateBead.pauseCalls === 1 && motionCtl.inspect().beads === 3, JSON.stringify({ state: lateBead.playState, pauses: lateBead.pauseCalls, inspect: motionCtl.inspect() }));
beadHead.playState = 'idle'; // the owner cancels it while held
motionCtl.apply('focus', false);
check('an animation cancelled by its owner leaves the held set', motionCtl.inspect().beads === 2, motionCtl.inspect().beads);
motionCtl.apply('normal', false);
check('normal restores page motion and only still-owned beads', !attributes.has('data-dsh-perf-motion') && motionCtl.inspect().motion === false && motionCtl.inspect().beads === 0 && beadTail.playState === 'running' && lateBead.playState === 'running' && beadTail.playCalls === 3 && lateBead.playCalls === 1);
check('a cancelled bead is never restarted by relief', beadHead.playState === 'idle' && beadHead.playCalls === 1, JSON.stringify({ state: beadHead.playState, plays: beadHead.playCalls }));
attributes.set('data-dsh-perf-motion', 'owner-setting');
motionCtl.apply('focus', false);
check('minimal relief temporarily overrides a pre-existing motion value', attributes.get('data-dsh-perf-motion') === 'paused' && motionCtl.inspect().motion === true);
attributes.set('data-dsh-perf-motion', 'owner-changed-it-while-held');
motionCtl.apply('normal', false);
check('release never clobbers a third-party motion value changed while held', attributes.get('data-dsh-perf-motion') === 'owner-changed-it-while-held' && motionCtl.inspect().motion === false && motionCtl.inspect().beads === 0 && beadTail.playCalls === 4 && lateBead.playCalls === 2, JSON.stringify({ attr: attributes.get('data-dsh-perf-motion'), inspect: motionCtl.inspect(), plays: [beadTail.playCalls, lateBead.playCalls] }));
attributes.delete('data-dsh-perf-motion');
attributes.set('data-dsh-perf-motion', 'owner-setting');
motionCtl.apply('focus', false);
motionCtl.apply('normal', false);
check('the controller restores the original motion attribute exactly', attributes.get('data-dsh-perf-motion') === 'owner-setting' && beadTail.playState === 'running' && lateBead.playState === 'running' && motionCtl.inspect().motion === false);
attributes.delete('data-dsh-perf-motion');
motionCtl.apply('focus', false);
const tailPlaysBeforeRestore = beadTail.playCalls;
const latePlaysBeforeRestore = lateBead.playCalls;
motionCtl.restore();
check('explicit teardown releases the minimal motion freeze', !attributes.has('data-dsh-perf-motion') && motionCtl.inspect().motion === false && motionCtl.inspect().beads === 0 && beadTail.playState === 'running' && lateBead.playState === 'running' && beadTail.playCalls === tailPlaysBeforeRestore + 1 && lateBead.playCalls === latePlaysBeforeRestore + 1);
motionCtl.restore();
check('teardown of motion relief is idempotent', beadTail.playCalls === tailPlaysBeforeRestore + 1 && lateBead.playCalls === latePlaysBeforeRestore + 1 && !attributes.has('data-dsh-perf-motion'));
check('the original paused and unrelated animations were never resumed or paused', beadAlreadyPaused.pauseCalls === 0 && beadAlreadyPaused.playCalls === 0 && beadAlreadyPaused.playState === 'paused' && spinningProgress.pauseCalls === 0 && spinningProgress.playCalls === 0 && spinningProgress.playState === 'running');
fakeAnimations = [];

check('html flag set', attributes.get('data-dsh-perf') === '1', attributes.get('data-dsh-perf'));
check('rows flag on by default', attributes.get('data-dsh-perf-rows') === 'on', attributes.get('data-dsh-perf-rows'));
check('strict flag off by default', attributes.get('data-dsh-perf-strict') === 'off', attributes.get('data-dsh-perf-strict'));
check('blocks flag on by default', attributes.get('data-dsh-perf-blocks') === 'on', attributes.get('data-dsh-perf-blocks'));
check('row size variable set', styleProps.get('--dsh-perf-row-size') === '480px', styleProps.get('--dsh-perf-row-size'));
check('locale dictionary registered', localeRegistrations.length === 1 && localeRegistrations[0].ns === 'dsh-perf-kit');

// The injected props are what the dock hands the component.
const injected = entry.options.inject();
const PerfPill = entry.Component;
check('dock entry injects text + monitor', typeof injected.t === 'function' && injected.monitor && typeof injected.monitor.getSnapshot === 'function');
check('injected text goes through the locale service', injected.t('panel.title') === 'locale:panel.title', injected.t('panel.title'));

// ------------------------------------------------------------ monitor ---

const monitor = injected.monitor;
check('frame loop scheduled', rafQueue.length === 1, rafQueue.length);
for (let index = 0; index < 40; index += 1) {
  const pending = rafQueue.splice(0, rafQueue.length);
  clock += 16.7;
  pending.forEach((callback) => callback(clock));
}
clock += 600;
const tick = [...intervals.values()][0];
check('sampling interval installed', Boolean(tick) && tick.ms === 500, tick && tick.ms);
tick.callback();
const snapshot = monitor.getSnapshot();
check('frame rate measured', Number.isFinite(snapshot.fps) && snapshot.fps > 0, snapshot.fps);
check('long tasks counted', snapshot.longTaskCount === 2, snapshot.longTaskCount);
check('longest task kept', snapshot.longestTask === 180, snapshot.longestTask);
check('worst frame tracked', snapshot.worstFrame > 0, snapshot.worstFrame);
check('fps history kept for the sparkline', Array.isArray(snapshot.history) && snapshot.history.length > 0, snapshot.history && snapshot.history.length);
check('scroll and interaction metrics start at zero', snapshot.scrollWorst === 0 && snapshot.inp === 0 && snapshot.cls === 0, JSON.stringify([snapshot.scrollWorst, snapshot.inp, snapshot.cls]));

monitor.setHeavy(true);
tick.callback();
const heavy = monitor.getSnapshot();
check('row count queried', heavy.rows === fakeRows.length, heavy.rows);
check('node count queried', heavy.nodes === 900, heavy.nodes);
check('heap read', heavy.heap === 256, heavy.heap);
monitor.setHeavy(false);

// --- automatic relief: live monitor, UI toggle, hysteresis ----------------
const STORED_OPTIONS_KEY = 'dsh-perf-kit.options.v1';
const tickNow = () => [...intervals.values()][0].callback();
const drive = (frames, step) => {
  for (let index = 0; index < frames; index += 1) {
    const pending = rafQueue.splice(0, rafQueue.length);
    clock += step;
    pending.forEach((callback) => callback(clock));
  }
};
// Simulate real time with a 500 ms sampler tick. Automatic relief only runs
// bounded 300 ms frame probes every 2 s while idle, so tests must let time
// pass (and the sampler tick) for those probes to fire.
let nextTickAt = Infinity;
const startClock = () => { nextTickAt = clock + 500; };
const advance = (ms, step = 16.7) => {
  const end = clock + ms;
  while (clock < end - 1e-9) {
    // Step to the next event instead of accumulating 16.7 ms repeatedly:
    // float drift used to make a 2 s probe miss its own scheduled tick by
    // ~1e-9 and slip a whole 500 ms sample later.
    const next = Math.min(clock + step, nextTickAt, end);
    clock = next;
    while (nextTickAt <= clock + 1e-9) {
      tickNow();
      nextTickAt += 500;
    }
    const pending = rafQueue.splice(0, rafQueue.length);
    pending.forEach((callback) => callback(clock));
  }
  return monitor.getSnapshot();
};
// Idle refreshes are published every two seconds, right after the probe
// window that the sampler completed, so a notification marks a new window.
let monitorNotifications = 0;
monitor.subscribe(() => { monitorNotifications += 1; });
const waitForWindow = (step, maxMs = 8000) => {
  const before = monitorNotifications;
  const end = clock + maxMs;
  while (clock < end) {
    const snap = advance(step, step);
    if (monitorNotifications !== before) return snap;
  }
  throw new Error('no frame window measured within ' + maxMs + 'ms');
};
const renderOpenTree = () => {
  const saved = React.useState;
  let calls = 0;
  React.useState = function useState(initial) {
    calls += 1;
    if (calls === 1) return [true, () => {}];
    return saved(initial);
  };
  try { return PerfPill(injected); } finally { React.useState = saved; }
};
const guardSwitchOf = (tree) => findAll(expand(tree), (node) => node.props && node.props.role === 'switch' && node.props['aria-label'] === 'locale:opt.autoGuard')[0];
const storedOptions = () => JSON.parse(window.localStorage.getItem(STORED_OPTIONS_KEY));

const autoVideo = new FakeMedia({ display: 'inline', priority: 'important' });
fakeVideos = [autoVideo];
monitor.stop();
check('stopping the monitor releases any relief state', !attributes.has('data-dsh-perf-guard') && intervals.size === 0 && rafQueue.length === 0);
monitor.start();
startClock();
check('autoGuard starts with a bounded probe burst', rafQueue.length === 1 && !attributes.has('data-dsh-perf-guard'), rafQueue.length);
const startedAt = clock;
let guardSnap = monitor.getSnapshot();
guardSnap = advance(2500, 16.7);
check('healthy frames after warm-up leave relief off and park the frame loop', clock - startedAt > 1500 && guardSnap.guard === 'normal' && !attributes.has('data-dsh-perf-guard') && guardSnap.fps >= 45 && rafQueue.length === 0, JSON.stringify({ elapsed: clock - startedAt, guard: guardSnap.guard, fps: guardSnap.fps, queue: rafQueue.length }));
let lowSnap = waitForWindow(50);
check('one slow probe window does not repaint or enter relief', lowSnap.guard === 'normal' && !attributes.has('data-dsh-perf-guard'), JSON.stringify({ guard: lowSnap.guard, fps: lowSnap.fps }));
lowSnap = waitForWindow(50);
check('two severe windows enter focus', lowSnap.guard === 'focus' && attributes.get('data-dsh-perf-guard') === 'focus', JSON.stringify({ guard: lowSnap.guard, attr: attributes.get('data-dsh-perf-guard') }));
check('automatic focus truly pauses, hides and blocks the wallpaper', autoVideo.paused === true && autoVideo.pauseCalls === 1 && autoVideo.playCalls === 0 && autoVideo.style.getPropertyValue('display') === 'none' && autoVideo.style.getPropertyPriority('display') === 'important' && Object.prototype.hasOwnProperty.call(autoVideo, 'play') && attributes.get('data-dsh-perf-relief') === 'decor' && attributes.get('data-pmx-reduced-motion') === '1' && attributes.get('data-dsh-perf-motion') === 'paused' && playListeners().length === 1);
check('automatic minimal relief freezes the page motion gate too', attributes.get('data-dsh-perf-motion') === 'paused' && attributes.get('data-dsh-perf-relief') === 'decor');
autoVideo.play();
check('the wallpaper plugin cannot auto-resume during automatic focus', autoVideo.paused === true && autoVideo.playCalls === 0 && autoVideo.pauseCalls === 1);
check('relief changes only this plugin attribute and leaves the stylesheet intact', attributes.get('data-dsh-perf') === '1' && stylesheetTags.length === 1 && rafQueue.length === 0 && intervals.size >= 1);
let reliefTree = renderOpenTree();
let reliefText = textOf(reliefTree);
check('open panel announces active relief while frames are low', reliefText.includes('locale:guard.focus'), reliefText.slice(0, 200));
let reliefSwitch = guardSwitchOf(reliefTree);
check('automatic relief switch is on by default', Boolean(reliefSwitch) && reliefSwitch.props['aria-checked'] === true);
reliefSwitch.props.onClick();
check('switching relief off releases the page immediately', !attributes.has('data-dsh-perf-guard') && monitor.getSnapshot().guard === 'normal' && storedOptions().autoGuard === false, JSON.stringify({ attr: attributes.get('data-dsh-perf-guard'), guard: monitor.getSnapshot().guard, saved: storedOptions() }));
check('switching relief off resumes and restores the wallpaper immediately', autoVideo.paused === false && autoVideo.playCalls === 1 && !Object.prototype.hasOwnProperty.call(autoVideo, 'play') && autoVideo.style.getPropertyValue('display') === 'inline' && autoVideo.style.getPropertyPriority('display') === 'important' && !attributes.has('data-pmx-reduced-motion') && !attributes.has('data-dsh-perf-relief') && !attributes.has('data-dsh-perf-motion') && playListeners().length === 0);
check('switching relief off persists the choice', window.localStorage.getItem(STORED_OPTIONS_KEY).includes('"autoGuard":false'));
reliefTree = renderOpenTree();
reliefSwitch = guardSwitchOf(reliefTree);
check('reopening shows the relief switch off', Boolean(reliefSwitch) && reliefSwitch.props['aria-checked'] === false);
reliefSwitch.props.onClick();
check('switching relief back on re-arms it without a stale mode', storedOptions().autoGuard === true && monitor.getSnapshot().guard === 'normal' && !attributes.has('data-dsh-perf-guard'), JSON.stringify({ saved: storedOptions(), guard: monitor.getSnapshot().guard }));
waitForWindow(16.7);
let rearmedSnap = waitForWindow(50);
check('re-armed guard observes the same slow windows', rearmedSnap.guard === 'normal');
rearmedSnap = waitForWindow(50);
check('re-armed guard re-enters focus on the next severe window', rearmedSnap.guard === 'focus' && attributes.get('data-dsh-perf-guard') === 'focus', rearmedSnap.guard);
check('re-entering focus pauses the restored wallpaper again', autoVideo.paused === true && autoVideo.pauseCalls === 2 && autoVideo.playCalls === 1 && autoVideo.style.getPropertyValue('display') === 'none');
check('re-entering focus freezes page motion again', attributes.get('data-dsh-perf-motion') === 'paused' && attributes.get('data-dsh-perf-relief') === 'decor');
const recoveryTrace = [];
const recoveryEnd = clock + 30000;
while (clock < recoveryEnd) {
  const healthySnap = advance(16.7, 16.7);
  const entry = { mode: healthySnap.guard, attr: attributes.get('data-dsh-perf-guard') || null, relief: attributes.get('data-dsh-perf-relief') || null, motion: attributes.get('data-dsh-perf-motion') || null, paused: autoVideo.paused, display: autoVideo.style.getPropertyValue('display') || '' };
  const previous = recoveryTrace[recoveryTrace.length - 1];
  if (!previous || previous.mode !== entry.mode || previous.attr !== entry.attr || previous.relief !== entry.relief || previous.motion !== entry.motion || previous.paused !== entry.paused || previous.display !== entry.display) recoveryTrace.push(entry);
  if (healthySnap.guard === 'normal') break;
}
const modeIndex = (mode) => recoveryTrace.findIndex((entry) => entry.mode === mode);
check('recovery first returns decoration, then resumes the wallpaper', modeIndex('restoring') >= 1 && modeIndex('normal') > modeIndex('restoring'), JSON.stringify(recoveryTrace));
check('restoring trial publishes calm with only the wallpaper still held', modeIndex('restoring') >= 0 && modeIndex('normal') > modeIndex('restoring') && recoveryTrace.filter((entry) => entry.mode === 'restoring').every((entry) => entry.attr === 'calm' && entry.relief === 'video') && recoveryTrace[modeIndex('normal')].attr === null && recoveryTrace[modeIndex('normal')].relief === null && recoveryTrace.filter((entry) => entry.mode === 'restoring').every((entry) => entry.motion === null) && recoveryTrace[modeIndex('normal')].motion === null, JSON.stringify(recoveryTrace));
check('recovery resumes page motion before wallpaper playback', recoveryTrace.filter((entry) => entry.mode === 'restoring').every((entry) => entry.motion === null && entry.paused === true && entry.display === 'none') && recoveryTrace[modeIndex('normal')].motion === null && autoVideo.playCalls === 2, JSON.stringify(recoveryTrace));
check('wallpaper stays genuinely paused through the restoring trial', recoveryTrace.filter((entry) => entry.mode === 'restoring').every((entry) => entry.paused === true && entry.display === 'none'), JSON.stringify(recoveryTrace));
check('wallpaper resumes only once full recovery is reached', autoVideo.paused === false && autoVideo.playCalls === 2 && !Object.prototype.hasOwnProperty.call(autoVideo, 'play') && autoVideo.style.getPropertyValue('display') === 'inline' && playListeners().length === 0);
check('recovery parks the frame loop after returning to normal', rafQueue.length === 0 && intervals.size === 1, JSON.stringify({ queue: rafQueue.length, intervals: intervals.size }));
fakeVideos = [];

// --- idle behaviour with automatic relief deliberately off ----------------
reliefTree = renderOpenTree();
reliefSwitch = guardSwitchOf(reliefTree);
check('idle checks start from an enabled switch', Boolean(reliefSwitch) && reliefSwitch.props['aria-checked'] === true);
reliefSwitch.props.onClick();
check('turning automatic relief off in the panel releases normal state', storedOptions().autoGuard === false && !attributes.has('data-dsh-perf-guard') && monitor.getSnapshot().guard === 'normal');
const runBurst = (frames) => {
  for (let index = 0; index < frames; index += 1) {
    const pending = rafQueue.splice(0, rafQueue.length);
    clock += 16.7;
    pending.forEach((callback) => callback(clock));
  }
};
runBurst(2);
check('frame loop parks when relief is off and the panel closes', rafQueue.length === 0, rafQueue.length);
clock += 2000;
tickNow();
check('idle tick starts exactly one burst', rafQueue.length === 1, rafQueue.length);
runBurst(18);
check('idle burst is bounded, not a permanent loop', rafQueue.length === 0, rafQueue.length);
clock += 2000;
tickNow();
runBurst(18);
clock += 2000;
tickNow();
const idle = monitor.getSnapshot();
check('idle gap is not a dropped frame', idle.worstFrame < 200, idle.worstFrame);
check('idle bursts still report a healthy frame rate', idle.fps > 45, idle.fps);
check('disabled guard never writes relief attributes', !attributes.has('data-dsh-perf-guard') && idle.guard === 'normal');

// Restore the default-on choice for the render checks below.
reliefTree = renderOpenTree();
reliefSwitch = guardSwitchOf(reliefTree);
check('idle checks leave the relief switch visibly off', Boolean(reliefSwitch) && reliefSwitch.props['aria-checked'] === false);
reliefSwitch.props.onClick();
check('turning relief back on persists the preference', storedOptions().autoGuard === true && monitor.getSnapshot().guard === 'normal' && rafQueue.length === 1);

// -------------------------------------------------------------- render ---

const pillTree = PerfPill(injected);
const pillText = textOf(pillTree);
const pillChildren = pillTree.children[0].children.filter(Boolean);
// A healthy frame rate shows the gauge only: a permanent "60 fps" next to the
// restrained official pills reads like a game counter.
check('pill stays quiet at a healthy frame rate', pillText.trim() === '', JSON.stringify(pillText));
check('pill renders the gauge icon', pillChildren[0] && typeof pillChildren[0].type === 'function', pillChildren.length);
// Two 90 ms tasks is exactly the "stutters" case, so the status dot is up.
check('pill exposes a dialog affordance', pillTree.type === React.Fragment && pillTree.children[0].props['aria-haspopup'] === 'dialog');
check('pill has an accessible label', typeof pillTree.children[0].props['aria-label'] === 'string' && pillTree.children[0].props['aria-label'].startsWith('locale:'), pillTree.children[0].props['aria-label']);

// A label that carries the frame rate makes a screen reader announce a new
// value twice a second; render two very different frame rates and require the
// label to differ only by the state words, not by jittering numbers.
const pillWith = (fps, longestTask = 0, longTaskCount = 0, guard = 'normal') => PerfPill({
  t: injected.t,
  monitor: {
    subscribe: () => () => {},
    getSnapshot: () => ({ fps, guard, worstFrame: 16, longTaskCount, longestTask, rows: 3, nodes: 900, heap: 128, sampling: true }),
  },
});
const labelOf = (tree) => tree.children[0].props['aria-label'];
const stutterTree = pillWith(60, 180, 2);
const stutterChildren = stutterTree.children[0].children.filter(Boolean);
check('pill flags stutters with a dot', stutterChildren.some((node) => node.props && node.props.className === 'dpk-dot'), stutterChildren.length);
const healthyLabel = labelOf(pillWith(60));
const smoothLabel = labelOf(pillWith(58));
const slowLabel = labelOf(pillWith(20));
check('label ignores frame rate while healthy', healthyLabel === smoothLabel, healthyLabel + ' vs ' + smoothLabel);
const slowText = textOf(pillWith(20));
check('slow frame rate shows the number', slowText.includes('20'), JSON.stringify(slowText));
check('slow frame rate changes the label', slowLabel !== healthyLabel && slowLabel.includes('pill.aria.fps'), slowLabel);
const guardedTree = pillWith(60, 0, 0, 'focus');
const guardedLabel = labelOf(guardedTree);
check('pill visibly and accessibly reports automatic relief', textOf(guardedTree).includes('pill.guard.focus') && guardedLabel.includes('pill.aria.guard.focus') && guardedTree.children[0].props['data-guard'] === 'focus', guardedLabel);
check('healthy unguarded pill has no relief badge', !textOf(pillWith(60)).includes('pill.guard') && pillWith(60).children[0].props['data-guard'] === 'normal');

// The level state machine lives outside the renderer so the hysteresis can be
// driven directly: one bad window must not repaint, two must.
const { pillLevel } = moduleExports.__testing;
let step = { level: 'ok', streak: 0 };
step = pillLevel(step.level, 20, step.streak);
check('one bad window does not leave ok', step.level === 'ok' && step.streak === 1, JSON.stringify(step));
step = pillLevel(step.level, 20, step.streak);
check('two bad windows enter warn', step.level === 'warn' && step.streak === 0, JSON.stringify(step));
step = pillLevel(step.level, 35, step.streak);
check('35 fps stays warn (hysteresis)', step.level === 'warn', JSON.stringify(step));
step = pillLevel(step.level, 45, step.streak);
step = pillLevel(step.level, 45, step.streak);
check('two healthy windows leave warn', step.level === 'ok', JSON.stringify(step));
const paused = pillLevel('warn', null, 1);
check('a paused monitor does not resettle the level', paused.level === 'warn' && paused.streak === 0, JSON.stringify(paused));

// Render the panel the way the pill does when open, through the module's own
// translator so the Chinese copy is what a zh-CN user sees.
const anchorRef = { current: { getBoundingClientRect: () => ({ top: 700, right: 1200 }) } };
const translate = (key, params) => {
  const table = localeRegistrations[0].dict.zh;
  const template = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  return typeof template === 'string'
    ? template.replace(/\{(\w+)\}/g, (match, name) => (params && name in params ? String(params[name]) : match))
    : key;
};
// Locate the panel component through the installed component tree.
const panel = findAll(pillTree, (node) => typeof node.type === 'function' && node.type.name === 'PerfPanel');
check('panel is not mounted while closed', panel.length === 0, panel.length);

// The panel is a closure, so drive it through the pill's open state instead:
// patch useState to report open on the next call.
const realUseState = React.useState;
let stateCalls = 0;
React.useState = function useState(initial) {
  stateCalls += 1;
  // First call in PerfPill is `open`; force it open to mount the panel.
  if (stateCalls === 1) return [true, () => {}];
  return realUseState(initial);
};
const openPill = PerfPill(injected);
React.useState = realUseState;
const openPillText = textOf(openPill);
check('opened pill renders the panel', /locale:panel.title/.test(openPillText), JSON.stringify(openPillText.slice(0, 120)));
check('panel shows the headline frame rate', openPillText.includes('locale:metric.worst10'), openPillText.slice(0, 300));
check('panel shows the small metrics', ['locale:metric.rows', 'locale:metric.nodes', 'locale:metric.heap', 'locale:metric.inp', 'locale:metric.cls', 'locale:metric.scroll'].every((key) => openPillText.includes(key)), openPillText.slice(0, 300));
check('panel shows all switches', openPillText.includes('locale:opt.autoGuard') && openPillText.includes('locale:opt.rows') && openPillText.includes('locale:opt.blocks') && openPillText.includes('locale:opt.strict'));
check('panel shows the current automatic relief status', openPillText.includes('locale:guard.normal'));
check('panel shows the estimate input', openPillText.includes('locale:opt.estimate'));
check('panel shows the footer actions', openPillText.includes('locale:action.reset') && openPillText.includes('locale:action.copy'));
const expandedPill = expand(openPill);
const portals = findAll(expandedPill, (node) => node.type === 'portal');
check('panel portals to the document body', portals.length === 1 && portals[0].props.container === document.body, portals.length);
const panelNode = findAll(expandedPill, (node) => node.props && node.props['data-dsh-perf-panel'] === '1');
const labelledBy = panelNode[0] && panelNode[0].props['aria-labelledby'];
const titleNode = findAll(expandedPill, (node) => node.props && node.props.className === 'dpk-title');
check('panel is a labelled dialog', panelNode.length === 1 && panelNode[0].props.role === 'dialog' && panelNode[0].props.tabIndex === -1, panelNode.length);
check('dialog label points at its own title', typeof labelledBy === 'string' && labelledBy.length > 0 && titleNode.length === 1 && titleNode[0].props.id === labelledBy, labelledBy);
check('panel is positioned with numbers', Boolean(panelNode[0]) && typeof panelNode[0].props.style.right === 'string' && panelNode[0].props.style.right.endsWith('px'), panelNode[0] && panelNode[0].props.style.right);
const switches = findAll(expandedPill, (node) => node.props && node.props.role === 'switch');
check('all switches are real switches', switches.length === 4 && switches.every((node) => node.props['aria-checked'] === true || node.props['aria-checked'] === false), switches.length);
check('first switch controls automatic relief', switches[0] && switches[0].props['aria-label'] === 'locale:opt.autoGuard' && switches[0].props['aria-checked'] === true, switches[0] && switches[0].props['aria-label']);

// Chinese copy must be complete for every key the UI uses.
const usedKeys = [
  'pill.aria', 'pill.aria.slow', 'pill.aria.busy', 'pill.aria.fps',
  'panel.title', 'panel.close',
  'metric.worst10', 'metric.longTask.badge', 'metric.rows', 'metric.nodes', 'metric.heap',
  'metric.inp', 'metric.cls', 'metric.scroll',
  'unit.fps', 'unit.mb', 'unit.ms',
  'opt.rows', 'opt.rows.hint', 'opt.blocks', 'opt.blocks.hint', 'opt.strict', 'opt.strict.hint', 'opt.estimate', 'opt.estimate.hint',
  'opt.autoGuard', 'opt.autoGuard.hint', 'pill.aria.guard.calm', 'pill.aria.guard.focus', 'pill.aria.guard.restoring', 'pill.guard.calm', 'pill.guard.focus', 'pill.guard.restoring',
  'guard.normal', 'guard.calm', 'guard.focus', 'guard.restoring',
  'action.reset', 'action.copy', 'action.copied', 'action.copyFail',
];
const zh = localeRegistrations[0].dict.zh;
const en = localeRegistrations[0].dict.en;
const missingZh = usedKeys.filter((key) => typeof zh[key] !== 'string');
check('zh dictionary complete', missingZh.length === 0, missingZh.join(','));
const missingEn = usedKeys.filter((key) => typeof en[key] !== 'string');
check('en dictionary complete', missingEn.length === 0, missingEn.join(','));
check('dictionaries match key for key', Object.keys(zh).sort().join() === Object.keys(en).sort().join());
const dead = Object.keys(zh).filter((key) => !usedKeys.includes(key));
check('no dictionary entry is unused', dead.length === 0, dead.join(','));
// Every literal key the code asks for has to exist, and every dynamic family
// (pill.aria.*) has to be listed above.
const literalKeys = Array.from(source.matchAll(/\bt\('([a-z][\w.]*)'/g), (match) => match[1]).filter((key) => !key.endsWith('.'));
const unknown = Array.from(new Set(literalKeys)).filter((key) => typeof zh[key] !== 'string');
check('every literal translation key exists', unknown.length === 0, unknown.join(','));
const unlisted = Array.from(new Set(literalKeys)).filter((key) => !usedKeys.includes(key));
check('every literal translation key is declared', unlisted.length === 0, unlisted.join(','));
check('translate falls back to zh at runtime', translate('panel.title') === '性能监视', translate('panel.title'));
check('translate interpolates', translate('metric.worst10', { value: 120 }).includes('120'), translate('metric.worst10', { value: 120 }));

// ------------------------------------------------------------ teardown ---

const table = localeRegistrations[0].dict;
// Only fully translated locales are registered; the service falls back to en
// for the rest, so claiming ja/es/... support would just show English anyway.
check('locale ships only translated languages', Object.keys(table).every((key) => key === 'zh' || key === 'en'), Object.keys(table).join(','));

disposers.forEach((dispose) => dispose());
check('teardown clears the html flags', !attributes.has('data-dsh-perf') && !attributes.has('data-dsh-perf-rows') && !attributes.has('data-dsh-perf-strict') && !attributes.has('data-dsh-perf-blocks') && !attributes.has('data-dsh-perf-guard'));
check('teardown removes the row size variable', !styleProps.has('--dsh-perf-row-size'));
check('teardown removes the stylesheet', stylesheetTags.every((tag) => tag.parentNode === null));
check('teardown stops sampling', intervals.size === 0 && rafQueue.length === 0);
check('teardown cancels the pending calibration timer', timeouts.size === 0, [...timeouts.keys()].join(','));

console.log(failures === 0 ? '\nall checks passed' : '\n' + failures + ' check(s) failed');
process.exitCode = failures === 0 ? 0 : 1;
