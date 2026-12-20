/* Regression tests for the muse.ai usage adapter, bridge and model line.
   Fixtures mirror the fetchSubscriptionAction React Flight shape captured
   from a signed-in muse.ai session (Free plan, 2026-09-25) and the
   documented Power/Maximum/topup variants. */
const assert = require('assert');
const usage = require('../muse-usage.js');
const bridge = require('../muse-bridge.js');
const model = require('../muse-model.js');

let passed = 0;
const test = (label, fn) => { fn(); passed += 1; console.log('PASS ' + label); };

const FREE_SUB = {
  tier: { tierId: 'hatch_free', name: 'Muse Free', tierCode: 'HATCH_FREE', isPaid: false, rank: 0 },
  usage: { state: 'METERED', percentUsed: 28, resetsAt: 1790000000, quotaStatus: 'SUFFICIENT' },
  statusSubtitle: 'Weekly limit resets on Sep 28',
  usageRowLabel: 'Free plan',
  usageRowValueLabel: '28% used',
  billingSubtitle: null,
  topupBalance: 0,
  topupTotal: 0,
  topupRowLabel: 'Additional tokens',
  topupRowValueLabel: null,
  topupEligible: false,
  isEligibleToPurchase: null,
  entryPointCtaLabel: 'Upgrade',
  managementActions: { primaryCta: null, managementRows: [] },
  agreement: null
};

const flight = (sub) => `0:{"a":"$@1"}\n1:${JSON.stringify({ success: true, subscription: sub })}\n`;

test('parses the subscription out of React Flight text', () => {
  assert.deepStrictEqual(usage.parseFlightSubscription(flight(FREE_SUB)), FREE_SUB);
  assert.deepStrictEqual(
    usage.parseFlightSubscription(JSON.stringify({ success: true, subscription: FREE_SUB })),
    FREE_SUB
  );
  assert.strictEqual(usage.parseFlightSubscription('<html>landing</html>'), null);
  assert.strictEqual(usage.parseFlightSubscription(''), null);
});

test('normalizes Free weekly usage into a 7d secondary window, no top-up row', () => {
  const p = usage.normalizeSubscription(FREE_SUB);
  assert.strictEqual(p.site, 'muse');
  assert.strictEqual(p.plan_type, 'free');
  assert.strictEqual(p.rate_limit.primary_window, null);
  assert.deepStrictEqual(p.rate_limit.secondary_window, {
    used_percent: 28, limit_window_seconds: 604800, reset_at: 1790000000
  });
  assert.strictEqual(p.muse.topup_window, null);
  assert.strictEqual(p.muse.topup, null);
  assert.strictEqual(p.muse.unlimited, false);
});

test('Power plan with top-up: label percent wins, balance ratio is fallback', () => {
  const power = {
    ...FREE_SUB,
    tier: { tierId: 'product_tier_1', name: 'Power', tierCode: 'PRODUCT_TIER_1', isPaid: true, rank: 1 },
    usage: { state: 'METERED', percentUsed: 61.5, resetsAt: 1790604800000, quotaStatus: 'SUFFICIENT' },
    usageRowLabel: 'Power plan (196M tokens left)',
    usageRowValueLabel: '62% used',
    topupBalance: 30000000,
    topupTotal: 40000000,
    topupRowValueLabel: '10% used (1B tokens left)'
  };
  const p = usage.normalizeSubscription(power);
  assert.strictEqual(p.plan_type, 'power');
  // Millisecond resetsAt is converted to epoch seconds.
  assert.strictEqual(p.rate_limit.secondary_window.reset_at, 1790604800);
  assert.strictEqual(p.muse.topup_window.used_percent, 10);
  assert.strictEqual(p.muse.topup.valueLabel, '10% used (1B tokens left)');

  const noLabel = { ...power, topupRowValueLabel: null };
  assert.strictEqual(usage.normalizeSubscription(noLabel).muse.topup_window.used_percent, 25);
});

