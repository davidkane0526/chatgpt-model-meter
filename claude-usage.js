(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // claude.ai usage adapter (ISOLATED world).
  // Reads same-origin, cookie-authenticated endpoints only:
  //   GET /api/organizations             -> org uuid + capabilities (plan)
  //   GET /api/organizations/{uuid}/usage -> five_hour / seven_day / limits[]
  // and answers widget.js with the same message protocol and payload shape that
  // bridge.js produces for ChatGPT, so the widget itself stays site-agnostic.

  const SOURCE_OUT = 'yy-codex-usage-meter';
  const SOURCE_IN = 'yy-codex-usage-widget';
  const MESSAGE_DATA = 'YY_CODEX_USAGE_DATA';
  const MESSAGE_ERROR = 'YY_CODEX_USAGE_ERROR';
  const MESSAGE_REQUEST = 'YY_CODEX_USAGE_REQUEST';
  const POLL_MS = 60_000;
  const FIVE_HOUR_S = 18_000;
  const SEVEN_DAY_S = 604_800;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  function toEpochSeconds(iso) {
    if (typeof iso !== 'string' || !iso) return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }

  function toWindow(used, resetsAt, seconds) {
    const usedPercent = num(used);
    if (usedPercent == null) return null;
    const out = { used_percent: usedPercent, limit_window_seconds: seconds };
    const resetAt = toEpochSeconds(resetsAt);
    if (resetAt != null) out.reset_at = resetAt;
    return out;
  }

  function fromLimits(limits, kinds) {
    if (!Array.isArray(limits)) return null;
    return limits.find((l) => l && kinds.includes(l.kind) && num(l.percent) != null) || null;
  }

  // Claude reports *used* utilization (0-100). widget.js expects Codex-style
  // { used_percent, limit_window_seconds, reset_at(epoch s) } windows.
  function normalizeUsage(usage, plan) {
    if (!usage || typeof usage !== 'object') return null;
    const fiveSrc = usage.five_hour && num(usage.five_hour.utilization) != null
      ? { used: usage.five_hour.utilization, resets: usage.five_hour.resets_at }
      : (() => { const l = fromLimits(usage.limits, ['session', 'five_hour']); return l && { used: l.percent, resets: l.resets_at }; })();
    const weekSrc = usage.seven_day && num(usage.seven_day.utilization) != null
      ? { used: usage.seven_day.utilization, resets: usage.seven_day.resets_at }
      : (() => { const l = fromLimits(usage.limits, ['weekly_all', 'weekly', 'seven_day']); return l && { used: l.percent, resets: l.resets_at }; })();

    const primary = fiveSrc ? toWindow(fiveSrc.used, fiveSrc.resets, FIVE_HOUR_S) : null;
    const secondary = weekSrc ? toWindow(weekSrc.used, weekSrc.resets, SEVEN_DAY_S) : null;
    if (!primary && !secondary) return null;

    const breakdown = Array.isArray(usage.seven_day_breakdown?.rows)
      ? usage.seven_day_breakdown.rows
        .filter((r) => r && typeof r.key === 'string')
        .map((r) => ({ key: r.key, label: String(r.display_name || r.key), percent: num(r.percent), percentOfLimit: num(r.percent_of_limit) }))
      : [];
    const severity = Array.isArray(usage.limits)
      ? usage.limits.map((l) => l?.severity).find((s) => s && s !== 'normal') || 'normal'
      : 'normal';

    return {
      site: 'claude',
      plan_type: plan || '',
      rate_limit: { primary_window: primary, secondary_window: secondary },
      claude: { severity, breakdown }
    };
  }

  function planFromCapabilities(capabilities) {
    if (!Array.isArray(capabilities)) return '';
    const caps = capabilities.map((c) => String(c).toLowerCase());
    for (const [cap, label] of [['claude_max', 'max'], ['claude_pro', 'pro'], ['raven', 'team'], ['enterprise', 'enterprise']]) {
      if (caps.some((c) => c === cap || c.startsWith(`${cap}_`))) return label;
    }
    return caps.includes('chat') ? 'free' : '';
  }

  function readCookie(name, cookieString) {
    const m = String(cookieString || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function pickOrg(orgs, preferredUuid) {
    if (!Array.isArray(orgs) || !orgs.length) return null;
    return orgs.find((o) => o?.uuid === preferredUuid)
      || orgs.find((o) => Array.isArray(o?.capabilities) && o.capabilities.includes('chat'))
      || orgs[0];
  }

  function start() {
    if (window.__YY_CLAUDE_USAGE__) return;
    window.__YY_CLAUDE_USAGE__ = true;

    let org = null;
    let lastPayload = null;
    let lastFetchAt = 0;
    let inFlight = null;
    let retryTimer = 0;

    const post = (type, extra) => window.postMessage({ source: SOURCE_OUT, type, ...extra }, '*');

    async function getJson(path) {
      const res = await fetch(path, { credentials: 'include', cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    async function resolveOrg() {
      const preferred = readCookie('lastActiveOrg', document.cookie);
      if (org && (!preferred || org.uuid === preferred)) return org;
      const picked = pickOrg(await getJson('/api/organizations'), preferred);
      if (!picked || !UUID.test(String(picked.uuid))) throw new Error('no claude.ai organization');
      org = { uuid: picked.uuid, plan: planFromCapabilities(picked.capabilities) };
      return org;
    }

    async function refresh(force) {
      if (!force && lastPayload && Date.now() - lastFetchAt < POLL_MS) { post(MESSAGE_DATA, { payload: lastPayload, fetchedAt: lastFetchAt }); return lastPayload; }
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          const o = await resolveOrg();
          const payload = normalizeUsage(await getJson(`/api/organizations/${o.uuid}/usage`), o.plan);
          if (!payload) throw new Error('usage response missing five_hour/seven_day');
          lastPayload = payload; lastFetchAt = Date.now();
          post(MESSAGE_DATA, { payload, fetchedAt: lastFetchAt });
          window.dispatchEvent(new CustomEvent('yy-claude-usage-refreshed'));
          return payload;
        } catch (error) {
          if (/HTTP 40[13]/.test(String(error?.message))) org = null;
          post(MESSAGE_ERROR, { message: error?.message || 'Unable to read Claude usage' });
          throw error;
        }
      })().finally(() => { inFlight = null; });
      return inFlight;
    }

    const scheduleRetry = () => { clearTimeout(retryTimer); retryTimer = setTimeout(() => refresh(true).catch(() => {}), 5_000); };

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (event.source !== window || data?.source !== SOURCE_IN || data.type !== MESSAGE_REQUEST) return;
      refresh(Boolean(data.force)).catch(scheduleRetry);
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastFetchAt >= POLL_MS) refresh(true).catch(scheduleRetry);
    });
    // A finished reply changes usage; claude-model.js signals turn completion.
    window.addEventListener('yy-claude-turn-finished', () => setTimeout(() => refresh(true).catch(() => {}), 2_000));

    setTimeout(() => refresh(true).catch(scheduleRetry), 1_000);
    setInterval(() => { if (!document.hidden) refresh(false).catch(() => {}); }, POLL_MS);
  }

  return { normalizeUsage, planFromCapabilities, readCookie, pickOrg, toEpochSeconds, start };
});
