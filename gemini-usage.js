(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // gemini.google.com usage adapter (ISOLATED world).
  // Calls Gemini's same-origin batchexecute RPC `jSf9Qc` (backing /usage) using
  // page session tokens extracted from [/u/N]/app HTML, then normalizes the
  // 5-hour and 7-day windows into the Codex-style payload expected by widget.js.

  const SOURCE_OUT = 'yy-codex-usage-meter';
  const SOURCE_IN = 'yy-codex-usage-widget';
  const MESSAGE_DATA = 'YY_CODEX_USAGE_DATA';
  const MESSAGE_ERROR = 'YY_CODEX_USAGE_ERROR';
  const MESSAGE_REQUEST = 'YY_CODEX_USAGE_REQUEST';
  const RPC_ID = 'jSf9Qc';
  const POLL_MS = 60_000;
  const TOKEN_TTL_MS = 25 * 60_000;
  const FIVE_HOUR_S = 18_000;
  const SEVEN_DAY_S = 604_800;

  const TIER_PLAN = { 1: 'free', 2: 'pro', 3: 'ultra', 4: 'plus', 6: 'ultra' };

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const clampPct = (v) => Math.min(100, Math.max(0, Math.round(v * 10) / 10));

  function accountPrefixFromPath(pathname) {
    const m = String(pathname || '').match(/^\/u\/(\d+)(?:\/|$)/);
    return m ? `/u/${m[1]}` : '';
  }

  function extractTokensFromHtml(html) {
    const src = String(html || '');
    const grab = (key) => {
      const m = src.match(new RegExp(`"${key}":"([^"]*)"`));
      return m ? m[1] : '';
    };
    return {
      at: grab('SNlM0e'),
      bl: grab('cfb2h'),
      sid: grab('FdrFJe')
    };
  }

  // Parses Google batchexecute chunked response for a specific rpcid.
  function extractBatchRpc(raw, rpcId = RPC_ID) {
    const text = String(raw || '').replace(/^\)\]\}'\s*\n?/, '');
    let found = false;
    let rpcError = null;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('[')) continue;
      let envelope;
      try { envelope = JSON.parse(trimmed); } catch { continue; }
      if (!Array.isArray(envelope)) continue;
      for (const row of envelope) {
        if (!Array.isArray(row) || row[0] !== 'wrb.fr' || row[1] !== rpcId) continue;
        found = true;
        if (typeof row[2] === 'string' && row[2]) {
          try {
            return { found: true, payload: JSON.parse(row[2]), rpcError: null };
          } catch {
            return { found: true, payload: null, rpcError: 'invalid_json' };
          }
        }
        if (Array.isArray(row[5]) && row[5][0] != null) rpcError = row[5][0];
      }
    }
    return { found, payload: null, rpcError };
  }

  function planFromTierCode(code) {
    const n = num(code);
    return n != null && TIER_PLAN[n] ? TIER_PLAN[n] : '';
  }

  // Newer jSf9Qc rows include explicit window cap at index 6; fall back to the
  // 0..1 utilization fraction at index 1 when cap is absent.
  function utilizationPercent(row) {
    if (!Array.isArray(row)) return null;
    const remaining = num(row[0]);
    const cap = num(row[6]);
    if (cap != null && cap > 0 && remaining != null) {
      return clampPct(((cap - remaining) / cap) * 100);
    }
    const fraction = num(row[1]);
    if (fraction != null) return clampPct(fraction * 100);
    return null;
  }

  function toWindow(row, seconds) {
    const usedPercent = utilizationPercent(row);
    if (usedPercent == null) return null;
    const out = { used_percent: usedPercent, limit_window_seconds: seconds };
    const resetSec = num(row?.[3]?.[0]?.[0]);
    if (resetSec != null && resetSec > 0) out.reset_at = Math.floor(resetSec);
    return out;
  }

  // Normalizes decoded jSf9Qc payload into the site-agnostic widget.js contract.
  function normalizeUsage(payload) {
    if (!Array.isArray(payload) || !payload.length) return null;
    const tierCode = num(payload[0]);
    const rows = Array.isArray(payload[1]) ? payload[1] : [];
    let primary = null;
    let secondary = null;

    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const periodType = num(row[2]);
      if (periodType === 1) primary = toWindow(row, FIVE_HOUR_S);
      else if (periodType === 2) secondary = toWindow(row, SEVEN_DAY_S);
    }

    if (!primary && !secondary) return null;

    return {
      site: 'gemini',
      plan_type: planFromTierCode(tierCode),
      rate_limit: { primary_window: primary, secondary_window: secondary },
      gemini: { tierCode, useOverage: Boolean(payload[2]) }
    };
  }

  function start() {
    if (window.__YY_GEMINI_USAGE__) return;
    window.__YY_GEMINI_USAGE__ = true;

    let tokenCache = null; // { prefix, at, bl, sid, fetchedAt }
    let lastPayload = null;
    let lastPrefix = '';
    let lastFetchAt = 0;
    let inFlight = null;
    let retryTimer = 0;
    let reqId = Math.floor(Math.random() * 9000) + 1000;

    const post = (type, extra) => window.postMessage({ source: SOURCE_OUT, type, ...extra }, '*');

    async function resolveTokens(prefix, force) {
      if (
        !force &&
        tokenCache &&
        tokenCache.prefix === prefix &&
        Date.now() - tokenCache.fetchedAt < TOKEN_TTL_MS
      ) {
        return tokenCache;
      }
      const res = await fetch(`${prefix}/app`, { credentials: 'include', cache: 'no-store' });
      if (res.status === 401 || res.status === 403) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const tokens = extractTokensFromHtml(await res.text());
      if (!tokens.at) throw new Error('Gemini session token missing (signed out?)');
      tokenCache = { prefix, ...tokens, fetchedAt: Date.now() };
      return tokenCache;
    }

    async function callUsageRpc(prefix, tokens) {
      reqId += 100_000;
      const qs = new URLSearchParams({
        rpcids: RPC_ID,
        'source-path': '/usage',
        hl: 'en',
        _reqid: String(reqId),
        rt: 'c'
      });
      if (tokens.bl) qs.set('bl', tokens.bl);
      if (tokens.sid) qs.set('f.sid', tokens.sid);

      const body = new URLSearchParams({
        'f.req': JSON.stringify([[[RPC_ID, '[]', null, 'generic']]]),
        at: tokens.at
      });
      const res = await fetch(`${prefix}/_/BardChatUi/data/batchexecute?${qs}`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'x-same-domain': '1'
        },
        body
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      const parsed = extractBatchRpc(await res.text(), RPC_ID);
      if (!parsed.found || !parsed.payload) {
        const detail = parsed.rpcError != null ? ` (RPC ${parsed.rpcError})` : '';
        throw new Error(`No Gemini usage windows for this account${detail}`);
      }
      const normalized = normalizeUsage(parsed.payload);
      if (!normalized) throw new Error('Gemini usage response has no 5h/7d windows');
      return normalized;
    }

    async function refresh(force) {
      const prefix = accountPrefixFromPath(location.pathname);
      if (
        !force &&
        lastPayload &&
        lastPrefix === prefix &&
        Date.now() - lastFetchAt < POLL_MS
      ) {
        post(MESSAGE_DATA, { payload: lastPayload, fetchedAt: lastFetchAt });
        return lastPayload;
      }
      if (inFlight) return inFlight;

      inFlight = (async () => {
        try {
          let tokens = await resolveTokens(prefix, false);
          let payload;
          try {
            payload = await callUsageRpc(prefix, tokens);
          } catch (err) {
            if (err?.status === 400 || err?.status === 401 || err?.status === 403) {
              tokens = await resolveTokens(prefix, true);
              payload = await callUsageRpc(prefix, tokens);
            } else {
              throw err;
            }
          }
          lastPayload = payload;
          lastPrefix = prefix;
          lastFetchAt = Date.now();
          post(MESSAGE_DATA, { payload, fetchedAt: lastFetchAt });
          window.dispatchEvent(new CustomEvent('yy-gemini-usage-refreshed', { detail: payload }));
          return payload;
        } catch (error) {
          if (/HTTP 40[013]/.test(String(error?.message))) tokenCache = null;
          post(MESSAGE_ERROR, { message: error?.message || 'Unable to read Gemini usage' });
          throw error;
        }
      })().finally(() => { inFlight = null; });

      return inFlight;
    }

    const scheduleRetry = () => {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => refresh(true).catch(() => {}), 5_000);
    };

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (event.source !== window || data?.source !== SOURCE_IN || data.type !== MESSAGE_REQUEST) return;
      refresh(Boolean(data.force)).catch(scheduleRetry);
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastFetchAt >= POLL_MS) {
        refresh(true).catch(scheduleRetry);
      }
    });

    // A completed reply updates compute usage shortly after stream close.
    window.addEventListener('yy-gemini-turn-finished', () => {
      setTimeout(() => refresh(true).catch(() => {}), 2_500);
    });

    setTimeout(() => refresh(true).catch(scheduleRetry), 1_000);
    setInterval(() => { if (!document.hidden) refresh(false).catch(() => {}); }, POLL_MS);
  }

  return {
    accountPrefixFromPath,
    extractTokensFromHtml,
    extractBatchRpc,
    planFromTierCode,
    utilizationPercent,
    normalizeUsage,
    start
  };
});