test('Maximum plan mapping and tokens-left label extraction', () => {
  const max = {
    ...FREE_SUB,
    tier: { tierId: 'product_tier_2', name: 'Maximum', tierCode: 'PRODUCT_TIER_2', isPaid: true, rank: 2 },
    usageRowLabel: 'Maximum plan (2.8B tokens left)'
  };
  const p = usage.normalizeSubscription(max);
  assert.strictEqual(p.plan_type, 'maximum');
  assert.strictEqual(model.tokensLeftLabel(p), '(2.8B tokens left)');
  assert.strictEqual(model.modelForPlan(p.plan_type, p.muse.isPaid), 'Muse Wonder');
});

test('unlimited usage reads as 0% used with no reset', () => {
  const p = usage.normalizeSubscription({
    ...FREE_SUB,
    usage: { state: 'UNLIMITED', percentUsed: null, resetsAt: null, quotaStatus: 'UNLIMITED' }
  });
  assert.strictEqual(p.muse.unlimited, true);
  assert.strictEqual(p.rate_limit.secondary_window.used_percent, 0);
  assert.ok(!('reset_at' in p.rate_limit.secondary_window));
});

test('missing percentUsed without unlimited state is not a reading', () => {
  assert.strictEqual(usage.normalizeSubscription({ ...FREE_SUB, usage: { state: 'METERED' } }), null);
  assert.strictEqual(usage.normalizeSubscription(null), null);
});

test('plan from tier code, name, then isPaid', () => {
  assert.strictEqual(usage.planFromTier({ tierCode: 'HATCH_FREE' }), 'free');
  assert.strictEqual(usage.planFromTier({ tierCode: 'PRODUCT_TIER_1' }), 'power');
  assert.strictEqual(usage.planFromTier({ tierCode: 'PRODUCT_TIER_2' }), 'maximum');
  assert.strictEqual(usage.planFromTier({ name: 'Muse Free' }), 'free');
  assert.strictEqual(usage.planFromTier({ isPaid: false }), 'free');
  assert.strictEqual(usage.planFromTier(null), '');
});

test('extracts the subscription action ID by export name', () => {
  const id = '4084e8001234567890abcdef1234567890abcd';
  const chunk = `x=createServerReference("${id}",callServer,void 0,findSourceMapURL,"fetchSubscriptionAction");`
    + 'y=createServerReference("1111111111111111111111111111111111111111",callServer,void 0,findSourceMapURL,"fetchSubscriptionPlansAction");';
  assert.strictEqual(usage.extractActionId(chunk), id);
  assert.strictEqual(usage.extractActionId('no action here'), '');
  assert.strictEqual(
    usage.extractActionId('createServerReference("2222222222222222222222222222222222222222",callServer,void 0,findSourceMapURL,"otherAction")'),
    ''
  );
});

test('extracts the action ID when the export name precedes it or the callee is aliased', () => {
  const id = '4084e8001234567890abcdef1234567890abcd';
  assert.strictEqual(
    usage.extractActionId(`"fetchSubscriptionAction":(0,r.createServerReference)("${id}",callServer)`),
    id
  );
  assert.strictEqual(
    usage.extractActionId(`x={name:"fetchSubscriptionAction",id:"${id}"}`),
    id
  );
  // The neighbouring plans action must not donate its ID.
  assert.strictEqual(
    usage.extractActionId('createServerReference("1111111111111111111111111111111111111111",callServer,void 0,findSourceMapURL,"fetchSubscriptionPlansAction")'),
    ''
  );
});

test('extracts chunk URLs from HTML, flight data and loader chunks', () => {
  const html = '<script src="/_next/static/chunks/abc-123.js"></script>'
    + '<script src="/_next/static/immutable/chunks/def456.js"></script>'
    + '["static/chunks/ghi-789.js","\\/_next\\/static\\/chunks\\/jkl.js"]'
    + '<script src="/_next/static/chunks/abc-123.js"></script>';
  assert.deepStrictEqual(usage.extractChunkUrls(html).sort(), [
    '/_next/static/chunks/abc-123.js',
    '/_next/static/chunks/ghi-789.js',
    '/_next/static/chunks/jkl.js',
    '/_next/static/immutable/chunks/def456.js'
  ]);
});

