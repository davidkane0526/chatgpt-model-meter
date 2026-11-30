/* Regression tests for the claude.ai usage adapter and model line.
   Fixtures mirror the field shapes observed on claude.ai on 2026-11-30. */
const assert = require('assert');
const usage = require('../claude-usage.js');
const model = require('../claude-model.js');

let passed = 0;
const test = (label, fn) => { fn(); passed += 1; console.log('PASS ' + label); };

const LIVE_USAGE = {
  five_hour: { utilization: 3, resets_at: '2026-11-30T09:20:00.348179+00:00', limit_dollars: null, used_dollars: null },
  seven_day: { utilization: 14, resets_at: '2026-12-01T18:00:00.348200+00:00', limit_dollars: null, used_dollars: null },
  seven_day_opus: null,
  seven_day_sonnet: null,
  amber_cistern: null,
  limits: [
    { group: 'session', kind: 'session', percent: 3, resets_at: '2026-11-30T09:20:00.348179+00:00', severity: 'normal', is_active: false, scope: null },
    { group: 'weekly', kind: 'weekly_all', percent: 14, resets_at: '2026-12-01T18:00:00.348200+00:00', severity: 'normal', is_active: true, scope: null }
  ],
  seven_day_breakdown: {
    as_of: '2026-11-30T05:00:00Z',
    rows: [
      { key: 'claude_code', display_name: 'Claude Code', percent: 6, percent_of_limit: 1 },
      { key: 'cowork', display_name: 'Cowork', percent: 94, percent_of_limit: 13 }
    ]
  }
};

test('normalizes five_hour into a 5h Codex-style primary window', () => {
  const p = usage.normalizeUsage(LIVE_USAGE, 'pro');
  assert.strictEqual(p.site, 'claude');
  assert.strictEqual(p.plan_type, 'pro');
  assert.deepStrictEqual(p.rate_limit.primary_window, {
    used_percent: 3, limit_window_seconds: 18000, reset_at: Math.floor(Date.parse('2026-11-30T09:20:00.348Z') / 1000)
  });
});

test('normalizes seven_day into a 7d secondary window', () => {
  const w = usage.normalizeUsage(LIVE_USAGE).rate_limit.secondary_window;
  assert.strictEqual(w.used_percent, 14);
  assert.strictEqual(w.limit_window_seconds, 604800);
  assert.strictEqual(w.reset_at, Math.floor(Date.parse('2026-12-01T18:00:00.348Z') / 1000));
});

test('keeps 7d breakdown rows and normal severity', () => {
  const c = usage.normalizeUsage(LIVE_USAGE).claude;
  assert.strictEqual(c.severity, 'normal');
  assert.deepStrictEqual(c.breakdown.map((r) => r.key), ['claude_code', 'cowork']);
  assert.strictEqual(c.breakdown[1].percentOfLimit, 13);
});

test('falls back to limits[] when five_hour/seven_day are absent', () => {
  const p = usage.normalizeUsage({ five_hour: null, seven_day: null, limits: [
    { kind: 'session', percent: 40, resets_at: '2026-11-30T10:00:00Z', severity: 'warning' },
    { kind: 'weekly_all', percent: 70, resets_at: '2026-12-02T10:00:00Z', severity: 'normal' }
  ] });
  assert.strictEqual(p.rate_limit.primary_window.used_percent, 40);
  assert.strictEqual(p.rate_limit.secondary_window.used_percent, 70);
  assert.strictEqual(p.claude.severity, 'warning');
});

test('returns null when no window has a numeric utilization', () => {
  assert.strictEqual(usage.normalizeUsage({ five_hour: { utilization: null }, seven_day: null, limits: [] }), null);
  assert.strictEqual(usage.normalizeUsage(null), null);
});

test('missing resets_at leaves reset_at out instead of NaN', () => {
  const w = usage.normalizeUsage({ five_hour: { utilization: 5, resets_at: null } }).rate_limit.primary_window;
  assert.ok(!('reset_at' in w));
});

test('plan from capabilities', () => {
  assert.strictEqual(usage.planFromCapabilities(['chat', 'claude_pro']), 'pro');
  assert.strictEqual(usage.planFromCapabilities(['chat', 'claude_max']), 'max');
  assert.strictEqual(usage.planFromCapabilities(['chat']), 'free');
  assert.strictEqual(usage.planFromCapabilities(null), '');
});

test('org selection prefers lastActiveOrg cookie', () => {
  const orgs = [{ uuid: 'a', capabilities: ['api'] }, { uuid: 'b', capabilities: ['chat'] }, { uuid: 'c', capabilities: ['chat'] }];
  assert.strictEqual(usage.pickOrg(orgs, 'c').uuid, 'c');
  assert.strictEqual(usage.pickOrg(orgs, '').uuid, 'b');
  assert.strictEqual(usage.readCookie('lastActiveOrg', 'x=1; lastActiveOrg=abc-123; y=2'), 'abc-123');
});

test('friendly Claude model names', () => {
  assert.strictEqual(model.friendlyClaudeModel('claude-opus-5-5'), 'Opus 5.5');
  assert.strictEqual(model.friendlyClaudeModel('claude-sonnet-4-20250514'), 'Sonnet 4');
  assert.strictEqual(model.friendlyClaudeModel('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.strictEqual(model.friendlyClaudeModel('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
  assert.strictEqual(model.friendlyClaudeModel('claude-fable-5-2'), 'Fable 5.2');
  assert.strictEqual(model.friendlyClaudeModel('mystery-model'), 'mystery-model');
});

test('describes conversation model, effort and thinking', () => {
  const conv = { model: 'claude-opus-5-5', settings: { effort_level: 'medium', thinking_mode: 'auto' }, effective_thinking_mode: 'auto' };
  assert.deepStrictEqual(model.describeConversation(conv, 'zh'), { slug: 'claude-opus-5-5', name: 'Opus 5.5', effort: '中等', thinking: '自动' });
  assert.deepStrictEqual(model.describeConversation(conv, 'en'), { slug: 'claude-opus-5-5', name: 'Opus 5.5', effort: 'Medium', thinking: 'auto' });
});

test('conversation id only from /chat/<uuid>', () => {
  assert.strictEqual(model.conversationIdFromPath('/chat/bce7726a-5383-46df-a50d-9df119de72d2'), 'bce7726a-5383-46df-a50d-9df119de72d2');
  assert.strictEqual(model.conversationIdFromPath('/new'), '');
  assert.strictEqual(model.conversationIdFromPath('/chat/not-a-uuid'), '');
});

console.log(`\nAll claude tests passed (${passed})`);
