/* Regression tests for the gemini.google.com usage adapter and model line.
   Fixtures mirror live jSf9Qc batchexecute payloads observed in late 2026. */
const assert = require('assert');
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

console.log(`\nAll gemini tests passed (${passed})`);
