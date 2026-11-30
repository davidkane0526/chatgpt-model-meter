(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof window !== 'undefined' && root === window) api.start();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // claude.ai model line (ISOLATED world).
  // claude.ai sends messages over a binary Connect-RPC stream, so instead of
  // sniffing traffic this reads the conversation's REST record:
  //   GET /api/organizations/{org}/chat_conversations/{id}
  //     -> model, settings.effort_level, settings.thinking_mode, effective_thinking_mode
  // plus the composer's model selector label (what the next message will use).

  const HOST_ID = 'yy-codex-usage-meter';
  const BLOCK_ID = 'yy-claude-model';
  const DISPLAY_SETTINGS_KEY = 'yyCodexUsageMeterSettings';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const FAMILIES = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' };

  const EFFORT = {
    zh: { low: '低', medium: '中等', high: '高', xhigh: '超高', max: '最高' },
    en: { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
  };
  const I18N = {
    zh: { model: '模型', thinking: '思考', on: '开', off: '关', auto: '自动', newChat: '新对话', next: '下一条将使用', conv: '本对话记录的模型', raw: '原始 slug', differs: '与选择器不同' },
    en: { model: 'Model', thinking: 'Thinking', on: 'on', off: 'off', auto: 'auto', newChat: 'New chat', next: 'Next message uses', conv: 'Model recorded on this conversation', raw: 'Raw slug', differs: 'differs from selector' }
  };

  // claude-opus-5-5 -> Opus 5.5; claude-sonnet-4-20250514 -> Sonnet 4;
  // claude-3-5-sonnet-20241022 -> Sonnet 3.5. Unknown slugs pass through.
  function friendlyClaudeModel(slug) {
    const raw = String(slug || '').trim();
    const s = raw.toLowerCase();
    if (!s) return '';
    let m = s.match(/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-|$)/);
    if (m) return `${FAMILIES[m[1]]} ${m[3] != null ? `${m[2]}.${m[3]}` : m[2]}`;
    m = s.match(/^claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)(?:-|$)/);
    if (m) return `${FAMILIES[m[3]]} ${m[2] != null ? `${m[1]}.${m[2]}` : m[1]}`;
    return raw;
  }

  function thinkingText(mode, lang) {
    const t = I18N[lang] || I18N.en;
    const v = String(mode || '').toLowerCase();
    if (!v) return '';
    if (v === 'auto') return t.auto;
    if (['on', 'enabled', 'extended', 'true'].includes(v)) return t.on;
    if (['off', 'disabled', 'none', 'false'].includes(v)) return t.off;
    return v;
  }

  function describeConversation(conv, lang = 'en') {
    if (!conv || typeof conv !== 'object') return null;
    const slug = typeof conv.model === 'string' ? conv.model : '';
    const effortRaw = String(conv.settings?.effort_level || '').toLowerCase();
    const effort = (EFFORT[lang] || EFFORT.en)[effortRaw] || effortRaw;
    const thinking = thinkingText(conv.effective_thinking_mode || conv.settings?.thinking_mode, lang);
    return { slug, name: friendlyClaudeModel(slug), effort, thinking };
  }

  function conversationIdFromPath(pathname) {
    const m = String(pathname || '').match(/^\/chat\/([^/?#]+)/);
    return m && UUID.test(m[1]) ? m[1] : '';
  }

  function start() {
    if (window.__YY_CLAUDE_MODEL__) return;
    window.__YY_CLAUDE_MODEL__ = true;

    let conv = null;
    let convId = '';
    let lastPath = '';
    let wasStreaming = false;
    let lastUi = '';
    let showLine = true;
    let language = 'auto';
    let fetchSeq = 0;

    const lang = () => (language === 'zh' || language === 'en') ? language
      : (String(navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en');
    const t = (k) => (I18N[lang()] || I18N.en)[k] ?? k;
    const orgId = () => { const m = document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/); return m && UUID.test(m[1]) ? m[1] : ''; };
    const selectorLabel = () => document.querySelector('[data-testid="model-selector-dropdown"]')?.textContent.trim().replace(/\s+/g, ' ') || '';

    async function loadConversation() {
      const id = conversationIdFromPath(location.pathname);
      const org = orgId();
      convId = id;
      if (!id || !org) { conv = null; render(); return; }
      const seq = ++fetchSeq;
      try {
        const res = await fetch(`/api/organizations/${org}/chat_conversations/${id}`, { credentials: 'include', cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (seq === fetchSeq && convId === id) { conv = json; render(); }
      } catch { if (seq === fetchSeq) { conv = null; render(); } }
    }

    function ensureStyle() {
      if (document.getElementById('yy-claude-model-style')) return;
      const style = document.createElement('style');
      style.id = 'yy-claude-model-style';
      style.textContent = `
        #${BLOCK_ID}{margin-top:6px;padding-top:6px;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);font-size:.92em;line-height:1.35;display:flex;gap:6px;align-items:baseline;flex-wrap:wrap}
        #${BLOCK_ID} .yy-cm-name{font-weight:600}
        #${BLOCK_ID} .yy-cm-meta{opacity:.7}
        #${BLOCK_ID} .yy-cm-warn{color:#d97706}`;
      document.documentElement.appendChild(style);
    }

    function render() {
      const host = document.getElementById(HOST_ID);
      let block = document.getElementById(BLOCK_ID);
      if (!host || !showLine) { block?.remove(); return; }
      ensureStyle();
      if (!block) {
        block = document.createElement('div');
        block.id = BLOCK_ID;
        block.className = 'yy-mum-block'; // reuse widget.js minimized / auto-hide rules
        const panel = host.querySelector('.yy-cum-settings-panel');
        if (panel) host.insertBefore(block, panel); else host.appendChild(block);
      }
      const d = describeConversation(conv, lang());
      const ui = selectorLabel();
      block.textContent = '';
      const add = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; block.appendChild(s); return s; };

      if (d && d.slug) {
        add('yy-cm-name', d.name);
        const meta = [d.effort, d.thinking && `${t('thinking')} ${d.thinking}`].filter(Boolean).join(' · ');
        if (meta) add('yy-cm-meta', meta);
        // The selector applies to the next message; flag it when it no longer matches the conversation record.
        const differs = ui && d.name && !ui.toLowerCase().includes(d.name.toLowerCase());
        if (differs) add('yy-cm-warn', `→ ${ui}`);
        block.title = [`${t('conv')}: ${d.name}`, `${t('raw')}: ${d.slug}`, ui && `${t('next')}: ${ui}`].filter(Boolean).join('\n');
      } else {
        add('yy-cm-name', ui || '--');
        add('yy-cm-meta', convId ? '' : t('newChat'));
        block.title = ui ? `${t('next')}: ${ui}` : '';
      }
    }

    function tick() {
      if (location.pathname !== lastPath) { lastPath = location.pathname; conv = null; render(); loadConversation(); }
      const streaming = Boolean(document.querySelector('[data-is-streaming="true"]'));
      if (wasStreaming && !streaming) { window.dispatchEvent(new CustomEvent('yy-claude-turn-finished')); loadConversation(); }
      wasStreaming = streaming;
      const ui = selectorLabel();
      if (ui !== lastUi || (!document.getElementById(BLOCK_ID) && document.getElementById(HOST_ID))) { lastUi = ui; render(); }
    }

    try {
      chrome.storage.sync.get(DISPLAY_SETTINGS_KEY, (stored) => {
        const s = stored?.[DISPLAY_SETTINGS_KEY] || {};
        showLine = s.showModelRoute !== false; language = s.language || 'auto'; render();
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync' || !(DISPLAY_SETTINGS_KEY in changes)) return;
        const s = changes[DISPLAY_SETTINGS_KEY].newValue || {};
        showLine = s.showModelRoute !== false; language = s.language || 'auto'; render();
      });
    } catch {}

    // Cheap polling (two querySelector calls) instead of a document-wide MutationObserver.
    setInterval(tick, 1_000);
    window.addEventListener('yy-claude-usage-refreshed', () => render());
    const boot = () => tick();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  }

  return { friendlyClaudeModel, describeConversation, conversationIdFromPath, thinkingText, start };
});