test('finds settings files through the Turbopack loader module table', () => {
  const appChunk = 'e.A(12345).then(({preloadHatchSettingsData:t})=>t())';
  const loaderChunk = 'x={1:e=>{},12345:e=>{e.v(t=>Promise.all(["static/chunks/settings-abc123.js","static/immutable/chunks/shared-def456.js"]))}}';
  assert.deepStrictEqual(
    usage.findSettingsLoaderPaths(`${appChunk}\n${loaderChunk}`),
    ['/_next/static/chunks/settings-abc123.js', '/_next/static/immutable/chunks/shared-def456.js']
  );
  assert.deepStrictEqual(usage.findSettingsLoaderPaths(appChunk), []);
  assert.deepStrictEqual(usage.findSettingsLoaderPaths(loaderChunk), []);
});

test('logged-out landing detection tolerates escaped flight JSON', () => {
  assert.strictEqual(usage.isLoggedOutHtml('{"prelude":{"user":{"kind":"loggedOut"}}}'), true);
  assert.strictEqual(usage.isLoggedOutHtml('{\\"kind\\":\\"loggedOut\\"}'), true);
  assert.strictEqual(usage.isLoggedOutHtml('{"kind":"signedIn"}'), false);
});

test('bridge only forwards subscription-looking replies', () => {
  assert.strictEqual(bridge.looksLikeSubscriptionText(flight(FREE_SUB)), true);
  assert.strictEqual(bridge.looksLikeSubscriptionText('{"percentUsed":1}'), false);
  assert.strictEqual(bridge.looksLikeSubscriptionText('hello'), false);
});

test('bridge reads next-action from Headers, arrays and plain objects', () => {
  const id = '4084e8001234567890abcdef1234567890abcd';
  assert.strictEqual(bridge.headerValue(new Headers({ 'next-action': id }), 'next-action'), id);
  assert.strictEqual(bridge.headerValue([['Next-Action', id]], 'next-action'), id);
  assert.strictEqual(bridge.headerValue({ 'NEXT-ACTION': id }, 'next-action'), id);
  assert.strictEqual(bridge.headerValue(null, 'next-action'), '');
});

test('bridge request info requires same-origin POST with an action ID', () => {
  const id = '4084e8001234567890abcdef1234567890abcd';
  const info = bridge.requestInfo('/', { method: 'POST', headers: { 'next-action': id } }, 'https://muse.ai');
  assert.deepStrictEqual(info, { sameOrigin: true, method: 'POST', actionId: id, bodyText: '' });
  const sub = bridge.requestInfo('/', {
    method: 'POST',
    headers: { 'next-action': id },
    body: '[{"includeAgreement":false}]'
  }, 'https://muse.ai');
  assert.strictEqual(bridge.isSubscriptionRequest(sub), true);
  assert.strictEqual(bridge.isSubscriptionRequest(info), false);
  const cross = bridge.requestInfo('https://example.com/', { method: 'POST', headers: {} }, 'https://muse.ai');
  assert.strictEqual(cross.sameOrigin, false);
});

test('model line is plan-inferred and labelled as such', () => {
  const free = usage.normalizeSubscription(FREE_SUB);
  const described = model.describePayload(free, 'zh');
  assert.strictEqual(described.name, 'Muse Spark');
  assert.strictEqual(described.plan, 'Free');
  assert.ok(described.title.includes('按套餐推断'));
  assert.strictEqual(model.modelForPlan('', null), '');
  assert.strictEqual(model.describePayload(null), null);
});

