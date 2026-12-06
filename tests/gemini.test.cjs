/* Regression tests for the gemini.google.com usage adapter and model line.
   Fixtures mirror live jSf9Qc batchexecute payloads observed in late 2026. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const usage = require('../gemini-usage.js');
const model = require('../gemini-model.js');

let passed = 0;
const test = (label, fn) => { fn(); passed += 1; console.log('PASS ' + label); };

const ENVELOPE_USED = `)]}'

200
[["wrb.fr","jSf9Qc","[2,[[373,0.38,1,[[1780432870,316087000]],null,null,600],[11869,0.01873998,2,[[1781019670,316166000]],null,null,12096]],false]",null,null,null,"generic"],["di",30]]
25
[["e",4,null,null,200]]`;

const ENVELOPE_EMPTY_WORKSPACE = `)]}'

103
[["wrb.fr","jSf9Qc",null,null,null,[7],"generic"],["di",39]]`;

test('extracts session tokens from Gemini /app HTML', () => {
  const html = '{"SNlM0e":"AJvZy_test:123","cfb2h":"boq_assistant_20261130","FdrFJe":"-987654"}';
  assert.deepStrictEqual(usage.extractTokensFromHtml(html), {
    at: 'AJvZy_test:123',
    bl: 'boq_assistant_20261130',
    sid: '-987654'
  });
});

test('parses jSf9Qc batchexecute envelope into 5h and 7d windows', () => {
  const extracted = usage.extractBatchRpc(ENVELOPE_USED);
  assert.strictEqual(extracted.found, true);
  const p = usage.normalizeUsage(extracted.payload);
  assert.strictEqual(p.site, 'gemini');
  assert.strictEqual(p.plan_type, 'pro');
  assert.deepStrictEqual(p.rate_limit.primary_window, {
    used_percent: 37.8,
    limit_window_seconds: 18000,
    reset_at: 1780432870
  });
  assert.deepStrictEqual(p.rate_limit.secondary_window, {
    used_percent: 1.9,
    limit_window_seconds: 604800,
    reset_at: 1781019670
  });
});

test('falls back to index1 fraction when explicit cap (index6) is absent', () => {
  const p = usage.normalizeUsage([1, [[373, 0.38, 1, [[1780432870, 0]]]], false]);
  assert.strictEqual(p.plan_type, 'free');
  assert.strictEqual(p.rate_limit.primary_window.used_percent, 38);
  assert.strictEqual(p.rate_limit.secondary_window, null);
});

test('handles weekly-first ordering and ignores AI credits row (periodType 3)', () => {
  const p = usage.normalizeUsage([
    6,
    [
      [9000, null, 2, [[1796255094, 0]], null, null, 12096],
      [600, 0, 1, [[1795668294, 0]], null, null, 600],
      [120.5, null, 3]
    ],
    true
  ]);
  assert.strictEqual(p.plan_type, 'ultra');
  assert.strictEqual(p.rate_limit.primary_window.used_percent, 0);
  assert.strictEqual(p.rate_limit.secondary_window.used_percent, 25.6);
  assert.strictEqual(p.gemini.useOverage, true);
});

test('clamps out-of-range utilization safely to 0..100', () => {
  assert.strictEqual(usage.utilizationPercent([700, 0, 1, [], null, null, 600]), 0);
  assert.strictEqual(usage.utilizationPercent([-10, 1.5, 1, [], null, null, 600]), 100);
});

test('empty workspace payload returns null payload with rpcError code', () => {
  const res = usage.extractBatchRpc(ENVELOPE_EMPTY_WORKSPACE);
  assert.strictEqual(res.found, true);
  assert.strictEqual(res.payload, null);
  assert.strictEqual(res.rpcError, 7);
  assert.strictEqual(usage.normalizeUsage([2, null, false]), null);
});

test('account prefix and chat id parsing support /u/N and /gem routes', () => {
  assert.strictEqual(usage.accountPrefixFromPath('/u/2/app/abcdef123456'), '/u/2');
  assert.strictEqual(usage.accountPrefixFromPath('/app'), '');
  assert.strictEqual(model.accountIndexFromPath('/u/3/app'), 3);
  assert.strictEqual(model.chatIdFromPath('/u/1/app/1a2b3c4d5e6f'), '1a2b3c4d5e6f');
  assert.strictEqual(model.chatIdFromPath('/gem/coding-partner/deadbeef01'), 'deadbeef01');
  assert.strictEqual(model.chatIdFromPath('/app'), '');
  assert.strictEqual(model.formatPlanLabel('ultra'), 'Ultra');
});

test('Gemini scripts and widget avoid innerHTML/outerHTML/insertAdjacentHTML', () => {
  for (const file of ['widget.js', 'gemini-usage.js', 'gemini-model.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.strictEqual(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(src), false, `${file} uses unsafe HTML sink`);
  }
});

test('widget mounts on Gemini under strict Trusted Types enforcement', () => {
  const widgetSrc = fs.readFileSync(path.join(__dirname, '..', 'widget.js'), 'utf8');

  const splitClasses = (val) => String(val || '').trim().split(/\s+/).filter(Boolean);
  const toCamel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

  class StrictElement {
    constructor(tagName, namespaceURI = 'http://www.w3.org/1999/xhtml') {
      this.tagName = String(tagName).toUpperCase();
      this.namespaceURI = namespaceURI;
      this.nodeType = 1;
      this.children = [];
      this.parentElement = null;
      this.attributes = {};
      this._classes = new Set();
      this._text = '';
      this.hidden = false;
      this.offsetWidth = 304;
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; }
      };
      this.dataset = new Proxy({}, {
        get: (t, k) => t[k],
        set: (t, k, v) => { t[k] = String(v); return true; }
      });
      this.classList = {
        add: (...cls) => cls.forEach((c) => c && this._classes.add(c)),
        remove: (...cls) => cls.forEach((c) => this._classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (on) this._classes.add(c); else this._classes.delete(c);
          return on;
        },
        contains: (c) => this._classes.has(c)
      };
    }
    set innerHTML(_v) {
      throw new TypeError("Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.");
    }
    set outerHTML(_v) {
      throw new TypeError("Failed to set the 'outerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.");
    }
    insertAdjacentHTML() {
      throw new TypeError("Failed to execute 'insertAdjacentHTML' on 'Element': This document requires 'TrustedHTML' assignment.");
    }
    get className() { return Array.from(this._classes).join(' '); }
    set className(val) { this._classes = new Set(splitClasses(val)); }
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join('');
      return this._text;
    }
    set textContent(val) {
      this.children = [];
      this._text = val == null ? '' : String(val);
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes[k] = str;
      if (k === 'id') this.id = str;
      else if (k === 'class') this.className = str;
      else if (k === 'hidden') this.hidden = true;
      else if (k.startsWith('data-')) this.dataset[toCamel(k.slice(5))] = str;
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
    appendChild(child) {
      if (!child) return child;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      const idx = this.children.indexOf(ref);
      child.parentElement = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    contains(node) {
      if (node === this) return true;
      return this.children.some((c) => c.nodeType === 1 && c.contains(node));
    }
    addEventListener() {}
    matches() { return false; }
    closest() { return null; }
    getBoundingClientRect() { return { left: 12, top: 10, right: 316, bottom: 120, width: 304, height: 110 }; }
    querySelectorAll(selector) {
      const out = [];
      const selectors = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const matchesOne = (el, sel) => {
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (attrMatch) {
          const [, name, expected] = attrMatch;
          const actual = el.getAttribute(name);
          return expected === undefined ? actual != null : actual === expected;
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

  const documentElement = new StrictElement('html');
  const body = new StrictElement('body');
  documentElement.appendChild(body);

  const fakeDoc = {
    readyState: 'complete',
    documentElement,
    body,
    createElement: (tag) => new StrictElement(tag),
    createElementNS: (ns, tag) => new StrictElement(tag, ns),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), parentElement: null }),
    getElementById: (id) => {
      const find = (node) => {
        if (node.id === id) return node;
        for (const c of node.children || []) {
          if (c.nodeType === 1) {
            const hit = find(c);
            if (hit) return hit;
          }
        }
        return null;
      };
      return find(documentElement);
    },
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    elementFromPoint: () => null,
    addEventListener: () => {}
  };

  const sandbox = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Date,
    Promise,
    Set,
    Map,
    RegExp,
    JSON,
    navigator: { language: 'zh-CN' },
    location: { hostname: 'gemini.google.com', pathname: '/app' },
    document: fakeDoc,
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
    addEventListener: () => {},
    postMessage: () => {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(widgetSrc, sandbox, { filename: 'widget.js' });

  const host = fakeDoc.getElementById('yy-codex-usage-meter');
  assert.ok(host, 'widget root should be mounted under Trusted Types');
  assert.strictEqual(host.querySelector('.yy-cum-title')?.textContent, 'Gemini');
  assert.strictEqual(host.querySelectorAll('.yy-cum-row').length, 2);
  assert.ok(host.querySelector('.yy-cum-settings-panel'));
  assert.ok(host.querySelector('.yy-cum-minimize-button'));
  assert.ok(host.querySelector('.yy-cum-settings-button'));
  assert.ok(host.querySelector('.yy-cum-mini-button'));
  assert.strictEqual(host.querySelectorAll('svg').length, 2);
});

console.log(`\nAll gemini tests passed (${passed})`);