test('widget mounts on muse.ai with 7d / Extra rows', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');
  const widgetSrc = fs.readFileSync(path.join(__dirname, '..', 'widget.js'), 'utf8');

  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.parentElement = null;
      this.attributes = {};
      this._classes = new Set();
      this._text = '';
      this.hidden = false;
      this.offsetWidth = 304;
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
      this.dataset = {};
      const self = this;
      this.classList = {
        add: (...cls) => cls.forEach((c) => c && self._classes.add(c)),
        remove: (...cls) => cls.forEach((c) => self._classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !self._classes.has(c) : Boolean(force);
          if (on) self._classes.add(c); else self._classes.delete(c);
          return on;
        },
        contains: (c) => self._classes.has(c)
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text;
    }
    set textContent(v) { this.children = []; this._text = v == null ? '' : String(v); }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, child); else this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
    }
    contains(node) { return node === this || this.children.some((c) => c.nodeType === 1 && c.contains(node)); }
    closest(selector) {
      let node = this;
      while (node) {
        if (selector.startsWith('.') && node._classes?.has(selector.slice(1))) return node;
        node = node.parentElement;
      }
      return null;
    }
    addEventListener() {}
    matches() { return false; }
    getBoundingClientRect() { return { left: 12, top: 10, right: 316, bottom: 120, width: 304, height: 110 }; }
    querySelectorAll(selector) {
      const out = [];
      const selectors = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const matchesOne = (el, sel) => {
        if (sel.startsWith('.')) return el._classes.has(sel.slice(1));
        const attr = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attr) {
          const actual = el.getAttribute(attr[1]);
          return attr[2] === undefined ? actual != null : actual === attr[2];
        }
        return el.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (child.nodeType !== 1) continue;
          if (selectors.some((sel) => matchesOne(child, sel))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const documentElement = new FakeElement('html');
  const body = new FakeElement('body');
  documentElement.appendChild(body);
  const findById = (node, id) => {
    if (node.id === id) return node;
    for (const c of node.children || []) {
      if (c.nodeType === 1) { const hit = findById(c, id); if (hit) return hit; }
    }
    return null;
  };
  const handlers = {};
  const sandbox = {
    console, Math, Number, String, Boolean, Array, Object, Date, Promise, Set, Map, RegExp, JSON,
    navigator: { language: 'zh-CN' },
    location: { hostname: 'muse.ai', pathname: '/' },
    document: {
      readyState: 'complete',
      documentElement,
      body,
      createElement: (tag) => new FakeElement(tag),
      createElementNS: (ns, tag) => new FakeElement(tag),
      createTextNode: (text) => ({ nodeType: 3, textContent: String(text), parentElement: null }),
      getElementById: (id) => findById(documentElement, id),
      querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
      elementFromPoint: () => null,
      addEventListener: () => {}
    },
    chrome: {
      storage: {
        sync: { get: () => Promise.resolve({}), set: () => {} },
        local: { get: () => Promise.resolve({}), set: () => {} }
      }
    },
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)', display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (fn) => { fn(); return 1; },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    postMessage: () => {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(widgetSrc, sandbox, { filename: 'widget.js' });

  const host = sandbox.document.getElementById('yy-codex-usage-meter');
  assert.ok(host, 'widget root should mount on muse.ai');
  assert.strictEqual(host.querySelector('.yy-cum-title')?.textContent, 'Muse');

  const innerWindow = vm.runInNewContext('window', sandbox);
  const deliver = (payload) => handlers.message.forEach((fn) => fn({
    source: innerWindow,
    data: { source: 'yy-codex-usage-meter', type: 'YY_CODEX_USAGE_DATA', payload }
  }));

  // Free plan, no top-up: weekly row only, second row hidden.
  deliver(usage.normalizeSubscription(FREE_SUB));
  let rows = host.querySelectorAll('.yy-cum-row');
  assert.strictEqual(rows[0].querySelector('.yy-cum-label').textContent, '7d');
  assert.strictEqual(rows[0].querySelector('.yy-cum-percent').textContent, '72%');
  assert.strictEqual(rows[1].style.display, 'none');
  assert.strictEqual(host.querySelectorAll('.yy-cum-mini-label')[0].textContent, '7d');

  // With top-up balance: Extra row appears and never expires.
  deliver(usage.normalizeSubscription({
    ...FREE_SUB,
    topupBalance: 30000000,
    topupTotal: 40000000,
    topupRowValueLabel: '10% used (1B tokens left)'
  }));
  rows = host.querySelectorAll('.yy-cum-row');
  assert.strictEqual(rows[1].style.display, '');
  assert.strictEqual(rows[1].querySelector('.yy-cum-label').textContent, '额外');
  assert.strictEqual(rows[1].querySelector('.yy-cum-percent').textContent, '90%');
  assert.strictEqual(rows[1].querySelector('.yy-cum-reset').textContent, '不过期');
});

console.log(`\nAll muse tests passed (${passed})`);
