// GEO Engine web app.
//
// Runs entirely in the browser: plain JavaScript, no framework, no build step,
// and the page's CSP forbids network requests. Demo data arrives via data.js
// (built from data/*.json). "My brand" mode keeps its setup and results in
// localStorage, as does per-mode user state (own questions, drafts, ticked
// audit items), so demo and own data never mix.

'use strict';

(() => {
  const CORE = window.GEO_CORE;

  // ---------- Mode / own-brand persistence ----------
  // mode is 'demo' | 'own' | null (null = first visit, nothing chosen yet).
  const MODE_KEY = 'geo-engine:mode';
  const OWN_KEY = 'geo-engine:own:v1';
  function loadMode() { try { return window.localStorage.getItem(MODE_KEY); } catch (e) { return null; } }
  function saveMode(m) { try { window.localStorage.setItem(MODE_KEY, m); } catch (e) { /* storage unavailable */ } }
  function loadOwn() {
    try { const raw = window.localStorage.getItem(OWN_KEY); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
  }
  function saveOwn(o) { try { window.localStorage.setItem(OWN_KEY, JSON.stringify(o)); } catch (e) { /* storage unavailable */ } }
  // The occasions of data/occasions.json (own brands carry none of their own).
  const OCCASIONS_ALL = (window.GEO_DATA && window.GEO_DATA.occasions) || [];
  function emptyOwnData(brand, categories, questions, proof) {
    return {
      brand, categories, questions, proof: proof || null, blocks: [], audit: [], pages: [],
      demo: { results: {}, cited_sources: [], trend: [], pieces: [], audit_meta: { date: '', pages: 0, posts: 0 } }
    };
  }

  // Monitoring part of an export from scripts/export_monitoring.py.
  function demoFromExport(parsed, prev) {
    return {
      results: parsed.results,
      cited_sources: Array.isArray(parsed.cited_sources) ? parsed.cited_sources : [],
      trend: Array.isArray(parsed.trend) && parsed.trend.length ? parsed.trend : (prev ? prev.trend : []),
      trend_ci: Array.isArray(parsed.trend_ci) ? parsed.trend_ci : [],
      trend_engines: parsed.trend_engines && typeof parsed.trend_engines === 'object' ? parsed.trend_engines : {},
      week_cells: Array.isArray(parsed.week_cells) ? parsed.week_cells : [],
      answers: parsed.answers && typeof parsed.answers === 'object' ? parsed.answers : {},
      competitors: Array.isArray(parsed.competitors) ? parsed.competitors : [],
      // Question Radar (monitoring/radar.py); absent when nothing is on the radar yet.
      radar: parsed.radar && Array.isArray(parsed.radar.candidates) ? parsed.radar : null,
      pieces: prev ? prev.pieces : [],
      audit_meta: parsed.audit_meta || (prev ? prev.audit_meta : { date: '', pages: 0, posts: 0 }),
    };
  }
  // Page scores and findings from the free website crawl (scripts/site_audit.py)
  // in an export; an export without them leaves the website check as it was.
  function applySiteAudit(o, parsed) {
    const sa = parsed.site_audit;
    if (!sa || !Array.isArray(sa.pages) || !Array.isArray(sa.findings) || !sa.pages.length) return;
    o.pages = sa.pages; o.audit = keepReviewed(o.audit, sa.findings);
  }
  // Findings from a review by hand (source "review") stay when a crawl or a website check
  // brings new automatic findings; they come first, the automatic ones after them.
  function keepReviewed(old, fresh) {
    return (Array.isArray(old) ? old : []).filter(f => f && f.source === 'review').concat(fresh || []);
  }
  const validSetup = x => x && x.brand && Array.isArray(x.brand.aliases) && Array.isArray(x.categories) && Array.isArray(x.questions) && x.questions.length > 0;
  // Ids a real run asked when the export was made: its run list, or the key questions.
  const runListFromSetup = st => Array.isArray(st.run_list) ? st.run_list.slice() : st.questions.filter(q => q.key).map(q => q.id);
  // Monitoring settings and the real target, bundled by build_web_data.py.
  const MON = (window.GEO_DATA && window.GEO_DATA.monitoring) || null;
  // Own brand set up from the bundled target (no export needed). Replaces any
  // previous own setup, like loading an export does.
  function useTarget() {
    const T = MON && MON.target;
    if (!T) return;
    own = emptyOwnData(T.brand, T.categories, T.questions, T.proof);
    own.runList = T.questions.filter(q => q.key).map(q => q.id);
    own.competitors = T.competitors || [];
    saveOwn(own);
    try { window.localStorage.removeItem('geo-engine:v1:own'); } catch (e) { /* storage unavailable */ }
    mode = 'own'; saveMode('own');
    boot();
  }

  let mode = loadMode();
  let own = loadOwn();
  // Brands set up before short names existed: add "Tailspin" next to
  // "Tailspin GmbH" and count the stored answers again, once.
  if (own && own.brand && Array.isArray(own.runs) && own.runs.length && window.GEO_MONITOR) {
    const want = window.GEO_MONITOR.brandAliases(own.brand.name, own.brand.aliases);
    if (want.length > (own.brand.aliases || []).length) {
      const comps = competitorsOf(own);
      own.brand.aliases = want;
      own.runs = window.GEO_MONITOR.redetect(own.runs, want, comps);
      own.demo = Object.assign({}, own.demo, window.GEO_MONITOR.summarize(own.runs, own.brand, comps, aboutIdsOf(own)));
      saveOwn(own);
    }
  }

  // ---------- Shared helpers & event wiring (used by every screen) ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Colours are CSS custom properties defined in styles.css, so the whole
  // look (including these inline styles) is set in one place.
  const C = {
    fg: 'var(--fg)', muted: 'var(--muted)', faint: 'var(--faint)', graphic: 'var(--graphic)',
    accent: 'var(--accent)', warn: 'var(--warn)', amber: 'var(--amber)', border: 'var(--border-strong)',
  };
  // Small line icons (stroke="currentColor", inherits color from surrounding
  // text) -- used instead of emoji throughout, matching the rest of the app's
  // monochrome, minimal visual language.
  const icon = (size, path) => '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-' + Math.round(size * 0.16) + 'px;flex-shrink:0">' + path + '</svg>';
  // Navigation and UI icons, same 24px line style.
  const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    questions: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M9.8 9.6a2.3 2.3 0 0 1 4.4.9c0 1.6-2.2 2-2.2 3.2"/><circle cx="12" cy="16.6" r=".6" fill="currentColor"/>',
    sources: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    impact: '<path d="M3 17l5.5-5.5 4 4L21 7"/><path d="M15 7h6v6"/>',
    website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z"/>',
    write: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="M13.5 6.5l4 4"/>',
    library: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5v-13Z"/><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14V4Z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>',
    keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    up: '<path d="M18 15l-6-6-6 6"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8 1c0 1.7-2.4 2.1-2.4 3.4"/><circle cx="12" cy="17" r=".7" fill="currentColor"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r=".7" fill="currentColor"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    sort: '<path d="M8 4v16M4 16l4 4 4-4M16 20V4M12 8l4-4 4 4"/>',
    run: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5-6-3.5Z" fill="currentColor"/>',
    runs: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5-6-3.5Z" fill="currentColor"/>',
    download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>',
    globe2: '<path d="M4 5h8M8 3v2M5.5 5c1 3.5 3.5 6 6.5 7.5M10.5 5c-1 4-3.5 7-6.5 8.5"/><path d="M13 21l4-9 4 9M14.5 18h5"/>',
    radar: '<path d="M12 12l6.5-6.5"/><path d="M20.5 12A8.5 8.5 0 1 1 12 3.5"/><path d="M16.2 12A4.2 4.2 0 1 1 12 7.8"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
    swap: '<path d="M7 4L3 8l4 4"/><path d="M3 8h13"/><path d="M17 20l4-4-4-4"/><path d="M21 16H8"/>',
  };
  const ic = (name, size) => icon(size || 16, ICONS[name] || '');

  // ---------- Theme (shared by every screen, stored per browser) ----------
  // 'light' | 'dark' | null (null = follow the operating system).
  const THEME_KEY = 'geo-engine:theme';
  function loadTheme() { try { const t = window.localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : null; } catch (e) { return null; } }
  function applyTheme(t) {
    if (t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
  }
  const prefersDark = () => !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const isDark = () => (loadTheme() || (prefersDark() ? 'dark' : 'light')) === 'dark';
  function toggleTheme() {
    const next = isDark() ? 'light' : 'dark';
    try { window.localStorage.setItem(THEME_KEY, next); } catch (e) { /* storage unavailable */ }
    applyTheme(next);
    return next;
  }
  applyTheme(loadTheme());

  // ---------- Tooltip: any element with data-tt gets a floating label ----------
  // Lives outside #app so re-renders never touch it. Text only (no HTML).
  const tt = document.createElement('div');
  tt.className = 'tt';
  tt.setAttribute('role', 'tooltip');
  document.body.appendChild(tt);
  let ttFor = null;
  // Explain mode: anything with data-x (a key into the strings' x) or
  // data-xt (literal text) explains itself on hover, on top of data-tt.
  // boot() fills in how keys turn into text for the current language.
  const EXPLAIN = { on: false, text: () => null };
  const TIP_SEL = () => EXPLAIN.on ? '[data-x], [data-xt], [data-tt]' : '[data-tt]';
  function showTip(el) {
    const tip = el.getAttribute('data-tt');
    const x = EXPLAIN.on ? (el.hasAttribute('data-x') ? EXPLAIN.text(el.getAttribute('data-x')) : el.hasAttribute('data-xt') ? ['', el.getAttribute('data-xt')] : null) : null;
    if (!tip && !x) return;
    ttFor = el;
    tt.textContent = '';
    if (x) {
      if (x[0]) { const h = document.createElement('b'); h.textContent = x[0]; tt.appendChild(h); }
      tt.appendChild(document.createTextNode(x[1] + (tip && tip !== x[1] ? '\n' + tip : '')));
    } else tt.textContent = tip;
    tt.classList.toggle('wide', !!x);
    tt.classList.add('show');
    const r = el.getBoundingClientRect();
    const w = tt.offsetWidth, h = tt.offsetHeight;
    let x0 = r.left + r.width / 2 - w / 2;
    let y = r.top - h - 8;
    if (y < 8) y = r.bottom + 8;
    x0 = Math.max(8, Math.min(window.innerWidth - w - 8, x0));
    tt.style.left = Math.round(x0) + 'px';
    tt.style.top = Math.round(y) + 'px';
  }
  function hideTip() { ttFor = null; tt.classList.remove('show'); }
  document.addEventListener('pointerover', e => { const el = e.target.closest && e.target.closest(TIP_SEL()); if (el && el !== ttFor) showTip(el); else if (!el && ttFor) hideTip(); });
  document.addEventListener('focusin', e => { const el = e.target.closest && e.target.closest('[data-tt]'); if (el) showTip(el); else hideTip(); });
  document.addEventListener('scroll', hideTip, true);

  // ---------- Toasts: short confirmations, outside #app as well ----------
  const toasts = document.createElement('div');
  toasts.className = 'toasts';
  toasts.setAttribute('role', 'status');
  toasts.setAttribute('aria-live', 'polite');
  document.body.appendChild(toasts);
  function toast(text) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = icon(15, ICONS.check) + '<span></span>';
    el.lastChild.textContent = text;
    toasts.appendChild(el);
    setTimeout(() => { el.style.transition = 'opacity .2s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 220); }, 1800);
  }

  // One keyboard listener for the whole page; boot() points it at the
  // current screen's handler, so switching modes never stacks listeners.
  let onKey = null;
  document.addEventListener('keydown', e => { hideTip(); if (onKey) onKey(e); });

  // ---------- The visitor's own API keys (never the project owner's) ----------
  // Kept in this browser only: localStorage when "remember" is on, otherwise
  // sessionStorage (gone when the tab closes). They are sent to nothing but
  // the provider's own API; the page's CSP allows only those three hosts.
  const KEYS_KEY = 'geo-engine:keys';
  function loadKeys() {
    for (const store of ['localStorage', 'sessionStorage']) {
      try {
        const raw = window[store].getItem(KEYS_KEY);
        if (raw) return Object.assign({ remember: store === 'localStorage' }, JSON.parse(raw));
      } catch (e) { /* storage unavailable or unreadable */ }
    }
    return { remember: true };
  }
  function saveKeys(k) {
    try { window.localStorage.removeItem(KEYS_KEY); window.sessionStorage.removeItem(KEYS_KEY); } catch (e) { /* storage unavailable */ }
    if (!k.claude && !k.gemini && !k.gpt) return;
    const data = JSON.stringify({ claude: k.claude || '', gemini: k.gemini || '', gpt: k.gpt || '' });
    try { (k.remember ? window.localStorage : window.sessionStorage).setItem(KEYS_KEY, data); } catch (e) { /* storage unavailable */ }
  }
  const KEYS = loadKeys();
  // What the app's own calls cost this month, from the tokens each provider
  // reports (MONITOR.callCost). Only a running total per month and engine is
  // kept; the provider's bill is what counts.
  const SPEND_KEY = 'geo-engine:spend:v1';
  function loadSpend() { try { const v = JSON.parse(window.localStorage.getItem(SPEND_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } }
  function addSpend(engine, usd) {
    const s = loadSpend(); const m = new Date().toISOString().slice(0, 7);
    const row = s[m] = s[m] || { usd: 0, calls: 0, by: {} };
    row.usd += usd; row.calls += 1; row.by[engine] = (row.by[engine] || 0) + usd;
    Object.keys(s).sort().slice(0, -12).forEach(k => { delete s[k]; }); // a year is enough
    try { window.localStorage.setItem(SPEND_KEY, JSON.stringify(s)); } catch (e) { /* storage unavailable */ }
  }
  const spendThisMonth = () => loadSpend()[new Date().toISOString().slice(0, 7)] || { usd: 0, calls: 0, by: {} };
  // Every call the app makes to an assistant goes through here.
  async function aiCall(engine, cfg, prompt, key, opts) {
    const r = await MONITOR.callEngine(engine, cfg, prompt, key, opts);
    addSpend(engine, MONITOR.callCost(engine, cfg, r && r.usage));
    return r;
  }
  // A running check outlives re-renders (and a switch to the demo and back).
  const RUN = { status: 'idle', q: 0, qTotal: 0, current: '', errors: {}, hits: 0, answers: 0, cancel: false };

  // ---------- Several companies (TASKS.md I6) and backups (I11) ----------
  // The active company stays exactly where a single company always lived
  // (OWN_KEY + its view state), so nothing existing has to be migrated. Other
  // companies are "parked" next to it, each with its own view state.
  const OWN_STATE_KEY = 'geo-engine:v1:own';
  const PARK_INDEX = 'geo-engine:companies:v1';
  const PARK_PREFIX = 'geo-engine:parked:';
  const lsGet = k => { try { return window.localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } };
  const lsDel = k => { try { window.localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } };
  function parkedList() { try { const l = JSON.parse(lsGet(PARK_INDEX) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } }
  const newCompanyId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  function parkCurrent() {
    if (!own) return true;
    if (!own.id || parkedList().some(x => x.id === own.id)) own.id = newCompanyId();
    if (!lsSet(PARK_PREFIX + own.id, JSON.stringify({ own, state: lsGet(OWN_STATE_KEY) }))) { toast(window.makeStrings('')[uiLang()].ui.companies.full); return false; }
    lsSet(PARK_INDEX, JSON.stringify(parkedList().filter(x => x.id !== own.id).concat([{ id: own.id, name: own.brand.short || own.brand.name }])));
    lsDel(OWN_KEY); lsDel(OWN_STATE_KEY);
    own = null;
    return true;
  }
  function unpark(id) {
    let b = null;
    try { b = JSON.parse(lsGet(PARK_PREFIX + id) || 'null'); } catch (e) { b = null; }
    if (!b || !b.own) return false;
    own = b.own; own.id = id;
    saveOwn(own);
    if (b.state) lsSet(OWN_STATE_KEY, b.state); else lsDel(OWN_STATE_KEY);
    lsDel(PARK_PREFIX + id);
    lsSet(PARK_INDEX, JSON.stringify(parkedList().filter(x => x.id !== id)));
    return true;
  }
  function resetVolatile() {
    Object.assign(RUN, { status: 'idle', errors: {} });
    Object.assign(RADAR_SCAN, { busy: null, error: null });
    Object.assign(SITE_CHECK, { busy: null, step: 0, error: null });
    SITE_CHECK.token++;
  }
  function switchCompany(id) {
    if (RUN.status === 'running' || !parkCurrent() || !unpark(id)) return;
    resetVolatile();
    mode = 'own'; saveMode('own');
    boot();
  }
  function addCompany() {
    if (RUN.status === 'running' || !parkCurrent()) return;
    resetVolatile();
    mode = 'own'; saveMode('own');
    startOnboarding();
  }
  // When each company was last saved as a backup (slug -> ISO time), for the reminder.
  const BACKUP_AT = 'geo-engine:backup-at';
  const backupSlug = () => own && own.brand ? CORE.slugify(own.brand.short || own.brand.name) || 'company' : '';
  function lastBackup() { try { return (JSON.parse(lsGet(BACKUP_AT) || '{}') || {})[backupSlug()] || ''; } catch (e) { return ''; } }
  // Results newer than the last backup, and no backup in the last 14 days: the data lives
  // only in this browser, so a cleared browser or another device would lose them.
  const BACKUP_DAYS = 14;
  function backupDue() {
    if (!own || !Array.isArray(own.runs) || !own.runs.length) return false;
    const last = lastBackup();
    const newest = own.runs.reduce((a, r) => String(r.timestamp) > a ? String(r.timestamp) : a, '');
    return !last || (newest > last && Date.now() - new Date(last).getTime() >= BACKUP_DAYS * 86400000);
  }
  // A backup is one company with its view state; never the keys.
  function saveBackup() {
    if (!own) return;
    try { const m = JSON.parse(lsGet(BACKUP_AT) || '{}') || {}; m[backupSlug()] = new Date().toISOString(); window.localStorage.setItem(BACKUP_AT, JSON.stringify(m)); } catch (e) { /* storage unavailable */ }
    let st = null; try { st = JSON.parse(lsGet(OWN_STATE_KEY) || 'null'); } catch (e) { st = null; }
    const file = { kind: 'geo-engine-backup', version: 1, saved: new Date().toISOString(), company: own, state: st };
    const name = 'geo-engine-' + (CORE.slugify(own.brand.short || own.brand.name) || 'company') + '-' + new Date().toISOString().slice(0, 10) + '.json';
    downloadFile(name, JSON.stringify(file) + '\n', 'application/json');
  }
  // Saves text as a file in the visitor's downloads; nothing is uploaded.
  function downloadFile(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type: type || 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function loadBackup(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const C = window.makeStrings('')[uiLang()].ui.companies;
    const reader = new FileReader();
    reader.onload = () => {
      let j = null; try { j = JSON.parse(reader.result); } catch (err) { j = null; }
      const c = j && j.kind === 'geo-engine-backup' && j.company;
      if (!c || !c.brand || !c.brand.name || !Array.isArray(c.questions) || !Array.isArray(c.categories)) { toast(C.badFile); return; }
      if (RUN.status === 'running' || !parkCurrent()) return;
      if (!c.id || parkedList().some(x => x.id === c.id)) c.id = newCompanyId();
      OB = null; dropGuideDraft(); // loaded from the setup guide: the guide closes
      own = c; saveOwn(own);
      if (j.state) lsSet(OWN_STATE_KEY, JSON.stringify(j.state)); else lsDel(OWN_STATE_KEY);
      resetVolatile();
      mode = 'own'; saveMode('own');
      boot();
      toast(C.loaded(c.brand.short || c.brand.name));
    };
    reader.readAsText(file);
  }
  // Radar scan in progress (busy = engine id) and its last error; token drops stale answers.
  const RADAR_SCAN = { busy: null, error: null, token: 0 };
  const SITE_CHECK = { busy: null, step: 0, error: null, token: 0 };
  // AI first draft in the studio (TASKS.md I13): busy = engine id, for = question id.
  const DRAFT_AI = { busy: null, for: null, error: null };
  const POLISH_AI = { busy: null, for: null, error: null, token: 0 };
  const REWRITE_AI = { busy: null, for: null, error: null, token: 0 };
  const CLAIM_AI = { busy: null, for: null, error: null, token: 0 };
  window.addEventListener('beforeunload', e => { if (RUN.status === 'running') { e.preventDefault(); e.returnValue = ''; } });

  const MONITOR = window.GEO_MONITOR;
  const CH = window.GEO_CHARTS;
  const root = document.getElementById('app');
  // Views are rendered as HTML strings, so event listeners can't be attached
  // to elements directly. Each render fills a table of handlers; markup refers
  // to them by index (data-h-<type>="n"), and one listener per event type on
  // the root element looks the handler up.
  let handlers = [];
  const attr = (type, fn) => `data-h-${type}="${handlers.push(fn) - 1}"`;
  const click = fn => attr('click', fn);
  const EVENT_TYPES = ['click', 'change', 'input', 'keydown', 'dragstart', 'dragend', 'dragover', 'dragleave', 'drop'];
  for (const type of EVENT_TYPES) {
    root.addEventListener(type, event => {
      const target = event.target.closest(`[data-h-${type}]`);
      if (!target || !root.contains(target)) return;
      const handler = handlers[Number(target.getAttribute(`data-h-${type}`))];
      if (handler) handler(event, target);
    });
  }

  // ---------- Engines outside the main app (onboarding needs them too) ----------
  const ENGINE_LIST = [{ id: 'claude', name: 'Claude' }, { id: 'gpt', name: 'ChatGPT' }, { id: 'gemini', name: 'Gemini' }];
  const KEY_LINKS = { claude: 'https://console.anthropic.com/settings/keys', gemini: 'https://aistudio.google.com/apikey', gpt: 'https://platform.openai.com/api-keys' };
  const DEFAULT_CFG = { claude: { model: 'claude-sonnet-5', max_searches: 1 }, gemini: { model: 'gemini-3.5-flash-lite', grounding: false }, gpt: { model: 'gpt-6.2-sol', reasoning_effort: 'low' } };
  const engineCfgOf = id => Object.assign({}, DEFAULT_CFG[id], (MON && MON.engines.find(e => e.id === id)) || {});
  // Until a visitor picks a language, the browser's first language decides (German or English).
  const browserLang = () => { try { return /^de\b/i.test((navigator.languages && navigator.languages[0]) || navigator.language || '') ? 'de' : 'en'; } catch (e) { return 'en'; } };
  const uiLang = () => { try { const v = window.localStorage.getItem('geo-engine:lang'); return v === 'de' || v === 'en' ? v : browserLang(); } catch (e) { return browserLang(); } };
  // Prove a key works with one tiny request before storing it.
  async function testKey(id, key) {
    try {
      await aiCall(id, Object.assign({}, engineCfgOf(id), { max_searches: 0, grounding: false }), 'Reply with the word OK.', key, { sleep: () => Promise.resolve() });
      return 'ok';
    } catch (err) {
      if (err.status === 401 || err.status === 403 || err.status === 400) return 'bad';
      if (err.status === 429 || err.status === 402) return 'credit';
      return String(err.message || err).slice(0, 160);
    }
  }
  // Developer shortcuts (project target, results file) only show when the app
  // runs locally, never on the public page.
  const IS_LOCAL = location.protocol === 'file:' || ['localhost', '127.0.0.1', ''].indexOf(location.hostname) !== -1;
  const extIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

  // ---------- Onboarding: welcome, company, connect, questions, first check ----------
  let OB = null;          // guide state while it is open
  let AUTO_CHECK = false; // start a check right after the guide hands over to the app
  const GUIDE_WEEKLY = 'https://github.com/lennartschroff/geo-engine/blob/main/docs/WEEKLY_CHECKS.md';
  let AUTO_SITE = false;  // read the website once the guide is done (free with Gemini)
  // A new company's guide survives a reload or a closed tab: its answers so far
  // (including suggestions a paid call produced) are kept as a draft for 30 days.
  // Keys are not part of it; they have their own storage.
  const GUIDE_DRAFT = 'geo-engine:guide-draft';
  const DRAFT_SKIP = ['busy', 'token', 'err', 'note', 'keyDraft', 'keyMsg'];
  function saveGuideDraft() {
    if (!OB || OB.edit || OB.step < 1) return;
    const d = {}; Object.keys(OB).forEach(k => { if (DRAFT_SKIP.indexOf(k) === -1) d[k] = OB[k]; });
    try { window.localStorage.setItem(GUIDE_DRAFT, JSON.stringify({ at: Date.now(), ob: d })); } catch (e) { /* storage full or unavailable */ }
  }
  function loadGuideDraft() {
    try {
      const v = JSON.parse(window.localStorage.getItem(GUIDE_DRAFT) || 'null');
      if (v && v.ob && v.ob.step >= 1 && Date.now() - v.at < 30 * 864e5) return v.ob;
    } catch (e) { /* unreadable: start fresh */ }
    return null;
  }
  const dropGuideDraft = () => { try { window.localStorage.removeItem(GUIDE_DRAFT); } catch (e) { /* storage unavailable */ } };
  window.addEventListener('pagehide', saveGuideDraft);
  function startOnboarding(edit) {
    const b = edit && own ? own.brand : {};
    const about = (edit && own && own.about) || {};
    OB = {
      step: edit ? 1 : 0, edit: !!edit, name: b.name || '', companyType: b.company_type || '', website: about.website || b.domain || '', offer: about.offer || '', where: about.where || b.city || '',
      err: '', sugg: null, picked: [], comps: [], newQ: {}, newComp: '', busy: false, token: 0, note: '', keyDraft: {}, keyMsg: {}, more: false,
      personas: null, pOn: [], topics: [], qFor: '',
      products: edit && own ? (own.categories || []).filter(c => c.page).map(c => ({ name: c.label_en, page: c.page })) : [],
    };
    if (!OB.products.length) OB.products.push({ name: '', page: '' });
    // Editing keeps the personas, topics and questions, so nothing is asked again unless changed.
    if (edit && own && Array.isArray(own.personas) && own.personas.length) {
      OB.personas = own.personas.map(p => Object.assign({}, p));
      OB.pOn = OB.personas.map(() => true);
      OB.topics = (own.categories || []).map(c => ({ label: c.label_en, keywords: c.keywords || [] }));
      OB.comps = (own.competitors || []).slice();
      const catName = id => { const c = (own.categories || []).find(x => x.id === id); return c ? c.label_en : ''; };
      OB.sugg = { questions: (own.questions || []).map(q => ({ text: q.text, topic: catName((q.categories || [])[0]), persona: q.persona || OB.personas[0].id, lang: q.lang || OB.personas[0].lang, ...(q.tr ? { tr: q.tr } : {}), ...(q.season && q.season.occasion ? { season: q.season.occasion } : {}) })) };
      OB.picked = OB.sugg.questions.map(() => true);
      OB.qFor = personaSig();
    }
    OB.companySig = companySig();
    const draft = !edit && loadGuideDraft();
    if (draft) Object.assign(OB, draft, { busy: false, token: 0, err: '', note: '', keyDraft: {}, keyMsg: {} });
    renderOnboarding();
  }
  const obL = () => window.makeStrings(OB && OB.name ? OB.name : '')[uiLang()];
  const connectedIds = () => ENGINE_LIST.filter(e => KEYS[e.id]).map(e => e.id);
  function obGo(step) {
    const T = obL().ui.ob;
    if (step >= 2 && OB.step === 1) {
      if (!OB.name.trim()) { OB.err = T.errName; return renderOnboarding(); }
      if (!OB.offer.trim()) { OB.err = T.errOffer; return renderOnboarding(); }
      // Another company (or offer): personas, topics, competitors and questions
      // were made for the old one, so they are suggested again.
      if (OB.companySig !== companySig()) {
        OB.token++; OB.busy = false;
        OB.personas = null; OB.pOn = []; OB.topics = []; OB.comps = []; OB.sugg = null; OB.picked = []; OB.qFor = '';
        OB.companySig = companySig();
      }
    }
    if (step === 4 && OB.step === 3 && !activePersonas().length) { OB.err = T.needPersona; return renderOnboarding(); }
    if (step === 5 && OB.step === 4 && !OB.picked.some(Boolean)) { OB.err = T.needOne; return renderOnboarding(); }
    OB.err = '';
    OB.step = step;
    if (step === 3 && !OB.personas) obPersonas();
    if (step === 4 && OB.qFor !== personaSig()) obQuestions();
    renderOnboarding();
    window.scrollTo(0, 0);
  }
  const activePersonas = () => (OB.personas || []).filter((p, i) => OB.pOn[i] && p.name.trim());
  // Questions are made again only when the chosen personas or their languages change.
  const personaSig = () => JSON.stringify(activePersonas().map(p => [p.id, p.name.trim(), p.lang]));
  const firstKey = () => ['gemini', 'claude', 'gpt'].find(x => KEYS[x]);
  const company = () => ({ name: OB.name.trim(), website: OB.website.trim(), offer: OB.offer.trim(), where: OB.where.trim() });
  // Occasions that can fit this company (private buyers: consumer ones; else business ones), for seasonal questions.
  const obOccasionLabel = id => { const o = OCCASIONS_ALL.find(x => x.id === id); return o ? o.label[uiLang()] || o.label.en : id; };
  const obOccasions = () => MONITOR.occasionsFor(OCCASIONS_ALL, OB.companyType, 'en');
  const companySig = () => JSON.stringify([OB.name, OB.website, OB.offer, OB.where, OB.companyType].map(x => String(x || '').trim().toLowerCase()).concat([obProducts().map(p => p.name.toLowerCase())]));
  // A page address as typed: full URL, or a bare domain; anything else is dropped.
  function normalizePage(v) {
    const t = String(v || '').trim();
    if (/^https?:\/\//i.test(t)) return t;
    return /^[\w.-]+\.[a-z]{2,}/i.test(t) ? 'https://' + t : '';
  }
  // The products typed in setup (name, optional page); rows without a name are ignored.
  const obProducts = () => (OB.products || []).map(p => ({ name: String(p.name || '').trim().slice(0, 80), page: normalizePage(p.page) })).filter(p => p.name);
  // Products are topics of their own. Fresh suggestions are replaced by them;
  // when editing (keepOthers) the company's other topics stay.
  function withProducts(topics, keepOthers) {
    const prods = obProducts();
    if (!prods.length) return topics;
    const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
    const mine = prods.map(p => { const t = topics.find(x => same(x.label, p.name)); return { label: p.name, keywords: t && t.keywords.length ? t.keywords : [p.name.toLowerCase()], page: p.page || undefined }; });
    return mine.concat(keepOthers ? topics.filter(t => !prods.some(p => same(t.label, p.name))) : []);
  }
  function obSimplePersonas(note) {
    OB.token++;
    OB.busy = false;
    OB.personas = MONITOR.templatePersonas(uiLang());
    OB.pOn = [true];
    OB.topics = withProducts([{ label: MONITOR.offerSubject(company().offer), keywords: [] }]);
    OB.note = note;
    renderOnboarding();
  }
  function obSimpleQuestions(note) {
    OB.token++;
    OB.busy = false;
    const qs = []; const seen = new Set();
    // The plain questions only depend on the language: two personas with the
    // same language would get the same five questions twice.
    activePersonas().forEach(p => MONITOR.templateQuestions(Object.assign(company(), { competitors: OB.comps }), p.lang === 'de' ? 'de' : 'en').forEach(q => {
      if (seen.has(q.text)) return;
      seen.add(q.text);
      qs.push({ text: q.text, topic: OB.topics[0] ? OB.topics[0].label : '', persona: p.id, lang: p.lang });
    }));
    OB.sugg = { questions: qs };
    OB.picked = qs.map(() => true);
    OB.qFor = personaSig();
    OB.note = note;
    renderOnboarding();
  }
  // One request each: who asks (personas, topics, competitors), then what they ask.
  async function obPersonas() {
    const T = obL().ui.ob;
    const id = firstKey();
    if (!id) return obSimplePersonas(T.simpleNoteP);
    const token = ++OB.token;
    OB.busy = id; OB.note = '';
    renderOnboarding();
    let res = null;
    try {
      const r = await aiCall(id, Object.assign({}, engineCfgOf(id), { max_searches: 0, grounding: false, max_tokens: 2000 }), MONITOR.personaPrompt(company(), uiLang()), KEYS[id]);
      res = MONITOR.parsePersonas(r.answer_text);
    } catch (e) { /* falls back to one simple persona below */ }
    if (!OB || token !== OB.token) return; // skipped or left meanwhile
    if (!res) return obSimplePersonas(T.aiFailedP);
    OB.busy = false;
    OB.personas = res.personas;
    OB.pOn = res.personas.map(() => true);
    OB.topics = withProducts(res.topics.length ? res.topics : [{ label: MONITOR.offerSubject(company().offer), keywords: [] }]);
    OB.comps = res.competitors.slice();
    renderOnboarding();
  }
  async function obQuestions() {
    const T = obL().ui.ob;
    const id = firstKey();
    if (!id) return obSimpleQuestions(T.simpleNote);
    const token = ++OB.token;
    OB.busy = id; OB.note = '';
    renderOnboarding();
    let qs = null;
    const ps = activePersonas();
    try {
      // What the website check found, when it ran before: page names (a first look; the check keeps no page text).
      const site = MONITOR.siteDigest(((own && own.pages) || []).map(pg => ({ title: pg.en || pg.path })));
      const r = await aiCall(id, Object.assign({}, engineCfgOf(id), { max_searches: 0, grounding: false, max_tokens: 3000 }), MONITOR.questionsPrompt(company(), ps, OB.topics, OB.comps, { site, shown: uiLang(), occasions: obOccasions() }), KEYS[id]);
      qs = MONITOR.parseQuestions(r.answer_text, ps);
    } catch (e) { /* falls back to simple questions below */ }
    if (!OB || token !== OB.token) return;
    if (!qs) return obSimpleQuestions(T.aiFailed);
    OB.busy = false;
    // Weak questions (names the company, too short or long, near-duplicate, copied text) stay unticked, with the reason shown.
    const c = company();
    qs = MONITOR.checkQuestions(qs, { brandNames: [c.name], description: c.offer, topics: OB.topics });
    OB.sugg = { questions: qs };
    OB.picked = qs.map(q => !q.issues.length);
    if (!OB.picked.some(Boolean)) OB.picked = qs.map(() => true);
    OB.qFor = personaSig();
    renderOnboarding();
  }
  async function obConnect(id) {
    const key = String(OB.keyDraft[id] || '').trim();
    if (!key) return;
    OB.keyMsg[id] = 'checking'; renderOnboarding();
    const msg = await testKey(id, key);
    if (msg === 'ok' || msg === 'credit') { KEYS[id] = key; saveKeys(KEYS); OB.keyDraft[id] = ''; }
    OB.keyMsg[id] = msg;
    renderOnboarding();
  }
  // Turn the guide's answers into the own-brand data the app works with.
  function obFinish(check) {
    const c = company();
    const used = {};
    const topics = withProducts(OB.topics && OB.topics.length ? OB.topics : [{ label: MONITOR.offerSubject(c.offer), keywords: [] }], true);
    const cats = topics.map(t => {
      let id = CORE.slugify(t.label) || 'topic'; let n = 2;
      while (used[id]) id = (CORE.slugify(t.label) || 'topic') + '-' + n++;
      used[id] = true;
      // Editing keeps a topic's product page and competitors.
      const old = OB.edit && own ? (own.categories || []).find(x => x.id === id || x.label_en === t.label) : null;
      return Object.assign({ id, label_en: t.label, label_de: t.label, keywords: t.keywords.length ? t.keywords : [t.label.toLowerCase()] },
        t.page ? { page: t.page } : old && old.page ? { page: old.page } : {}, old && old.competitors && old.competitors.length ? { competitors: old.competitors } : {});
    });
    const catFor = label => (cats.find(x => x.label_en === label) || cats[0]).id;
    // Editing: a question that stays keeps its id, so its answers, drafts and
    // published pages stay attached to it. New questions get fresh ids.
    const prev = OB.edit && own ? own : null;
    const qKey = t => MONITOR.normalize(t);
    const oldIds = {}; ((prev && prev.questions) || []).forEach(q => { oldIds[qKey(q.text)] = q.id; });
    let nextNr = ((prev && prev.questions) || []).reduce((m, q) => Math.max(m, Number(String(q.id).replace(/\D/g, '')) || 0), 0);
    const takenIds = new Set();
    const questions = OB.sugg.questions.filter((q, i) => OB.picked[i]).map((q, i) => {
      let id = oldIds[qKey(q.text)];
      if (!id || takenIds.has(id)) id = 'q' + (++nextNr);
      takenIds.add(id);
      return { id, nr: i + 1, text: q.text, categories: [catFor(q.topic)], key: true, schedule: 'weekly', persona: q.persona || null, lang: q.lang || '', ...(q.tr ? { tr: q.tr } : {}), ...(q.season && OCCASIONS_ALL.some(o => o.id === q.season) ? { season: { occasion: q.season } } : {}) };
    });
    const personas = activePersonas().map(p => ({ id: p.id, name: p.name.trim(), who: p.who || '', lang: p.lang }));
    const domain = c.website.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '').toLowerCase();
    const brand = Object.assign({ name: c.name, short: c.name, domain, city: c.where, aliases: MONITOR.brandAliases(c.name) }, OB.companyType ? { company_type: OB.companyType } : {});
    own = emptyOwnData(brand, cats, questions);
    own.competitors = OB.comps.filter(Boolean);
    own.about = { website: c.website, offer: c.offer, where: c.where };
    own.personas = personas;
    // Private buyers: Claude once a month without anyone setting it; an edit keeps the plan already there.
    if (OB.companyType === 'consumer') own.assistants = MONITOR.defaultPlan('consumer');
    own.runList = questions.map(q => q.id);
    // Same company (name and website unchanged): keep what belongs to it.
    // Another company starts empty, so nothing of the old one shows up.
    const same = !!prev && prev.brand && prev.brand.name.trim().toLowerCase() === brand.name.toLowerCase() && (prev.brand.domain || '') === domain;
    if (prev) {
      own.id = prev.id;
      if (same) {
        ['repeats', 'radarSeen', 'audit', 'pages', 'blocks', 'assistants'].forEach(k => { if (prev[k] !== undefined) own[k] = prev[k]; });  // an edit keeps the plan already there
        const kept = new Set(questions.map(q => q.id));
        own.runs = MONITOR.redetect((prev.runs || []).filter(r => kept.has(r.question_id)), brand.aliases, own.competitors);
        const pd = prev.demo || {};
        const pieces = (pd.pieces || []).map(x => Object.assign({}, x, { qs: (x.qs || []).filter(id => kept.has(id)) })).filter(x => x.qs.length);
        own.demo = Object.assign({}, own.demo, own.runs.length ? MONITOR.summarize(own.runs, brand, own.competitors, aboutIdsOf(own)) : {}, { pieces, radar: pd.radar || null });
      }
    }
    saveOwn(own);
    dropGuideDraft();
    try {
      if (!same) window.localStorage.removeItem('geo-engine:v1:own');
      window.sessionStorage.setItem('geo-engine:setup-later', '1');
    } catch (e) { /* storage unavailable */ }
    OB = null;
    mode = 'own'; saveMode('own');
    AUTO_CHECK = !!check && connectedIds().length > 0;
    // A website and a free Gemini key: read the site right away. With only
    // Claude connected the Website page offers it, because it costs money.
    AUTO_SITE = !!domain && !!KEYS.gemini && !(same && prev && prev.pages && prev.pages.length);
    boot({ tab: AUTO_CHECK ? 'runs' : 'overview' });
  }
  function obSetLang(lang) { try { window.localStorage.setItem('geo-engine:lang', lang); } catch (e) { /* storage unavailable */ } renderOnboarding(); }

  function renderOnboarding() {
    handlers = [];
    onKey = e => { if (e.key === 'Escape' && OB && OB.step > 0 && own && OB.edit) { OB = null; boot(); } };
    const lang = uiLang();
    document.documentElement.lang = lang;
    const L = obL(); const T = L.ui.ob; const R = L.ui.runs;
    const focused = document.activeElement && document.activeElement.id;
    const field = (id, label, key, ph, hint) => '<label for="' + id + '">' + esc(label) + '</label>' +
      '<input id="' + id + '" type="text" maxlength="120" value="' + esc(OB[key]) + '" placeholder="' + esc(ph) + '" ' + attr('input', e => { OB[key] = e.target.value; }) + ' ' + attr('keydown', e => { if (e.key === 'Enter') obGo(OB.step + 1); }) + '>' +
      (hint ? '<span class="small muted" style="margin-top:-4px">' + esc(hint) + '</span>' : '');
    const top = '<div class="ob-top"><span class="logo" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 32 32" fill="none"><path d="M9 16a7 7 0 1 0 7-7" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/><circle cx="16" cy="16" r="2.8" fill="currentColor"/></svg></span><b>GEO Engine</b>' +
      '<div class="lang" role="group" aria-label="Language" style="margin-left:auto"><button class="' + (lang === 'en' ? 'on' : '') + '" ' + click(() => obSetLang('en')) + '>EN</button><button class="' + (lang === 'de' ? 'on' : '') + '" ' + click(() => obSetLang('de')) + '>DE</button></div></div>';
    const stepper = OB.step > 0 ? '<ol class="ob-steps">' + T.steps.map((t, i) => '<li class="' + (i + 1 < OB.step ? 'done' : i + 1 === OB.step ? 'on' : '') + '"><span>' + (i + 1 < OB.step ? ic('check', 13) : i + 1) + '</span>' + esc(t) + '</li>').join('') + '</ol>' : '';
    const err = OB.err ? '<p class="ob-err" role="alert">' + esc(OB.err) + '</p>' : '';
    const nav = (nextLabel, nextFn, extra) => '<div class="ob-nav">' + (OB.step > 1 || (OB.step === 1 && !OB.edit) ? '<button class="btn ghost" ' + click(() => obGo(OB.step - 1)) + '>' + esc(T.back) + '</button>' : (OB.edit ? '<button class="btn ghost" ' + click(() => { OB = null; boot(); }) + '>' + esc(T.back) + '</button>' : '')) +
      (extra || '') + '<button class="btn big" ' + click(nextFn) + '>' + esc(nextLabel) + ic('arrow', 16) + '</button></div>';
    let body = '';
    if (OB.step === 0) {
      // Welcome: what the app does, shown on an invented example answer
      // (Contoso AI, the demo brand), then the three steps it takes.
      const W = T.w;
      const st = { c: ['var(--st-cited)', W.cited], m: ['var(--st-mentioned)', W.mentioned], a: ['var(--st-absent)', W.absent] };
      const preview = '<div class="ob-demo" aria-label="' + esc(W.previewLabel) + '">' +
        '<div class="ob-demo-q"><span class="small muted">' + esc(W.qLabel) + '</span><b>' + esc(W.q) + '</b></div>' +
        W.rows.map((r, i) => '<div class="ob-demo-r" style="animation-delay:' + (200 + i * 260) + 'ms"><span class="ob-demo-e">' + esc(r[0]) + '</span>' +
          '<span class="ob-demo-t">' + esc(r[2]) + '</span>' +
          '<span class="ob-chip" style="--c:' + st[r[1]][0] + '"><i></i>' + esc(st[r[1]][1]) + '</span></div>').join('') +
        '<div class="ob-demo-f" style="animation-delay:1000ms"><span>' + esc(W.score) + '</span><div class="ob-demo-bar"><i style="width:67%"></i></div><b class="num">2 / 3</b></div>' +
        '</div>';
      // Line drawing: question -> assistants -> sources -> result. One path,
      // the one where the company drops out, is drawn in the signal colour.
      const map = (() => {
        const M = W.map, eng = ['ChatGPT', 'Claude', 'Gemini'], ey = [100, 180, 260], sy = [70, 125, 180, 235, 290];
        const out = [[W.cited, 110], [W.mentioned, 180], [W.absent, 250]];
        const ln = (x1, y1, x2, y2, hot) => '<path class="' + (hot ? 'hot' : '') + '" d="M' + x1 + ' ' + y1 + 'C' + (x1 + 110) + ' ' + y1 + ' ' + (x2 - 110) + ' ' + y2 + ' ' + x2 + ' ' + y2 + '"/>';
        let p = '';
        ey.forEach((y, i) => { p += ln(150, 180, 420, y, i === 2); });
        ey.forEach((y, i) => sy.forEach((s, j) => { if (Math.abs(j - i * 2) <= 1) p += ln(420, y, 720, s, i === 2 && j === 4); }));
        sy.forEach((s, j) => out.forEach((o, k) => { if ((j <= 1 && k === 0) || (j >= 1 && j <= 3 && k === 1) || (j >= 3 && k === 2)) p += ln(720, s, 1010, o[1], j === 4 && k === 2); }));
        const node = (x, y, hot) => '<rect class="' + (hot ? 'hot' : '') + '" x="' + (x - 4) + '" y="' + (y - 4) + '" width="8" height="8"/>';
        const label = (x, y, t, cls) => '<text x="' + x + '" y="' + y + '" class="' + (cls || '') + '">' + esc(t) + '</text>';
        let n = node(150, 180);
        ey.forEach((y, i) => { n += node(420, y, i === 2) + label(420, y - 14, eng[i], 'mid' + (i === 2 ? ' hot' : '')); });
        sy.forEach((s, j) => { n += node(720, s, j === 4); });
        out.forEach((o, k) => { n += node(1010, o[1], k === 2) + label(1024, o[1] + 4, o[0], k === 2 ? 'hot' : ''); });
        const heads = [[150, M.question], [420, M.assistants], [720, M.sources], [1010, M.result]].map(h => label(h[0], 28, h[1].toUpperCase(), 'head')).join('');
        return '<div class="ob-map"><div class="ob-map-h"><h2>' + esc(W.mapTitle) + '</h2><p>' + esc(W.mapSub) + '</p></div>' +
          '<svg viewBox="0 0 1160 320" role="img" aria-label="' + esc(W.mapTitle + ' ' + W.mapSub) + '">' + heads + '<g class="ln">' + p + '</g>' + n + '</svg></div>';
      })();
      const how = '<div class="ob-how"><h2>' + esc(W.howTitle) + '</h2><div class="ob-how-g">' +
        W.how.map((h, i) => '<div class="ob-how-c"><span class="ob-how-i">' + ic(['questions', 'sources', 'write'][i], 18) + '</span><span class="small muted">' + esc(W.stepN(i + 1)) + '</span><b>' + esc(h[0]) + '</b><p>' + esc(h[1]) + '</p></div>').join('') +
        '</div></div>';
      body = '<div class="ob-welcome"><div class="ob-hero"><span class="ob-eyebrow">' + esc(W.eyebrow) + '</span><h1>' + esc(T.welcomeTitle) + '</h1><p>' + esc(T.welcomeText) + '</p>' +
        '<div class="ob-hero-actions"><button class="btn big" ' + click(() => obGo(1)) + '>' + esc(T.start) + ic('arrow', 16) + '</button>' +
        '<button class="btn plain big" ' + click(() => { OB = null; mode = 'demo'; saveMode('demo'); boot(); }) + '>' + esc(T.example) + '</button></div>' +
        '<ul class="ob-trust">' + W.trust.map(t => '<li>' + ic('check', 14) + esc(t) + '</li>').join('') + '</ul>' +
        (parkedList().length ? '<div class="ob-back">' + parkedList().map(x => '<button class="link s13" ' + click(() => { OB = null; switchCompany(x.id); }) + '>' + esc(T.backTo(x.name)) + '</button>').join('') + '</div>' : '') +
        '</div>' + preview + '</div>' + map + how;
    } else if (OB.step === 1) {
      body = '<div class="ob-card"><h1>' + esc(T.s1Title) + '</h1><p class="muted">' + esc(T.s1Text) + '</p>' +
        '<div class="ob-form">' + field('ob-name', T.name, 'name', T.namePh) + field('ob-web', T.website, 'website', T.websitePh, T.websiteHint) +
        field('ob-offer', T.offer, 'offer', T.offerPh, T.offerHint) + field('ob-where', T.where, 'where', T.wherePh) +
          '<label for="ob-type">' + esc(T.type) + '</label><select id="ob-type" ' + attr('change', e => { OB.companyType = e.target.value; }) + '>' +
          [['', T.typeNone], ['startup', T.typeStartup], ['small', T.typeSmall], ['large', T.typeLarge], ['consumer', T.typeConsumer]].map(o => '<option value="' + o[0] + '"' + (OB.companyType === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>').join('') + '</select>' +
          '<span class="small muted" style="margin-top:-4px">' + esc(T.typeHint) + '</span></div>' +
        '<div class="ob-prods"><b class="s14">' + esc(T.prods) + '</b><span class="small muted">' + esc(T.prodsText) + '</span>' +
        OB.products.map((p, i) => '<div class="prod-row ob-prod"><label class="s13" for="ob-prod-n-' + i + '"><span>' + esc(T.prodName) + '</span><input id="ob-prod-n-' + i + '" type="text" maxlength="80" placeholder="' + esc(T.prodNamePh) + '" value="' + esc(p.name) + '" ' + attr('input', e => { p.name = e.target.value; }) + '></label>' +
          '<label class="s13" for="ob-prod-p-' + i + '"><span>' + esc(T.prodPage) + '</span><input id="ob-prod-p-' + i + '" type="url" maxlength="300" placeholder="https://…" value="' + esc(p.page) + '" ' + attr('input', e => { p.page = e.target.value; }) + '></label>' +
          (OB.products.length > 1 ? '<button class="icon" aria-label="' + esc(T.prodRemove(p.name || String(i + 1))) + '" ' + click(() => { OB.products.splice(i, 1); renderOnboarding(); }) + '>' + ic('x', 13) + '</button>' : '') + '</div>').join('') +
        '<button class="link s13" style="align-self:flex-start" ' + click(() => { OB.products.push({ name: '', page: '' }); renderOnboarding(); const el = document.getElementById('ob-prod-n-' + (OB.products.length - 1)); if (el) el.focus(); }) + '>+ ' + esc(T.prodAdd) + '</button></div>' + err +
        (OB.edit ? '<p class="small" style="color:var(--amber);margin:0">' + esc(T.editNote) + '</p>' : '') +
        nav(T.next, () => obGo(2)) +
        (!OB.edit ? '<p class="ob-restore small muted">' + esc(T.restore) + ' <label for="ob-backup" class="link" style="cursor:pointer">' + esc(T.restoreLink) + '</label><input id="ob-backup" type="file" accept="application/json,.json" class="sr" ' + attr('change', loadBackup) + '></p>' : '') +
        (IS_LOCAL && !OB.edit ? '<div class="ob-dev">' + (MON && MON.target ? '<button class="link s13" ' + click(() => { OB = null; useTarget(); }) + '>' + esc(T.devTarget) + '</button>' : '') +
          '<label for="ob-export" class="link s13" style="cursor:pointer">' + esc(T.devExport) + '</label><input id="ob-export" type="file" accept="application/json,.json" class="sr" ' + attr('change', loadExportSetup) + '></div>' : '') + '</div>';
    } else if (OB.step === 2) {
      const con = connectedIds();
      const keyBox = id => {
        const e = ENGINE_LIST.find(x => x.id === id); const on = !!KEYS[id]; const msg = OB.keyMsg[id] || '';
        const steps = T[id === 'gemini' ? 'gem' : id === 'claude' ? 'cla' : 'gpt'];
        return '<div class="ob-key' + (on ? ' on' : '') + '"><div class="key-top"><span class="swatch" style="background:var(--viz-' + (ENGINE_LIST.indexOf(e) + 1) + ')"></span><b>' + esc(e.name) + '</b><span class="small muted">' + esc(R.price[id]) + '</span>' +
          (on ? '<span class="chip cited" style="margin-left:auto">' + ic('check', 13) + esc(R.connected) + '</span>' : '') + '</div>' +
          (on ? '' : '<ol class="ob-howto">' + steps.map(x => '<li>' + esc(x) + '</li>').join('') + '</ol>' +
            '<a class="btn plain sm" style="align-self:flex-start;text-decoration:none" target="_blank" rel="noopener noreferrer" href="' + KEY_LINKS[id] + '">' + esc(T.open[id]) + extIcon + '</a>' +
            '<div class="key-in"><label for="ob-key-' + id + '" class="sr">' + esc(R.paste(e.name)) + '</label><input id="ob-key-' + id + '" type="password" autocomplete="off" spellcheck="false" placeholder="' + esc(R.paste(e.name)) + '" value="' + esc(OB.keyDraft[id] || '') + '" ' +
            attr('input', ev => { OB.keyDraft[id] = ev.target.value; }) + ' ' + attr('keydown', ev => { if (ev.key === 'Enter') obConnect(id); }) + '>' +
            '<button class="btn" ' + (msg === 'checking' ? 'disabled ' : '') + click(() => obConnect(id)) + '>' + esc(msg === 'checking' ? R.checking : R.connect) + '</button></div>') +
          (msg === 'bad' ? '<span class="s13 warn">' + esc(R.badKey) + '</span>' : msg === 'credit' ? '<span class="s13" style="color:var(--amber)">' + esc(R.noCredit) + '</span>' : msg && msg !== 'ok' && msg !== 'checking' ? '<span class="s13 warn">' + esc(msg) + '</span>' : '') + '</div>';
      };
      body = '<div class="ob-card"><h1>' + esc(T.s2Title) + '</h1><p class="muted">' + esc(T.s2Text) + '</p>' + keyBox('gemini') +
        (OB.more || KEYS.claude || KEYS.gpt ? keyBox('claude') + keyBox('gpt') : '<button class="link s13" style="align-self:flex-start" ' + click(() => { OB.more = true; renderOnboarding(); }) + '>+ ' + esc(T.more) + '</button>') +
        '<p class="small muted" style="margin:0;display:flex;gap:6px;align-items:center">' + ic('check', 13) + esc(T.keySafe) + '</p>' + err +
        nav(con.length ? T.next : T.skip, () => obGo(3)) + '</div>';
    } else if (OB.step === 3) {
      let inner;
      const langOpts = cur => { const codes = Object.keys(T.langs); if (codes.indexOf(cur) === -1) codes.push(cur); return codes.map(c => '<option value="' + esc(c) + '"' + (c === cur ? ' selected' : '') + '>' + esc(T.langs[c] || c) + '</option>').join(''); };
      if (OB.busy) {
        inner = '<div class="ob-wait"><span class="spinner" aria-hidden="true"></span><div><b>' + esc(T.thinkingP(ENGINE_LIST.find(e => e.id === OB.busy).name)) + '</b><span class="small muted">' + esc(T.thinkingSlow) + '</span></div>' +
          '<button class="btn sm plain" style="margin-left:auto" ' + click(() => obSimplePersonas('')) + '>' + esc(T.useSimpleP) + '</button></div>';
      } else {
        inner = (OB.note ? '<p class="small" style="color:var(--amber);margin:0">' + esc(OB.note) + '</p>' : '') +
          '<div class="ob-list">' + OB.personas.map((p, i) => '<div class="ob-q ob-p">' +
            '<input type="checkbox" aria-label="' + esc(T.usePersona(p.name)) + '"' + (OB.pOn[i] ? ' checked' : '') + ' ' + attr('change', () => { OB.pOn[i] = !OB.pOn[i]; OB.err = ''; renderOnboarding(); }) + '>' +
            '<div class="ob-p-body"><div class="ob-p-row"><label for="ob-pn-' + i + '" class="sr">' + esc(T.personaName) + '</label>' +
            '<input id="ob-pn-' + i + '" type="text" maxlength="60" value="' + esc(p.name) + '" placeholder="' + esc(T.personaPh) + '" ' + attr('input', e => { p.name = e.target.value; }) + '>' +
            '<label for="ob-pl-' + i + '" class="sr">' + esc(T.personaLang) + '</label><select id="ob-pl-' + i + '" ' + attr('change', e => { p.lang = e.target.value; }) + '>' + langOpts(p.lang) + '</select></div>' +
            (p.who ? '<span class="small muted">' + esc(p.who) + '</span>' : '') + '</div></div>').join('') + '</div>' +
          '<button class="link s13" style="align-self:flex-start" ' + click(() => { const n = OB.personas.length + 1; OB.personas.push({ id: 'p' + Date.now().toString(36), name: '', who: '', lang: uiLang() }); OB.pOn.push(true); renderOnboarding(); const el = document.getElementById('ob-pn-' + (n - 1)); if (el) el.focus(); }) + '>+ ' + esc(T.addPersona) + '</button>';
      }
      body = '<div class="ob-card"><h1>' + esc(T.s3pTitle) + '</h1><p class="muted">' + esc(T.s3pText(company().name)) + '</p>' + inner + err +
        (OB.busy ? '' : nav(T.next, () => obGo(4))) + '</div>';
    } else if (OB.step === 4) {
      let inner;
      if (OB.busy) {
        inner = '<div class="ob-wait"><span class="spinner" aria-hidden="true"></span><div><b>' + esc(T.thinking(ENGINE_LIST.find(e => e.id === OB.busy).name)) + '</b><span class="small muted">' + esc(T.thinkingSlow) + '</span></div>' +
          '<button class="btn sm plain" style="margin-left:auto" ' + click(() => obSimpleQuestions('')) + '>' + esc(T.useSimple) + '</button></div>';
      } else {
        const qs = OB.sugg.questions;
        const group = p => {
          const idx = qs.map((q, i) => i).filter(i => qs[i].persona === p.id);
          return '<div class="ob-group"><div class="ob-group-h"><b>' + esc(p.name) + '</b><span class="chip">' + esc(T.langs[p.lang] || p.lang) + '</span></div>' +
            '<div class="ob-list">' + idx.map(i => '<label class="ob-q"><input type="checkbox"' + (OB.picked[i] ? ' checked' : '') + ' ' + attr('change', () => { OB.picked[i] = !OB.picked[i]; OB.err = ''; renderOnboarding(); }) + '><span lang="' + esc(qs[i].lang || '') + '">' + esc(qs[i].text) + '</span>' + (qs[i].issues && qs[i].issues.length ? '<span class="small muted">' + esc(T.issues(qs[i].issues)) + '</span>' : '') + (qs[i].season && OCCASIONS_ALL.some(o => o.id === qs[i].season) ? '<span class="small muted" data-ob="season">' + esc(T.seasonTag(obOccasionLabel(qs[i].season))) + '</span>' : '') + '</label>').join('') + '</div>' +
            '<div class="key-in"><label for="ob-newq-' + esc(p.id) + '" class="sr">' + esc(T.addPh) + '</label><input id="ob-newq-' + esc(p.id) + '" type="text" maxlength="300" placeholder="' + esc(T.addFor(p.name)) + '" value="' + esc(OB.newQ[p.id] || '') + '" ' + attr('input', e => { OB.newQ[p.id] = e.target.value; }) + ' ' +
            attr('keydown', e => { if (e.key === 'Enter') addQ(p); }) + '><button class="btn plain" ' + click(() => addQ(p)) + '>' + esc(T.add) + '</button></div></div>';
        };
        inner = (OB.note ? '<p class="small" style="color:var(--amber);margin:0">' + esc(OB.note) + '</p>' : '') +
          activePersonas().map(group).join('') +
          '<span class="small muted">' + esc(T.picked(OB.picked.filter(Boolean).length)) + '</span>' +
          '<div class="ob-comps"><b class="s14">' + esc(T.comps) + '</b><span class="small muted">' + esc(T.compsText) + '</span><div class="ob-chips">' +
          OB.comps.map((c, i) => '<span class="pill on" style="display:inline-flex;align-items:center;gap:4px">' + esc(c) + '<button class="icon" style="width:18px;height:18px" aria-label="Remove ' + esc(c) + '" ' + click(() => { OB.comps.splice(i, 1); renderOnboarding(); }) + '>' + ic('x', 11) + '</button></span>').join('') + '</div>' +
          '<div class="key-in"><label for="ob-newc" class="sr">' + esc(T.compPh) + '</label><input id="ob-newc" type="text" maxlength="60" placeholder="' + esc(T.compPh) + '" value="' + esc(OB.newComp) + '" ' + attr('input', e => { OB.newComp = e.target.value; }) + ' ' +
          attr('keydown', e => { if (e.key === 'Enter') addC(); }) + '><button class="btn plain" ' + click(addC) + '>' + esc(T.add) + '</button></div></div>';
      }
      body = '<div class="ob-card"><h1>' + esc(T.s3Title) + '</h1><p class="muted">' + esc(T.s3Text(company().name)) + '</p>' + inner + err +
        (OB.busy ? '' : nav(T.next, () => obGo(5))) + '</div>';
    } else {
      const con = ENGINE_LIST.filter(e => KEYS[e.id]);
      const n = OB.picked.filter(Boolean).length;
      const usd = con.reduce((a, e) => a + (engineCfgOf(e.id).usd_per_call || 0) * n, 0);
      const money = v => v.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
      body = '<div class="ob-card"><h1>' + esc(T.s4Title) + '</h1>' +
        (con.length ? '<p>' + esc(T.s4Text(n, con.map(e => e.name).join(lang === 'de' ? ' und ' : ' and '))) + '</p><p class="muted s14" style="margin:0">' + esc(T.s4Cost(usd ? money(usd) : T.free, Math.max(1, Math.ceil(n * 10 / 60)))) + '</p>' +
          '<div class="ob-nav"><button class="btn ghost" ' + click(() => obGo(4)) + '>' + esc(T.back) + '</button><button class="btn plain" ' + click(() => obFinish(false)) + '>' + esc(T.s4Later) + '</button>' +
          '<button class="btn big" ' + click(() => obFinish(true)) + '>' + ic('runs', 17) + esc(T.s4Btn) + '</button></div>'
          : '<p>' + esc(T.s4NoKey) + '</p><div class="ob-nav"><button class="btn ghost" ' + click(() => obGo(4)) + '>' + esc(T.back) + '</button><button class="btn big" ' + click(() => obFinish(false)) + '>' + esc(T.s4Open) + ic('arrow', 16) + '</button></div>') + '</div>';
    }
    function addQ(p) { const t = String(OB.newQ[p.id] || '').trim(); if (t.length < 8) return; OB.sugg.questions.push({ text: t.slice(0, 300), topic: '', persona: p.id, lang: p.lang }); OB.picked.push(true); OB.newQ[p.id] = ''; renderOnboarding(); }
    function addC() { const t = OB.newComp.trim(); if (!t) return; if (OB.comps.indexOf(t) === -1) OB.comps.push(t.slice(0, 60)); OB.newComp = ''; renderOnboarding(); }
    root.innerHTML = '<div class="ob' + (OB.step === 0 ? ' ob-wide' : '') + '">' + top + stepper + body + '</div>';
    saveGuideDraft();
    const f = (focused && document.getElementById(focused)) || root.querySelector('.ob input[type=text], .ob input[type=password]');
    if (f && OB.step > 0) { try { f.focus({ preventScroll: true }); } catch (e) { /* not focusable */ } }
  }

  // Whole setup from a monitoring export (export_monitoring.py writes a
  // "setup" section: the target's brand, topics and questions). Question ids
  // come from the export, so old per-question state is cleared, as in submitSetup.
  function loadExportSetup(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed || !parsed.results || !validSetup(parsed.setup)) throw new Error('not a monitoring export with setup');
        own = emptyOwnData(parsed.setup.brand, parsed.setup.categories, parsed.setup.questions, parsed.setup.proof);
        own.runList = runListFromSetup(parsed.setup);
        own.demo = demoFromExport(parsed, null);
        applySiteAudit(own, parsed);
        saveOwn(own);
        try { window.localStorage.removeItem('geo-engine:v1:own'); } catch (err) { /* storage unavailable */ }
        boot();
      } catch (err) {
        OB.err = 'Could not read that file. Expected monitoring_export.json from scripts/export_monitoring.py.';
        renderOnboarding();
      }
    };
    reader.readAsText(file);
  }
  // ---------- Products and topics: one in focus ----------
  // A company covers several products or topics. With one in focus, every page
  // shows only its questions, answers and checks, its own competitors and its
  // own page. Remembered per mode in this browser.
  const focusKey = () => 'geo-engine:focus:' + mode;
  const loadFocus = () => lsGet(focusKey());
  function saveFocus(id) { try { if (id) window.localStorage.setItem(focusKey(), id); else window.localStorage.removeItem(focusKey()); } catch (e) { /* storage unavailable */ } }
  // Ids of questions about the brand itself: kept out of the visibility rate.
  // A function declaration, so the alias upgrade at start-up can call it before this line.
  function aboutIdsOf(o) { return ((o && o.questions) || []).filter(q => q.about_brand).map(q => q.id); }
  // Every competitor a company's answers are searched for: its own list and each product's.
  function competitorsOf(o) {
    const seen = new Set();
    const base = (o && (o.competitors || (o.demo && o.demo.competitors))) || [];
    return base.concat(...((o && o.categories) || []).map(c => c.competitors || [])).filter(n => { const k = String(n).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  }
  // The data the pages read, cut down to one topic. Saving still goes to the full data.
  function focusData(all, id) {
    const cat = (all.categories || []).find(c => c.id === id);
    const qs = (all.questions || []).filter(q => (q.categories || []).includes(id));
    if (!cat || !qs.length) return all;
    const ids = new Set(qs.map(q => q.id));
    const pick = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => ids.has(k)));
    const demo = Object.assign({}, all.demo, {
      results: pick(all.demo.results), answers: pick(all.demo.answers),
      pieces: (all.demo.pieces || []).filter(p => (p.qs || []).some(q => ids.has(q))),
      competitors: cat.competitors && cat.competitors.length ? cat.competitors : (all.demo.competitors || []),
    });
    const out = Object.assign({}, all, { questions: qs, demo });
    if (Array.isArray(all.runs) && all.runs.length) {
      out.runs = all.runs.filter(r => ids.has(r.question_id));
      const counted = MONITOR.excludeAbout(out.runs, aboutIdsOf(all));
      const forTrend = MONITOR.withSettled(counted, all.brand && all.brand.domain);
      const t = MONITOR.buildTrend(forTrend);
      Object.assign(demo, { trend: t.map(w => w.rate), trend_ci: t, trend_engines: MONITOR.buildTrendEngines(forTrend), week_cells: MONITOR.buildWeekCells(forTrend), cited_sources: MONITOR.buildCitedSources(counted, (all.brand && all.brand.domain) || '') });
    }
    return out;
  }

  // ---------- Main app ----------
  function boot(init) {
    const ALL_D = mode === 'own' ? own : window.GEO_DATA;
    const FOCUS = (() => { const f = loadFocus(); return f && (ALL_D.categories || []).some(c => c.id === f) ? f : null; })();
    const D = FOCUS ? focusData(ALL_D, FOCUS) : ALL_D;
    const FOCUS_CAT = FOCUS ? ALL_D.categories.find(c => c.id === FOCUS) : null;
    const BRAND = D.brand;
    // Exports carry older answers too (marked "older", for before / after of a
    // published page): they feed RUN_ROWS, but only the latest are shown as answers.
    const ALL_ANSWERS = (D.demo && D.demo.answers) || {};
    const ANSWERS = {};
    Object.keys(ALL_ANSWERS).forEach(qid => { ANSWERS[qid] = (ALL_ANSWERS[qid] || []).filter(a => !a.older); });
    // In focus: the product's competitors (or the company's); otherwise all of them.
    const COMPETITORS = FOCUS ? ((D.demo && D.demo.competitors) || []) : mode === 'own' ? competitorsOf(D) : ((D.demo && D.demo.competitors) || []);
    const BRAND_NAMES = (BRAND.aliases && BRAND.aliases.length ? BRAND.aliases : [BRAND.name || BRAND.short]).filter(Boolean);
    const STR = window.makeStrings(BRAND.short);
    const ENGINES = [{ id: 'claude', name: 'Claude' }, { id: 'gpt', name: 'ChatGPT' }, { id: 'gemini', name: 'Gemini' }];
    const TYPES = ['statement', 'definition', 'figure', 'case', 'quote', 'faq'];
    // Top-level nav is Overview + 2 groups, instead of 7 flat tabs: "Monitor" is
    // what the engines are doing (the read side), "Improve" is what to do about
    // it (the act side). Each group's children render as a second-level tab row.
    // Website (find the gap) and Write (close it) are the actual workflow;
    // Library is reference material you dip into, not a destination -- kept
    // last/rightmost so it's still one click away without competing with the
    // two active steps.
    // Radar sits next to Questions: it suggests the questions to add next.
    const GROUPS = { monitor: ['questions', 'radar', 'runs', 'sources', 'impact'], improve: ['website', 'write', 'library'] };
    const GROUP_OF = {};
    Object.keys(GROUPS).forEach(g => GROUPS[g].forEach(id => { GROUP_OF[id] = g; }));
    const TYPE_FG = { statement: 'var(--type-statement)', definition: 'var(--type-definition)', figure: 'var(--type-figure)', case: 'var(--type-case)', quote: 'var(--type-quote)', faq: 'var(--type-faq)' };
    // Namespaced per mode so switching demo <-> own brand never mixes up
    // activations/custom questions/drafts/audit checkmarks between the two.
    const STORE_KEY = 'geo-engine:v1:' + mode;

    // ---------- Data preparation ----------
    const CATS = D.categories.map(c => ({ id: c.id, kw: c.keywords }));
    // Findings from the stored answers (TASKS.md I1-I3). No API calls.
    const PERSONAS = (mode === 'own' && own && own.personas) || [];
    const personaName = id => { const p = PERSONAS.find(x => x.id === id); return p ? p.name : ''; };
    const HAS_RUNS = mode === 'own' && own && Array.isArray(D.runs) && D.runs.length > 0;
    // The demo has stored answers but no rows; rebuild rows from them so the
    // findings, the report and the studio's "today" panel show in the demo too.
    const ENG_CODE_ORDER = ['claude', 'gpt', 'gemini'];
    // Results loaded from a scheduled GitHub run carry the latest answers (with
    // their links) but no raw rows, so those are rebuilt the same way.
    const RUN_ROWS = HAS_RUNS ? D.runs : Object.keys(ALL_ANSWERS).reduce((acc, qid) => acc.concat((ALL_ANSWERS[qid] || []).filter(a => !a.variant).map(a => {
      const code = ((D.demo.results[qid] || {}).r || '').split(' ')[ENG_CODE_ORDER.indexOf(a.engine)] || '';
      const named = typeof a.named === 'boolean' ? a.named : /^[cm]/.test(code);
      return { question_id: qid, engine: a.engine, timestamp: (a.date || '2026-01-01') + 'T00:00:00Z', answer_text: a.text || '', mentioned: named ? 1 : 0, cited_urls: Array.isArray(a.cited) ? a.cited : [], variant: 0 };
    })), []);
    // Answers for every question: from checks in the browser or loaded from a
    // GitHub run. The demo keeps answer texts for a few questions only.
    const FULL_ANSWERS = mode === 'own' && RUN_ROWS.length > 0;
    const INS = RUN_ROWS.length ? {
      personas: MONITOR.personaStats(D.questions, D.demo.results || {}, PERSONAS),
      site: MONITOR.ownSiteUse(RUN_ROWS, BRAND.domain),
      missed: FULL_ANSWERS ? MONITOR.missedCompetitors(RUN_ROWS, BRAND_NAMES, COMPETITORS,
        { exclude: D.categories.reduce((a, c) => a.concat([c.label_en, c.label_de], c.keywords || []), []) }) : [],
    } : null;
    if (INS) {
      const last = RUN_ROWS.reduce((m, r) => r.timestamp > m ? r.timestamp : m, '');
      INS.last = last;
      INS.counts = MONITOR.nameCounts(RUN_ROWS, BRAND_NAMES, COMPETITORS);
      INS.sources = FULL_ANSWERS ? MONITOR.topSources(RUN_ROWS, BRAND.domain) : [];
      INS.gaps = MONITOR.sourceGaps(RUN_ROWS, BRAND_NAMES, COMPETITORS, BRAND.domain);
      INS.enginesRan = [...new Set(RUN_ROWS.map(r => r.engine))];
      INS.findings = MONITOR.findings({ personas: INS.personas, site: INS.site, missed: INS.missed, counts: INS.counts, sources: INS.sources, gaps: INS.gaps,
        daysSinceCheck: FULL_ANSWERS && last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : null, enginesRan: INS.enginesRan })
        // The demo keeps answer texts for a few questions only, so counts from them
        // would contradict the totals; show only what is based on every question.
        .filter(f => FULL_ANSWERS || f.kind !== 'competitorAhead');
    }
    // Latest stored answer per question and engine, for the "site used, brand not named" note.
    const LATEST_ROW = {};
    RUN_ROWS.forEach(r => { if (r.variant) return; const k = r.question_id + '|' + r.engine; if (!LATEST_ROW[k] || r.timestamp > LATEST_ROW[k].timestamp) LATEST_ROW[k] = r; });
    const QUESTIONS = D.questions.map(q => {
      const res = D.demo.results[q.id];
      return { id: q.id, text: q.text, tags: q.categories, key: q.key, about: !!q.about_brand, custom: !!q.custom, group: q.group || '', season: q.season || null, persona: q.persona || null, lang: q.lang || '', tr: q.tr || '', engines: MONITOR.cleanEngines(q.engines), comp: res ? res.competitor : null, share: res && res.share ? res.share : null, r: res ? CORE.parseResult(res.r) : null };
    });
    const BASE_BLOCKS = D.blocks.map(b => ({ id: b.id, type: b.type, tags: b.categories, de: b.text_de, en: b.text_en, source: b.source, placeholder: b.placeholder }));
    // Like allQ() for questions: content blocks added in-browser (no terminal, no
    // API key, no backend — just localStorage) merge in alongside the bundled ones.
    const allBlocksList = () => BASE_BLOCKS.concat(state.customBlocks.map(cb => ({ id: cb.id, type: cb.type, tags: cb.categories, de: cb.text, en: cb.text, source: cb.source || null, placeholder: !!cb.placeholder || MONITOR.hasPlaceholder(cb.text) })));

    // ---------- Helpers ----------
    const overlaps = CORE.overlaps;
    const pct = CORE.pct;
    const DEFAULT_Q = (QUESTIONS[0] && QUESTIONS[0].id) || 'q1';
    const DEFAULT_CAT = (CATS[0] && CATS[0].id) || 'general';

    // ---------- State ----------
    const saved = load();
    const state = Object.assign({
      lang: 'en', tab: 'overview', scope: 'key', cmpAll: false, onlyGaps: false, srcFilter: 'all',
      libCat: 'all', libType: 'all', allBlocks: false, selectedQ: DEFAULT_Q,
      newQ: '', newOcc: '', newCat: DEFAULT_CAT, formMsg: '', copied: null,
      newBlockType: 'statement', newBlockText: '', newBlockCats: [], blockMsg: '', monitoringMsg: '', pagesMsg: '',
      importText: '', importSource: '', importCands: [], importMsg: '', polished: {}, polishedFrom: {}, factConfirm: {}, polishEdit: {}, rewrites: {}, rewriteOpen: null, aiFile: null, claims: {}, noteOpen: null, products: null,
      active: {}, custom: [], customBlocks: [], drafts: {}, auditDone: {}, baseline: null, radarHidden: {}, radarTracked: {},
      radarFilter: 'all', radarShowHidden: false, proof: null, proofStart: '',
      // Redesign: overlays, filters, sorting. Not persisted.
      drawerQ: null, palette: false, palQuery: '', palSel: 0, help: false, navOpen: false, qSel: -1, setup: false, setupOpen: null, resetAsk: false, report: false, reportEdit: false, deck: false, deckAt: 0, logoMsg: '', editBlock: null, pubFor: null,
      qSearch: '', qTopic: 'all', qPersona: 'all', qSort: 'default', qDir: 1, srcSearch: '', srcSort: 'cites', libSearch: '',
      fx: 'page', keyDraft: {}, keyMsg: {}
    }, saved, init || {});

    function load() {
      try {
        const raw = window.localStorage.getItem(STORE_KEY);
        const v = raw ? JSON.parse(raw) : {};
        // Language is one setting for the whole app, not per mode.
        let lang = v.lang;
        try { lang = window.localStorage.getItem('geo-engine:lang') || lang; } catch (e) { /* storage unavailable */ }
        return {
          lang: lang === 'de' || lang === 'en' ? lang : browserLang(), active: v.active || {}, custom: Array.isArray(v.custom) ? v.custom : [],
          customBlocks: Array.isArray(v.customBlocks) ? v.customBlocks : [], drafts: v.drafts || {}, auditDone: v.auditDone || {},
          baseline: v.baseline && Array.isArray(v.baseline.pages) ? v.baseline : null,
          // Unreviewed suggestions survive a reload, so review work isn't lost.
          importCands: Array.isArray(v.importCands) ? v.importCands : [], importSource: typeof v.importSource === 'string' ? v.importSource : '',
          polished: v.polished && typeof v.polished === 'object' ? v.polished : {}, polishedFrom: v.polishedFrom && typeof v.polishedFrom === 'object' ? v.polishedFrom : {}, factConfirm: v.factConfirm && typeof v.factConfirm === 'object' ? v.factConfirm : {},
          radarHidden: v.radarHidden && typeof v.radarHidden === 'object' ? v.radarHidden : {}, radarTracked: v.radarTracked && typeof v.radarTracked === 'object' ? v.radarTracked : {},
          rewrites: v.rewrites && typeof v.rewrites === 'object' ? v.rewrites : {},
          claims: v.claims && typeof v.claims === 'object' ? v.claims : {},
          proof: v.proof && typeof v.proof === 'object' && v.proof.groups ? v.proof : null
        };
      } catch (e) { return {}; }
    }
    function persist() {
      try {
        window.localStorage.setItem('geo-engine:lang', state.lang);
        window.localStorage.setItem(STORE_KEY, JSON.stringify({ lang: state.lang, active: state.active, custom: state.custom, customBlocks: state.customBlocks, drafts: state.drafts, auditDone: state.auditDone, baseline: state.baseline, importCands: state.importCands, importSource: state.importSource, polished: state.polished, polishedFrom: state.polishedFrom, factConfirm: state.factConfirm, radarHidden: state.radarHidden, radarTracked: state.radarTracked, rewrites: state.rewrites, claims: state.claims, proof: state.proof }));
      } catch (e) { /* storage unavailable – state stays in memory */ }
    }
    // fx names the one element that should play its entrance animation on
    // this render ('page', 'drawer', 'palette', 'help'); render() clears it,
    // so later re-renders don't replay the animation.
    function set(patch) {
      // A new page (or the next writing step) starts at its top, not where the last one was scrolled to.
      const nav = patch.tab && patch.tab !== state.tab;
      if (patch.tab && patch.tab !== state.tab) Object.assign(patch, { fx: 'page', navOpen: false, drawerQ: null, qSel: -1 });
      Object.assign(state, patch); persist(); render();
      if (nav) window.scrollTo(0, 0);
    }

    // ---------- Domain logic ----------
    const L = () => STR[state.lang];
    // Explain mode is on by default in the demo, where people look around;
    // a choice made with the toggle is remembered for both modes.
    const EXPLAIN_KEY = 'geo-engine:explain';
    try { const v = window.localStorage.getItem(EXPLAIN_KEY); EXPLAIN.on = v === null ? mode === 'demo' : v === '1'; } catch (e) { EXPLAIN.on = mode === 'demo'; }
    EXPLAIN.text = k => (L().x || {})[k] || null;
    function toggleExplain() {
      EXPLAIN.on = !EXPLAIN.on;
      try { window.localStorage.setItem(EXPLAIN_KEY, EXPLAIN.on ? '1' : '0'); } catch (e) { /* storage unavailable */ }
      render();
      toast(L().explainToast(EXPLAIN.on));
    }
    // Topic labels come from categories.json (label_en/label_de).
    const CAT_BY_ID = Object.fromEntries(D.categories.map(c => [c.id, c]));
    const catLabel = id => { const c = CAT_BY_ID[id]; return (c && (state.lang === 'de' ? c.label_de : c.label_en)) || id; };
    const catLabels = tags => tags.map(catLabel).join(' · ');
    const blockText = b => state.lang === 'de' ? b.de : b.en;
    // Questions added in the browser that an export already brought back
    // (same id) are listed once.
    // A question asked in another language than the app is read in: shown in the app's language when a
    // translation exists, with the question really asked beneath it; without one, the asked text and its language.
    const otherLang = q => !!(q && q.lang && q.lang !== state.lang);
    const qShown = q => otherLang(q) && q.tr ? q.tr : q.text;
    const qAsked = q => {
      if (!otherLang(q)) return '';
      const A = L().ui.asked;
      return '<span class="asked" ' + (q.tr ? 'lang="' + esc(q.lang) + '"' : '') + '>' + esc(q.tr ? A.as(A.langs[q.lang] || q.lang, q.text) : A.in(A.langs[q.lang] || q.lang)) + '</span>';
    };
    const qTip = q => otherLang(q) ? (q.tr ? q.tr + ' · ' : '') + L().ui.asked.as(L().ui.asked.langs[q.lang] || q.lang, q.text) : q.text;
    const allQ = () => QUESTIONS.concat(state.custom.filter(c => !QUESTIONS.some(q => q.id === c.id)));
    // Questions the last saved or exported run list contains start switched on.
    const SAVED_RUN = mode === 'own' && own && Array.isArray(own.runList) ? new Set(own.runList) : null;
    const isActive = q => state.active[q.id] === undefined ? (q.key || !!q.custom || !!(SAVED_RUN && SAVED_RUN.has(q.id))) : state.active[q.id];
    // Questions about the brand itself ("What is <brand>?") expect it to be named:
    // they stay out of gaps, hits and the visibility rate.
    const isCounted = q => isActive(q) && !q.about;

    // ---------- Seasonal questions: asked only inside their window (core.js, mirrors monitoring/seasons.py) ----------
    const OCCASIONS = D.occasions || OCCASIONS_ALL;
    const todayIso = () => new Date().toISOString().slice(0, 10);
    const inSeasonNow = q => CORE.inSeason(q, todayIso(), OCCASIONS);
    const occasionLabel = id => { const o = OCCASIONS.find(x => x.id === id); return o ? (state.lang === 'de' ? o.label.de : o.label.en) : id; };
    const dayLabel = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: state.lang === 'de' ? '2-digit' : 'short', timeZone: 'UTC' });
    // "Christmas · 15 Oct–24 Dec, running now" / "... paused until 15 Oct"
    function seasonLine(q) {
      if (!q.season) return '';
      try {
        const sp = CORE.seasonSpan(q.season, todayIso(), OCCASIONS);
        return L().ui.season.line(occasionLabel(q.season.occasion), dayLabel(sp.from), dayLabel(sp.to), sp.open, dayLabel(sp.from));
      } catch (e) { return occasionLabel(q.season.occasion); }
    }
    // The occasion picker next to "new question": all year, or one occasion from the calendar.
    const seasonPicker = () => '<label for="newocc" class="sr">' + esc(L().ui.season.pick) + '</label><select id="newocc" data-x="season" ' + attr('change', e => { state.newOcc = e.target.value; }) + '>' +
      '<option value="">' + esc(L().ui.season.allYear) + '</option>' +
      OCCASIONS.map(o => '<option value="' + esc(o.id) + '"' + (state.newOcc === o.id ? ' selected' : '') + '>' + esc(L().ui.season.add + ': ' + (state.lang === 'de' ? o.label.de : o.label.en)) + '</option>').join('') + '</select>';

    function status(q, eng) {
      if (!isActive(q)) return { k: 'inactive' };
      if (q.r) return { k: q.r[eng][0], p: q.r[eng][1], s: q.share ? q.share[eng] || null : null };
      return { k: 'notrun' };
    }
    const absentCount = q => ENGINES.filter(e => status(q, e.id).k === 'absent').length;
    // No engine that answered names the brand. Counts only engines that ran,
    // so a brand checked with one assistant is not measured against three.
    const answeredCount = q => ENGINES.filter(e => ['cited', 'mentioned', 'absent'].includes(status(q, e.id).k)).length;
    const isFullGap = q => answeredCount(q) > 0 && absentCount(q) === answeredCount(q);
    const isGap = q => absentCount(q) > 0;
    const isHit = k => k === 'cited' || k === 'mentioned';

    function catStats(catId) {
      const qs = allQ().filter(q => isCounted(q) && q.tags.indexOf(catId) !== -1);
      const gapQs = qs.filter(isGap).sort((a, b) => (b.key - a.key) || (absentCount(b) - absentCount(a)));
      let answers = 0, hits = 0;
      qs.forEach(q => ENGINES.forEach(e => {
        const k = status(q, e.id).k;
        if (k === 'absent' || isHit(k)) answers++;
        if (isHit(k)) hits++;
      }));
      return { qs, gapQs, answers, hits };
    }

    const scoreDraft = CORE.scoreDraft;

    function openDraft(qid) { set({ tab: 'write', selectedQ: qid, allBlocks: false }); }
    function setDraft(list) { const d = Object.assign({}, state.drafts); d[state.selectedQ] = list; set({ drafts: d }); }

    // ---------- Render helpers ----------
    const tabBtn = (label, on_, fn) => '<button class="tab' + (on_ ? ' on' : '') + '"' + (on_ ? ' aria-current="page"' : '') + ' ' + click(fn) + '>' + esc(label) + '</button>';
    const stat = (n, l, color, big, x) => '<div class="stat"' + (x ? ' data-x="' + x + '"' : '') + '><span class="n' + (big ? ' big' : '') + '"' + (color ? ' style="color:' + color + '"' : '') + '>' + esc(n) + '</span><span class="l">' + esc(l) + '</span></div>';
    const track = (w, color) => '<div class="track"><div style="width:' + Math.max(0, Math.min(100, w)) + '%;' + (color ? 'background:' + color : '') + '"></div></div>';
    // Shown instead of a bare "no rows" message when you're set up with your own
    // brand but haven't run the local step that fills this tab yet — points at
    // the exact command, which runs on your machine with your own key (if any),
    // never touching this app's server (there isn't one).
    function ownHint(cmd, note) {
      const l = L();
      return '<div class="card" style="gap:10px"><span class="s14" style="font-weight:500">' + esc(l.emptyHintTitle) + '</span>' +
        '<code class="mono s13" style="display:block;white-space:pre-wrap;background:var(--bg);border:1px solid var(--input);border-radius:6px;padding:10px 12px">' + esc(cmd) + '</code>' +
        '<span class="s13 muted">' + esc(note) + '</span></div>';
    }
    function dot(st) {
      const l = L();
      const p = st.p ? '#' + st.p : '';
      const m = {
        cited: [C.accent, C.accent, l.dot.cited, p], mentioned: ['var(--bg)', C.accent, l.dot.mentioned, p],
        absent: [C.warn, C.warn, l.dot.absent, ''], notrun: ['var(--bg)', C.graphic, l.dot.notrun, ''],
        inactive: ['var(--bg)', 'var(--line)', l.dot.inactive, '']
      }[st.k];
      return '<span class="cell"><span class="dot" title="' + esc(m[2]) + '" style="background:' + m[0] + ';border-color:' + m[1] + '"></span>' +
        '<span class="mono small muted">' + esc(m[3]) + '</span><span class="sr">' + esc(m[2]) + '</span></span>';
    }

    // ---------- Views ----------
    // Shown instead of viewOverview right after setup, while there's still
    // nothing real to show a dashboard of. A checklist, not a confusing
    // "0% everywhere" chart. Steps through to viewOverview once any real
    // data exists (so this never becomes a permanent extra screen to navigate).
    function viewGettingStarted() {
      const l = L();
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.gsTitle(BRAND.short)) + '</h1><p>' + esc(l.ui.setup.sub) + '</p></div></div>' +
        '<div class="panel">' + setupBody() + '</div></section>';
    }

    // Weekly visibility series shared by Overview and Impact. With real
    // weekly data (trend_ci from export_monitoring.py) each week is its
    // measured rate with a 95% range; the demo series instead ends on today's
    // key-question figure (TASKS.md D3).
    function trendData(ctx) {
      const l = L();
      let CI = Array.isArray(D.demo.trend_ci) && D.demo.trend_ci.length ? D.demo.trend_ci : null;
      // Weeks whose questions, assistants or models differ: say so, and by default compare only the overlap.
      const WC = D.demo.week_cells;
      let cmp = null;
      if (Array.isArray(WC) && WC.length > 1 && WC.length === (CI ? CI.length : (D.demo.trend || []).length)) {
        const opts = { questions: QUESTIONS, occasions: OCCASIONS };
        const last = CORE.latestChange(CORE.weekChanges(WC, opts));
        if (last) {
          const comp = CORE.comparableTrend(WC, opts, MONITOR.wilson);
          cmp = { last, week: Number(String(last.week || '').split('W').pop()) || last.index + 1, comp, applied: !!comp && !state.cmpAll };
          if (cmp.applied) CI = comp.series.map((w, i) => Object.assign({}, w, { week: w.week || 'W' + (i + 1) }));
        }
      }
      const values = CI ? CI.map(w => w.rate) : D.demo.trend.length ? D.demo.trend.slice(0, -1).concat([ctx.nowPct]) : [ctx.nowPct];
      // "2026-W52" reads "KW52" in German, "W52" in English.
      const labels = values.map((_, i) => CI ? l.ui.week(Number(String(CI[i].week).split('W').pop()) || i + 1) : l.ui.week(i + 1));
      const markers = {};
      // Own pages carry a date; place them in the week of their check history.
      const weekOf = p => p.week || (p.date && CI ? CI.findIndex(w => w.week === MONITOR.isoWeek(new Date(p.date + 'T12:00:00Z'))) + 1 : 0);
      (D.demo.pieces || []).forEach(p => { const w = weekOf(p); if (w >= 1 && w <= values.length) markers[w - 1] = p.mark; });
      const tips = values.map((v, i) => {
        const piece = (D.demo.pieces || []).find(p => weekOf(p) === i + 1);
        return l.ui.trendTip(labels[i], v, CI ? CI[i].lo : null, CI ? CI[i].hi : null) + (piece ? '\n' + piece.mark + ': ' + piece[state.lang] : '');
      });
      return { CI, values, labels, markers, tips, cmp };
    }
    // Next to a chart: weeks that are not comparable, and the switch between the overlap and everything.
    function cmpNote(T) {
      if (!T.cmp) return '';
      const c = L().ui.cmp, m = T.cmp;
      return '<div class="cmp-note" data-cmp="note" role="note"><span>' + esc(c.note(m.week, m.last)) + ' ' +
        esc(!m.comp ? c.none : m.applied ? c.only(m.comp.questions.length, m.comp.engines.length) : c.all) + '</span>' +
        (m.comp ? '<button class="link" data-cmp="switch" ' + click(() => set({ cmpAll: !state.cmpAll })) + '>' + esc(m.applied ? c.showAll : c.showOverlap) + '</button>' : '') + '</div>';
    }
    // Date of the newest stored answer, else the audit date.
    function dataDate() {
      let d = '';
      Object.keys(ANSWERS).forEach(k => (ANSWERS[k] || []).forEach(a => { if (a.date && a.date > d) d = a.date; }));
      return d || (D.demo.audit_meta && D.demo.audit_meta.date) || '';
    }
    // noise: the 95% ranges of the two weeks overlap, so the change may be chance.
    function deltaBadge(n, l, noise) {
      const cls = noise ? 'flat' : n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
      return '<span class="delta ' + cls + '" data-tt="' + esc(noise ? l.impNoise : l.ui.vsPrev) + '">' + (noise && n ? '≈ ' : n > 0 ? '↑ ' : n < 0 ? '↓ ' : '') + esc(l.ui.upPp(n)) + '</span>';
    }
    // Before and after one published page: only a change whose 95% ranges don't
    // overlap is shown as a change; anything else may still be chance.
    function effectClear(eff) {
      if (!eff || !eff.after.total || !eff.before.total) return false;
      const a = MONITOR.wilson(eff.before.named, eff.before.total), b = MONITOR.wilson(eff.after.named, eff.after.total);
      return !CORE.intervalsOverlap({ lo: a[0], hi: a[1] }, { lo: b[0], hi: b[1] });
    }
    const infoTip = text => '<button class="info" aria-label="' + esc(text) + '" data-tt="' + esc(text) + '">' + ic('info', 14) + '</button>';

    function viewOverview(ctx) {
      const l = L();
      const T = trendData(ctx);
      const vals = T.values;
      const delta = vals.length > 1 ? vals[vals.length - 1] - vals[vals.length - 2] : 0;
      const first = vals.length < 2; // one check so far: nothing to compare with yet
      const keyQs = QUESTIONS.filter(q => q.key && !q.about);
      // Without stored ranges (demo), estimate them from this week's number of answers.
      const nAns = keyQs.length * Math.max(1, ENGINES.length);
      const range = v => { const w = MONITOR.wilson(Math.round(v / 100 * nAns), nAns); return { lo: w[0] * 100, hi: w[1] * 100 }; };
      const noise = vals.length > 1 && (T.CI ? CORE.intervalsOverlap(T.CI[T.CI.length - 2], T.CI[T.CI.length - 1])
        : CORE.intervalsOverlap(range(vals[vals.length - 2]), range(vals[vals.length - 1])));
      const perEngine = ENGINES.map((e, i) => {
        const c = { cited: 0, mentioned: 0, absent: 0, other: 0 };
        keyQs.forEach(q => { const k = status(q, e.id).k; if (c[k] !== undefined) c[k]++; else c.other++; });
        return { e, i, c, ran: c.cited + c.mentioned + c.absent > 0, pct: pct(c.cited + c.mentioned, keyQs.length) };
      });
      const citedTotal = perEngine.reduce((a, x) => a + x.c.cited, 0);
      const citedPct = pct(citedTotal, keyQs.length * Math.max(1, perEngine.filter(x => x.ran).length));
      const best = perEngine.filter(x => x.ran && x.pct > 0).sort((a, b) => b.pct - a.pct)[0] || null;
      const date = dataDate();
      const vsPrev = first ? '<span class="muted">' + esc(l.ui.firstCheck) + '</span>' : deltaBadge(delta, l, noise) + ' <span class="muted">' + esc(l.ui.vsPrev) + '</span>';

      const banner = '<div class="banner"><span class="pulse" aria-hidden="true"></span>' +
        (date ? '<span class="item"><b style="font-weight:600;color:var(--fg)">' + esc(l.ui.lastData(date)) + '</b></span><span class="sep"></span>' : '') +
        '<span class="item">' + esc(l.ui.kpiVis) + ' ' + vsPrev + '</span><span class="sep"></span>' +
        '<span class="item">' + esc(l.ui.bannerGaps(ctx.gapQs.length)) + '</span>' +
        (ctx.fullGapCount ? '<span class="sep"></span><span class="item warn">' + esc(l.ui.bannerKeyFull(keyQs.filter(isFullGap).length)) + '</span>' : '') + '</div>';

      const tile = (label, tip, value, sub, side) => '<div class="kpi-tile" data-xt="' + esc(tip) + '"><div class="top"><span>' + esc(label) + ' ' + infoTip(tip) + '</span></div>' +
        '<div class="mid"><span class="n">' + value + '</span>' + (side || '') + '</div><span class="l">' + sub + '</span></div>';
      const kpis = '<div class="kpis">' +
        tile(l.ui.kpiVis, l.ui.kpiVisTip, ctx.nowPct + '<span style="font-size:18px;color:var(--muted)">%</span>', vsPrev, CH.sparkline(vals, { w: 104, h: 34 })) +
        tile(l.ui.kpiCited, l.ui.kpiCitedTip, citedPct + '<span style="font-size:18px;color:var(--muted)">%</span>', esc(l.ui.kpiCitedSub), '<div style="width:110px">' + CH.stackBar([{ value: citedTotal, color: 'var(--st-cited)', label: l.dot.cited }, { value: perEngine.reduce((a, x) => a + x.c.mentioned, 0), color: 'var(--st-mentioned)', label: l.dot.mentioned }, { value: perEngine.reduce((a, x) => a + x.c.absent, 0), color: 'var(--st-absent)', label: l.dot.absent }]) + '</div>') +
        tile(l.ui.kpiGaps, l.ui.kpiGapsTip, '<span class="warn">' + ctx.gapQs.length + '</span>', esc(l.fullGap(ctx.fullGapCount)),
          '<span class="small muted" style="white-space:nowrap">' + esc(l.ui.gapSplit(ctx.gapQs.filter(q => q.key).length, ctx.gapQs.filter(q => !q.key).length)) + '</span>') +
        (best ? tile(l.ui.kpiBest, l.ui.kpiVisTip, '<span style="display:inline-flex;align-items:center;gap:8px"><span class="swatch" style="width:12px;height:12px;border-radius:3px;background:var(--viz-' + (best.i + 1) + ')"></span>' + esc(best.e.name) + '</span>',
          esc(l.ui.kpiBestSub(best.e.name, best.pct)))
          : tile(l.ui.kpiBest, l.ui.kpiVisTip, '<span class="muted">–</span>', esc(l.ui.kpiBestNone))) +
        '</div>';

      const trend = '<div class="panel"><div class="panel-h"><div><h2 data-x="trend">' + esc(l.ui.trendTitle) + '</h2><span class="sub">' + esc(l.ui.trendSub) + '</span></div>' +
        '<button class="link" ' + click(() => set({ tab: 'impact' })) + '>' + esc(l.tabs.impact) + ic('arrow', 14) + '</button></div>' +
        '<div class="panel-b">' + cmpNote(T) + (first ? '<p class="trend-first"><span class="n">' + ctx.nowPct + '%</span><span class="muted">' + esc(l.ui.trendFirst) + '</span></p>' : CH.lineChart({ values: vals, labels: T.labels, ci: T.CI ? T.CI.map(c => ({ lo: c.lo, hi: c.hi })) : null, markers: T.markers, tips: T.tips, alt: T.CI ? l.impCiAlt(T.CI) : l.impAlt(vals[0], ctx.nowPct) }, { w: 660, h: 260 })) +
        (Object.keys(T.markers).length ? '<div class="legend" style="margin-top:6px"><span>' + esc(l.ui.trendMarkers) + '</span></div>' : '') + '</div></div>';

      const engines = '<div class="panel"><div class="panel-h"><div><h2 data-x="engines">' + esc(l.ui.enginesTitle) + '</h2><span class="sub">' + esc(l.ui.enginesSub) + '</span></div></div>' +
        '<div class="panel-b" style="display:flex;flex-direction:column;gap:18px"><div class="engines">' + perEngine.map(x =>
          '<div class="engine"' + (x.ran ? '' : ' style="opacity:.6"') + '>' + CH.ring(x.ran ? x.pct : null, { size: 76, stroke: 8, color: 'var(--viz-' + (x.i + 1) + ')', label: x.e.name + ' ' + (x.ran ? x.pct + '%' : l.ui.notChecked) }) +
          '<span class="name"><span class="swatch" style="background:var(--viz-' + (x.i + 1) + ')"></span>' + esc(x.e.name) + '</span>' + (x.ran ? '' : '<span class="small muted">' + esc(l.ui.notChecked) + '</span>') + '</div>').join('') + '</div>' +
        perEngine.map(x => '<div style="display:flex;flex-direction:column;gap:5px"><div class="small" style="display:flex;justify-content:space-between"><span style="color:var(--fg2);font-weight:500">' + esc(x.e.name) + '</span>' +
          '<span class="muted num">' + x.c.cited + ' · ' + x.c.mentioned + ' · ' + x.c.absent + '</span></div>' +
          CH.stackBar([{ value: x.c.cited, color: 'var(--st-cited)', label: l.dot.cited }, { value: x.c.mentioned, color: 'var(--st-mentioned)', label: l.dot.mentioned }, { value: x.c.absent, color: 'var(--st-absent)', label: l.dot.absent }, { value: x.c.other, color: 'var(--st-none)', label: l.dot.notrun }]) + '</div>').join('') +
        '<div class="legend">' + ['cited', 'mentioned', 'absent'].map(k => '<span><span class="swatch" style="background:var(--st-' + k + ')"></span>' + esc(l.dot[k]) + '</span>').join('') + '</div></div></div>';

      const heatRows = keyQs.map(q => '<button class="heat-q" data-tt="' + esc(qTip(q)) + '" ' + click(() => openQuestion(q.id)) + '>' + esc(qShown(q)) + '</button>' +
        ENGINES.map(e => { const st = status(q, e.id); return '<button class="heat-cell ' + st.k + '" aria-label="' + esc(e.name + ': ' + l.dot[st.k] + ' – ' + q.text) + '" data-tt="' + esc(l.ui.heatTip(q.text, e.name, l.dot[st.k] + (st.p ? ' · ' + l.ui.position + ' ' + st.p : ''))) + '" ' + click(() => openQuestion(q.id)) + '>' + (st.p ? st.p : st.k === 'absent' ? '–' : '') + '</button>'; }).join('')).join('');
      const heat = '<div class="panel"><div class="panel-h"><div><h2 data-x="heat">' + esc(l.ui.heatTitle) + '</h2><span class="sub">' + esc(l.ui.heatSub) + '</span></div>' +
        '<button class="link" ' + click(() => set({ tab: 'questions' })) + '>' + esc(l.tabs.questions) + ic('arrow', 14) + '</button></div>' +
        '<div class="panel-b"><div class="heat"><span class="heat-h">' + esc(l.ui.colQuestion) + '</span>' + ENGINES.map(e => '<span class="heat-h">' + esc(e.name) + '</span>').join('') + heatRows + '</div>' +
        '<div class="legend" style="margin-top:12px">' + ['cited', 'mentioned', 'absent'].map(k => '<span><span class="swatch" style="background:var(--st-' + k + ')"></span>' + esc(l.dot[k]) + '</span>').join('') + '<span>' + esc(l.legendNote) + '</span></div></div></div>';

      const allGaps = ctx.gapQs.slice().sort((a, b) => (b.key - a.key) || (absentCount(b) - absentCount(a)));
      const gaps = allGaps.slice(0, 3);
      const nba = '<div class="panel"><div class="panel-h"><div><h2 data-x="nba">' + esc(l.ui.nbaTitle) + '</h2><span class="sub">' + esc(l.ui.nbaSub) + '</span></div>' +
        (allGaps.length > gaps.length ? '<button class="link" ' + click(() => set({ tab: 'questions', onlyGaps: true })) + '>' + esc(l.ui.nbaAll(allGaps.length)) + ic('arrow', 14) + '</button>' : '') + '</div>' +
        '<div class="nba">' + (gaps.length ? gaps.map((q, n) => '<div class="nba-item"><span class="nba-n">' + (n + 1) + '</span>' +
          '<div class="t"><button class="link" style="color:var(--fg);text-align:left;min-height:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%" ' + click(() => openQuestion(q.id)) + '>' + esc(qShown(q)) + '</button>' +
          '<span class="small muted">' + esc((q.key ? l.keyQ + ' · ' : '') + catLabels(q.tags)) + '</span></div>' +
          '<span class="small warn" style="white-space:nowrap">' + esc(l.missingShort(absentCount(q), answeredCount(q))) + '</span>' +
          '<button class="btn sm outline" ' + click(() => openDraft(q.id)) + '>' + esc(l.close) + '</button></div>').join('')
          : '<div class="empty">' + ic('check', 22) + '<span>' + esc(l.ui.nbaEmpty) + '</span></div>') + '</div></div>';

      const topicRows = CATS.map(c => { const st = catStats(c.id); return { c, st, p: st.answers ? pct(st.hits, st.answers) : null }; })
        .sort((a, b) => (a.p === null) - (b.p === null) || a.p - b.p)
        .map(o => ({ label: catLabel(o.c.id), sub: o.st.gapQs.length ? l.ui.bannerGaps(o.st.gapQs.length) : '', value: o.p,
          color: o.p !== null && o.p < 34 ? 'var(--st-absent)' : 'var(--series)', tip: o.p === null ? '' : l.ui.topicTip(catLabel(o.c.id), o.st.hits, o.st.answers) }));
      const topics = '<div class="panel"><div class="panel-h"><div><h2 data-x="sov">' + esc(l.visByTopic) + '</h2><span class="sub">' + esc(l.ui.topicsSub) + '</span></div></div>' +
        '<div class="panel-b" style="padding-top:6px;padding-bottom:6px">' + CH.barList(topicRows) + '</div></div>';

      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.overview) + ' · ' + esc(BRAND.short) + '</h1><p>' + esc(l.ui.overviewSub) + '</p></div>' +
        '<div class="actions">' + (INS ? '<button class="btn plain" ' + click(() => set({ report: true })) + '>' + ic('download', 15) + esc(l.ui.report.open) + '</button>' : '') +
        '<button class="btn" ' + click(() => set({ tab: 'write' })) + '>' + ic('write', 15) + esc(l.ui.actWrite) + '</button></div></div>' +
        banner + nba + standsOut() + kpis + visitsOverview() +
        '<div class="grid g-main">' + trend + engines + '</div>' +
        '<details class="more"><summary><span><b>' + esc(l.ui.moreTitle) + '</b><span class="s13 muted">' + esc(l.ui.moreSub) + '</span></span>' + ic('down', 16) + '</summary>' +
        productTable() + insights() + topics + heat + '</details></section>';
    }

    // Every product side by side: visibility, open gaps, last check. Only with
    // all products showing and at least two of them; a click puts one in focus.
    function productTable() {
      if (FOCUS || CATS.length < 2) return '';
      const P = L().ui.products; const l = L();
      const lastOf = ids => RUN_ROWS.filter(r => ids.has(r.question_id)).reduce((m, r) => r.timestamp > m ? r.timestamp : m, '').slice(0, 10);
      const rows = CATS.map(c => {
        const st = catStats(c.id); const p = st.answers ? pct(st.hits, st.answers) : null;
        const last = lastOf(new Set(st.qs.map(q => q.id)));
        const name = catLabel(c.id);
        return '<tr data-prod="' + esc(c.id) + '"><th scope="row"><button class="link" data-tt="' + esc(P.open(name)) + '" ' + click(() => { saveFocus(c.id); boot({ tab: state.tab }); }) + '>' + esc(name) + '</button></th>' +
          '<td class="num">' + (p === null ? '<span class="muted">–</span>' : '<span' + (p < 34 ? ' class="warn"' : '') + '>' + p + '%</span>') + '</td>' +
          '<td class="num">' + (st.gapQs.length ? '<span class="warn">' + P.gapsN(st.gapQs.length) + '</span>' : '0') + '</td>' +
          '<td>' + (last ? esc(new Date(last).toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' })) : '<span class="muted">' + esc(P.noCheck) + '</span>') + '</td></tr>';
      }).join('');
      return '<div class="panel"><div class="panel-h"><div><h2 data-x="products">' + esc(P.tableTitle) + '</h2><span class="sub">' + esc(P.tableSub) + '</span></div></div>' +
        '<div class="panel-b" style="overflow-x:auto"><table class="prod-table"><thead><tr><th scope="col">' + esc(P.colProduct) + '</th><th scope="col">' + esc(P.colVis) + '</th><th scope="col">' + esc(P.colGaps) + '</th><th scope="col">' + esc(P.colLast) + '</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    }

    // ---------- What stands out (TASKS.md I4, I9, I10) ----------
    // ---------- Report to hand over (TASKS.md I7): print view, saved as PDF by the browser ----------
    // Every answer as one line, for the team's own sheet or dashboard (Excel, Google Sheets, Looker Studio).
    function saveCsv() {
      const name = 'geo-engine-' + (CORE.slugify(BRAND.short || BRAND.name) || 'results') + '-' + new Date().toISOString().slice(0, 10) + '.csv';
      downloadFile(name, MONITOR.resultsCsv(RUN_ROWS, allQ(), BRAND_NAMES, COMPETITORS, BRAND.domain), 'text/csv;charset=utf-8');
      toast(L().ui.report.csvDone);
    }
    function reportHtml() {
      const l = L(); const R = l.ui.report; const b = BRAND.short;
      const day = d => new Date(d).toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
      const last = INS.last;
      const ran = ENGINES.filter(e => INS.enginesRan.includes(e.id));
      const qs = QUESTIONS.filter(q => q.key && !q.about);
      // Same basis as the table below: every key question and assistant that answered.
      let named = 0, total = 0;
      qs.forEach(q => ran.forEach(e => { const k = status(q, e.id).k; if (k === 'cited' || k === 'mentioned') { named++; total++; } else if (k === 'absent') total++; }));
      const stat = (v, t) => '<div class="rp-stat"><b>' + esc(v) + '</b><span>' + esc(t) + '</span></div>';
      const P = INS.personas.filter(p => p.asked);
      const shown = INS.findings.filter(f => ['stale', 'missed', 'oneEngine'].indexOf(f.kind) === -1);
      const cell = (q, e) => { const k = status(q, e.id).k; return '<td class="rp-' + k + '">' + esc(l.dot[k] || '–') + '</td>'; };
      const by = reportBy(); const logo = reportLogo();
      const prepared = by.name ? R.prepared(by.name, by.contact || '') : '';
      return '<div class="rp"><div class="rp-bar no-print"><button class="btn plain" ' + click(() => set({ report: false })) + '>' + esc(R.close) + '</button>' +
        '<span class="s13 muted">' + esc(R.hint) + '</span><span class="rep-row"><button class="btn plain" aria-expanded="' + !!state.reportEdit + '" ' + click(() => set({ reportEdit: !state.reportEdit })) + '>' + esc(R.edit) + '</button>' +
        '<button class="btn plain" ' + click(() => set({ deck: true, deckAt: 0 })) + '>' + esc(l.ui.deck.open) + '</button>' +
        '<button class="btn plain" data-csv="results" title="' + esc(R.csvTip) + '" ' + click(saveCsv) + '>' + esc(R.csv) + '</button>' +
        '<button class="btn" ' + click(() => window.print()) + '>' + ic('download', 15) + esc(R.print) + '</button></span></div>' +
        (state.reportEdit ? reportEditor(R, by, logo) : '') +
        '<p class="s13 muted no-print rp-slides">' + esc(R.slides) + '</p>' +
        '<article class="rp-page"><header class="rp-head"><div><span class="rp-kicker">' + esc(R.kicker) + '</span><h1>' + esc(R.title(b)) + '</h1>' +
        '<p class="rp-meta">' + esc(R.meta(last ? day(last) : '–', ran.map(e => e.name).join(', '), qs.length)) + '</p>' +
        '<p class="rp-meta" id="rp-prepared">' + esc(prepared) + '</p></div>' +
        (logo ? '<img class="rp-logo" src="' + esc(logo) + '" alt="' + esc(R.logoAlt(b)) + '">' : '') + '</header>' +
        '<section><div class="rp-stats">' + stat(pct(named, total) + ' %', R.sVis(named, total)) + (INS.site.cited ? stat(String(INS.site.cited), R.sSite(BRAND.domain, INS.site.named)) : '') +
        (FULL_ANSWERS && INS.counts.competitors[0] && INS.counts.competitors[0].answers ? stat(INS.counts.competitors[0].name, R.sComp(INS.counts.competitors[0].answers)) : '') + '</div></section>' +
        reportProgress(R, b) + reportVisits() +
        (shown.length ? '<section><h2>' + esc(R.hFind) + '</h2><ol>' + shown.map(f => '<li>' + esc(findText(f)) + '</li>').join('') + '</ol></section>' : '') +
        reportNext(R, b) +
        (P.length ? '<section><h2>' + esc(R.hPersona) + '</h2><table><thead><tr><th>' + esc(R.colGroup) + '</th><th>' + esc(R.colNamed) + '</th></tr></thead><tbody>' +
          P.map(p => '<tr><td>' + esc(p.name || l.ui.insNoPersona) + '</td><td>' + esc(l.ui.insOf(p.named, p.asked)) + '</td></tr>').join('') + '</tbody></table></section>' : '') +
        '<section><h2>' + esc(R.hQuestions) + '</h2><table class="rp-q"><thead><tr><th>' + esc(R.colQuestion) + '</th>' + ran.map(e => '<th>' + esc(e.name) + '</th>').join('') + '<th>' + esc(R.colComp) + '</th></tr></thead><tbody>' +
          qs.map(q => '<tr><td>' + esc(qShown(q)) + qAsked(q) + (q.persona && personaName(q.persona) ? '<span class="rp-sub">' + esc(personaName(q.persona)) + '</span>' : '') + '</td>' + ran.map(e => cell(q, e)).join('') + '<td>' + esc(q.comp || '') + '</td></tr>').join('') + '</tbody></table></section>' +
        (INS.sources.length ? '<section><h2>' + esc(R.hSources) + '</h2><table><thead><tr><th>' + esc(R.colSource) + '</th><th>' + esc(R.colAnswers) + '</th></tr></thead><tbody>' +
          INS.sources.slice(0, 8).map(x => '<tr><td>' + esc(x.domain) + '</td><td>' + x.answers + '</td></tr>').join('') + '</tbody></table></section>' : '') +
        '<section><h2>' + esc(R.hMethod) + '</h2><p class="rp-small">' + esc(R.method) + '</p>' + methodTable(R, day) + '</section></article></div>';
    }
    // ---------- Presentation: the report as slides (arrow keys, F for full screen, print = one slide per page) ----------
    function deckFull() {
      const el = document.querySelector('.dk');
      if (!el) return;
      if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen();
    }
    // One answer to a key question that leaves the brand out and names others, as it reads.
    function deckQuote(qs) {
      const low = t => String(t || '').toLowerCase();
      let best = null;
      qs.forEach(q => (ANSWERS[q.id] || []).forEach(a => {
        if (a.named || !a.text) return;
        const names = COMPETITORS.filter(c => low(a.text).includes(low(c)));
        if (names.length && (!best || names.length > best.names.length)) best = { q, a, names };
      }));
      if (!best) return null;
      const lines = String(best.a.text).split('\n').map(x => x.replace(/[*`#>|]+/g, '').replace(/^\s*(?:[-•]|\d+\.)\s+/, '• ').replace(/\s+/g, ' ').trim()).filter(x => x && !/^[-: ]+$/.test(x));
      const first = Math.max(0, lines.findIndex(x => best.names.some(n => low(x).includes(low(n)))));
      const out = []; let size = 0;
      for (const ln of lines.slice(first)) {
        if (out.length && size + ln.length > 340) break;
        out.push(ln.length > 340 ? ln.slice(0, 330).replace(/\s+\S*$/, '') + ' …' : ln); size += ln.length;
      }
      return { q: best.q, engine: (ENGINES.find(e => e.id === best.a.engine) || { name: best.a.engine }).name, text: (first && !out[0].startsWith('•') ? '… ' : '') + out.join('\n'), names: best.names };
    }
    function deckSlides() {
      const l = L(); const K = l.ui.deck; const R = l.ui.report; const b = BRAND.short;
      const ran = ENGINES.filter(e => INS.enginesRan.includes(e.id));
      const qs = QUESTIONS.filter(q => q.key && !q.about);
      const kOf = (q, e) => { const k = status(q, e.id).k; return k === 'cited' || k === 'mentioned' || k === 'absent' ? k : 'none'; };
      const share = es => { let n = 0, t = 0; qs.forEach(q => es.forEach(e => { const k = kOf(q, e); if (k !== 'none') { t++; if (k !== 'absent') n++; } })); return { n, t }; };
      const all = share(ran);
      const logo = reportLogo(); const by = reportBy();
      const date = INS.last ? new Date(INS.last).toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
      const bars = rows => '<div class="dk-bars">' + rows.map(r => '<div class="dk-bar"><span>' + esc(r.label) + '</span><i><b class="' + (r.own ? 'own' : '') + '" style="width:' + Math.round(r.share * 100) + '%"></b></i><em>' + esc(r.value) + '</em></div>').join('') + '</div>';
      const S = [];
      const mos = qs.slice(0, 6).map(q => '<div>' + ran.map(e => '<i class="dk-' + kOf(q, e) + '"></i>').join('') + '</div>').join('');
      S.push({ dark: true, html: '<div class="dk-title">' + (logo ? '<img src="' + esc(logo) + '" alt="">' : '') + '<p class="dk-kick"><i></i>' + esc(R.kicker) + '</p><h1>' + esc(b) + '</h1><p>' + esc(K.sub(date)) + '</p></div>' + (mos ? '<div class="dk-mosaic">' + mos + '</div>' : '') });
      if (all.t) {
        const eng = ran.map(e => { const x = share([e]); return { label: e.name, share: x.t ? x.n / x.t : 0, value: x.t ? pct(x.n, x.t) + ' %' : '–' }; });
        S.push({ title: K.result(b), html: '<div class="dk-row"><div><div class="dk-big">' + pct(all.n, all.t) + '<small>%</small></div><p class="dk-lead">' + esc(R.sVis(all.n, all.t)) + '</p></div>' + bars(eng) + '</div>' });
        S.push({ title: K.keys, sub: K.keysSub, html: '<table class="dk-grid"><tr><th></th>' + ran.map(e => '<th>' + esc(e.name) + '</th>').join('') + '</tr>' +
          qs.slice(0, 8).map(q => '<tr><td>' + esc(qShown(q)) + '</td>' + ran.map(e => '<td class="dk-' + kOf(q, e) + '" title="' + esc(l.dot[kOf(q, e)] || '–') + '"></td>').join('') + '</tr>').join('') + '</table>' +
          '<p class="dk-legend">' + ['cited', 'mentioned', 'absent'].map(k => '<span><i class="dk-' + k + '"></i>' + esc(K.st[k]) + '</span>').join('') + '</p>' });
      }
      const qt = deckQuote(qs);
      if (qt) S.push({ title: K.quote, sub: K.quoteSub(qt.engine, qShown(qt.q)), html: '<div class="dk-row"><blockquote>' + esc(qt.text) + '</blockquote><div class="dk-side"><p class="dk-kick">' + esc(K.instead) + '</p><div class="dk-chips">' + qt.names.map(n => '<span>' + esc(n) + '</span>').join('') + '</div><p class="dk-miss"><i></i>' + esc(K.missing(b)) + '</p></div></div>' });
      const comp = (INS.counts.competitors || []).filter(c => c.answers > 0).slice(0, 5);
      if (FULL_ANSWERS && comp.length) {
        const rows = comp.map(c => ({ label: c.name, n: c.answers })).concat([{ label: b, n: all.n, own: true }]).sort((x, y) => y.n - x.n);
        const top = Math.max(1, ...rows.map(r => r.n));
        S.push({ title: K.comp, sub: K.compSub, html: bars(rows.map(r => ({ label: r.label, share: r.n / top, value: String(r.n), own: r.own }))) });
      }
      if (INS.sources.length) {
        const src = INS.sources.slice(0, 6); const top = Math.max(1, ...src.map(x => x.answers));
        S.push({ title: K.src, sub: K.srcSub, html: bars(src.map(x => ({ label: x.domain, share: x.answers / top, value: String(x.answers), own: !!BRAND.domain && x.domain.endsWith(BRAND.domain) }))) });
      }
      const todo = INS.findings.filter(f => ['stale', 'missed', 'oneEngine'].indexOf(f.kind) === -1).slice(0, 3);
      if (todo.length) S.push({ title: K.next, html: '<ol class="dk-steps">' + todo.map(f => '<li>' + esc(findText(f)) + '</li>').join('') + '</ol>' });
      S.push({ dark: true, html: '<div class="dk-title"><p class="dk-kick"><i></i>' + esc(R.kicker) + '</p><h2>' + esc(K.end) + '</h2><p>' + esc(by.name ? R.prepared(by.name, by.contact || '') : K.endSub) + '</p></div>' });
      return S;
    }
    function deckHtml() {
      const K = L().ui.deck; const S = deckSlides(); const at = Math.min(state.deckAt, S.length - 1);
      const foot = esc(BRAND.short);
      return '<div class="dk" tabindex="-1"><div class="dk-top no-print"><button class="btn plain" ' + click(() => set({ deck: false })) + '>' + esc(K.back) + '</button>' +
        '<span class="s13 muted">' + esc(K.keysHint) + '</span><span class="rep-row"><button class="btn plain" ' + click(deckFull) + '>' + esc(K.full) + '</button>' +
        '<button class="btn" ' + click(() => window.print()) + '>' + ic('download', 15) + esc(K.pdf) + '</button></span></div>' +
        '<div class="dk-stage">' + S.map((x, i) => '<section class="dk-slide' + (x.dark ? ' dark' : '') + (i === at ? ' on' : '') + '">' +
          (x.title ? '<h2 class="dk-h">' + esc(x.title) + '</h2>' + (x.sub ? '<p class="dk-sub">' + esc(x.sub) + '</p>' : '') : '') +
          '<div class="dk-body">' + x.html + '</div><footer><span>' + foot + '</span><span>' + (i + 1) + ' / ' + S.length + '</span></footer></section>').join('') + '</div>' +
        '<div class="dk-nav no-print"><button class="btn plain" ' + (at === 0 ? 'disabled ' : '') + click(() => set({ deckAt: at - 1 })) + ' aria-label="' + esc(K.prev) + '">←</button><span class="s13 muted">' + (at + 1) + ' / ' + S.length + '</span>' +
        '<button class="btn plain" ' + (at === S.length - 1 ? 'disabled ' : '') + click(() => set({ deckAt: at + 1 })) + ' aria-label="' + esc(K.nextSlide) + '">→</button></div></div>';
    }
    // Real details of this check, computed from the loaded answers; nothing when they carry no model.
    function methodTable(R, day) {
      const rows = CORE.methodFacts(ALL_ANSWERS, ENGINES.map(e => e.id));
      if (!rows.length) return '';
      const name = id => (ENGINES.find(e => e.id === id) || { name: id }).name;
      const span = e => !e.first ? '–' : e.first === e.last ? day(e.first) : day(e.first) + ' – ' + day(e.last);
      return '<table class="rp-method"><thead><tr><th>' + esc(R.colAssistant) + '</th><th>' + esc(R.colModel) + '</th><th>' + esc(R.colPeriod) + '</th><th>' + esc(R.colAnswerCount) + '</th><th>' + esc(R.colWithSources) + '</th></tr></thead><tbody>' +
        rows.map(e => '<tr><td>' + esc(name(e.engine)) + '</td><td>' + esc(e.models.join(', ')) + '</td><td>' + esc(span(e)) + '</td><td>' + e.answers + '</td><td>' + e.withSources +
          (e.noSources ? '<span class="rp-sub">' + esc(R.noSourcesNote(e.answers - e.withSources)) + '</span>' : '') + '</td></tr>').join('') + '</tbody></table>';
    }
    // Who prepared the report (the consultant, the same for every brand) and the
    // client's logo (per brand). Both stay in this browser only.
    const REPORT_BY_KEY = 'geo-engine:report-by';
    const logoKey = () => 'geo-engine:logo:' + (BRAND.domain || BRAND.short || 'brand');
    function reportBy() { try { return JSON.parse(window.localStorage.getItem(REPORT_BY_KEY)) || {}; } catch (e) { return {}; } }
    // A logo set in this browser wins; otherwise the one stored with the brand
    // (scripts/fetch_logo.py fetches it from the website).
    const brandLogo = () => (typeof BRAND.logo === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(BRAND.logo)) ? BRAND.logo : '';
    function reportLogo() { let v = ''; try { v = window.localStorage.getItem(logoKey()) || ''; } catch (e) { v = ''; } return v || brandLogo(); }
    // Saved on change and shown in place, without redrawing the page, so the
    // next field keeps the focus the user just gave it.
    function saveReportBy(patch) {
      const by = Object.assign(reportBy(), patch);
      lsSet(REPORT_BY_KEY, JSON.stringify(by));
      const line = document.getElementById('rp-prepared');
      if (line) line.textContent = by.name ? L().ui.report.prepared(by.name, by.contact || '') : '';
    }
    // Sidebar brand: in a company's own data its logo (the one the report uses)
    // replaces the GEO Engine mark; a click on the mark picks or changes it.
    function sideBrand(l) {
      const name = '<div><b>' + esc(BRAND.short) + '</b><span>GEO Engine</span></div>';
      if (mode !== 'own') return '<div class="side-brand"><span class="logo" aria-hidden="true">' + LOGO + '</span>' + name + '</div>';
      const logo = reportLogo();
      const mark = logo ? '<img src="' + esc(logo) + '" alt="">' : LOGO;
      return '<div class="side-brand"><label for="side-logo" class="logo' + (logo ? ' logo-img' : '') + '" style="cursor:pointer" data-tt="' + esc(l.ui.report.logoSide) + '" aria-label="' + esc(l.ui.report.logoSide) + '">' + mark + '</label>' +
        '<input id="side-logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" class="sr" ' + attr('change', loadLogo) + '>' + name + '</div>' +
        (state.logoMsg === 'bad' ? '<span class="s13 warn" style="padding:0 8px">' + esc(l.ui.report.logoBad) + '</span>' : '');
    }
    const LOGO_MAX = 300 * 1024;
    function loadLogo(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type) || file.size > LOGO_MAX) { set({ logoMsg: 'bad' }); return; }
      const reader = new FileReader();
      reader.onload = () => { set({ logoMsg: lsSet(logoKey(), String(reader.result)) ? '' : 'bad' }); };
      reader.readAsDataURL(file);
    }
    function reportEditor(R, by, logo) {
      const field = (id, label, value, key, type) => '<label class="rp-field" for="' + id + '"><span>' + esc(label) + '</span>' +
        '<input id="' + id + '" type="' + type + '" maxlength="120" value="' + esc(value || '') + '" ' + attr('change', e => saveReportBy({ [key]: e.target.value.trim() })) + '></label>';
      return '<div class="rp-edit no-print">' + field('rp-by-name', R.byName, by.name, 'name', 'text') + field('rp-by-contact', R.byContact, by.contact, 'contact', 'text') +
        '<div class="rp-field"><span>' + esc(R.logo) + '</span><span class="rep-row"><label for="rp-logo" class="btn sm plain" style="cursor:pointer">' + esc(R.logoPick) + '</label>' +
        '<input id="rp-logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" class="sr" ' + attr('change', loadLogo) + '>' +
        (logo ? '<button class="btn sm plain" ' + click(() => { try { window.localStorage.removeItem(logoKey()); } catch (e) { /* storage unavailable */ } render(); }) + '>' + esc(R.logoRemove) + '</button>' : '') +
        (state.logoMsg === 'bad' ? '<span class="s13 warn">' + esc(R.logoBad) + '</span>' : '') + '</span></div>' +
        '<p class="s13 muted">' + esc(R.editNote) + '</p></div>';
    }
    // Monthly report for a client (TASKS.md): change since the previous check,
    // pages published with their before / after, and the next three steps.
    function reportProgress(R, b) {
      const l = L();
      const T = trendData({ nowPct: 0 });
      let since = '';
      if (T.CI && T.CI.length > 1) {
        const p = T.CI[T.CI.length - 2], n = T.CI[T.CI.length - 1];
        since = R.since(p.week.slice(-2).replace(/^0/, ''), p.rate, n.rate, !CORE.intervalsOverlap(p, n));
      } else if (mode === 'own') since = R.sinceFirst;
      if (T.cmp) since += (since ? ' ' : '') + l.ui.cmp.report(T.cmp.week);
      const chg = CORE.engineChanges(D.demo.trend_engines, ENGINES.map(e => e.id));
      const wk = x => x.week.slice(-2).replace(/^0/, '');
      const engTable = chg.length ? '<section><h2>' + esc(R.hEngines) + '</h2><table><thead><tr><th>' + esc(R.colAssistant) + '</th><th>' + esc(R.colPrev(wk(chg[0].prev))) +
        '</th><th>' + esc(R.colNow) + '</th><th>' + esc(R.colChange) + '</th></tr></thead><tbody>' + chg.map(c => {
          const name = (ENGINES.find(e => e.id === c.engine) || { name: c.engine }).name;
          const word = !c.clear ? (c.prev.rate === c.now.rate ? R.chSame : R.chNoise) : c.now.rate >= c.prev.rate ? R.chUp : R.chDown;
          return '<tr><td>' + esc(name) + '</td><td>' + c.prev.rate + ' %</td><td>' + c.now.rate + ' %</td><td>' + esc(word) + '</td></tr>';
        }).join('') + '</tbody></table></section>' : '';
      const own = (D.demo.pieces || []).filter(p => p.date);
      const done = own.map(p => {
        const eff = MONITOR.pieceEffect(RUN_ROWS, p.qs, p.date);
        return '<li>' + esc(R.done(p[state.lang] || p.en || p.de || '', p.date, l.ui.pub.ba(eff.before.named, eff.before.total, eff.after.named, eff.after.total))) + '</li>';
      });
      return (since ? '<section><h2>' + esc(R.hSince) + '</h2><p>' + esc(since) + '</p></section>' : '') + engTable +
        (mode === 'own' ? '<section><h2>' + esc(R.hDone) + '</h2>' + (done.length ? '<ul>' + done.join('') + '</ul>' : '<p>' + esc(R.doneNone) + '</p>') + '</section>' : '');
    }
    function reportNext(R, b) {
      const qText = id => { const q = QUESTIONS.find(x => x.id === id); return q ? qShown(q) : ''; };
      const todo = INS.findings.filter(f => R.todo[f.kind]).slice(0, 3).map(f => {
        const t = f.kind === 'personaZero' ? R.todo.personaZero(f.name, f.question ? qText(f.question) : '')
          : f.kind === 'siteUnnamed' ? R.todo.siteUnnamed(BRAND.domain, b)
          : f.kind === 'competitorAhead' ? R.todo.competitorAhead(f.name) : R.todo[f.kind](f.domain, b);
        return '<li>' + esc(t) + '</li>';
      });
      return todo.length ? '<section><h2>' + esc(R.hNext) + '</h2><ol>' + todo.join('') + '</ol></section>' : '';
    }
    function findText(f) {
      const F = L().ui.find; const b = BRAND.short;
      const engName = id => (ENGINES.find(e => e.id === id) || { name: id }).name;
      return f.kind === 'stale' ? F.stale(f.days) : f.kind === 'personaZero' ? F.personaZero(f.name, f.asked, b) : f.kind === 'siteUnnamed' ? F.siteUnnamed(f.cited, f.named, BRAND.domain, b)
        : f.kind === 'competitorAhead' ? F.competitorAhead(f.name, f.answers, f.brand, b) : f.kind === 'topSource' ? F.topSource(f.domain, f.answers, f.of)
          : f.kind === 'sourceGap' ? F.sourceGap(f.domain, f.answers, f.named, f.rival, f.rivalAnswers, b)
          : f.kind === 'missed' ? F.missed(f.name, f.answers) : f.kind === 'oneEngine' ? F.oneEngine(engName(f.engine)) : '';
    }
    function standsOut() {
      if (!INS || !INS.findings.length) return '';
      const l = L(); const F = l.ui.find;
      const act = (label, fn, primary) => '<button class="btn sm' + (primary ? '' : ' plain') + '" ' + click(fn) + '>' + esc(label) + '</button>';
      const item = f => {
        let text = '', acts = '';
        if (f.kind === 'stale') { text = findText(f); acts = act(F.recheck, () => { if (connected().length) startCheck(); else set({ tab: 'runs' }); }, true); }
        if (f.kind === 'personaZero') { text = findText(f); acts = (f.question ? act(F.write, () => openDraft(f.question), true) : '') + act(F.seeQuestions, () => set({ tab: 'questions', qPersona: f.persona, scope: 'all', qSel: -1 })); }
        if (f.kind === 'siteUnnamed') { text = findText(f); acts = f.question ? act(F.seeAnswer, () => openQuestion(f.question)) : ''; }
        if (f.kind === 'competitorAhead') { text = findText(f); acts = act(F.seeQuestions, () => set({ tab: 'questions', scope: 'all', qSel: -1 })); }
        if (f.kind === 'topSource' || f.kind === 'sourceGap') { text = findText(f); acts = act(F.seeSources, () => set({ tab: 'sources' })); }
        if (f.kind === 'missed') { text = findText(f); acts = act(F.add, () => addCompetitor(f.name)); }
        if (f.kind === 'oneEngine') { text = findText(f); acts = act(F.connect, () => set({ tab: 'runs' })); }
        return '<li class="find"><span class="find-dot find-' + f.kind + '" aria-hidden="true"></span><span class="find-t">' + esc(text) + '</span><span class="find-a">' + acts + '</span></li>';
      };
      return '<div class="panel find-panel"><div class="panel-h"><div><h2 data-x="findings">' + esc(F.title) + '</h2><span class="sub">' + esc(F.sub) + '</span></div></div>' +
        '<ul class="find-list">' + INS.findings.slice(0, 5).map(item).join('') + '</ul></div>';
    }

    // ---------- Findings on the Overview (TASKS.md I1-I3) ----------
    function insights() {
      if (!INS) return '';
      const l = L(); const U = l.ui;
      const P = INS.personas.filter(p => p.asked);
      const persona = P.length ? '<div class="panel"><div class="panel-h"><div><h2 data-x="persona">' + esc(U.insPersonaTitle) + '</h2><span class="sub">' + esc(U.insPersonaSub) + '</span></div></div><div>' +
        P.map(p => {
          const pc = Math.round(100 * p.named / p.asked);
          const langName = (l.ui.ob.langs || {})[p.lang] || p.lang;
          return '<button class="row ins-row" ' + click(() => set({ tab: 'questions', qPersona: p.id === null ? 'all' : p.id, scope: 'all', qSel: -1 })) + '>' +
            '<span class="ins-name"><b>' + esc(p.name || U.insNoPersona) + '</b>' + (langName ? '<span class="small muted">' + esc(langName) + '</span>' : '') + '</span>' +
            '<span class="bar-t ins-bar"><span style="width:' + Math.max(pc, p.named ? 4 : 0) + '%;background:var(--series)"></span></span>' +
            '<span class="num s13' + (p.named ? '' : ' warn') + '" style="white-space:nowrap">' + esc(U.insOf(p.named, p.asked)) + '</span></button>';
        }).join('') + '</div></div>' : '';
      const S = INS.site;
      const site = S.cited && S.questions.length ? '<div class="panel"><div class="panel-h"><div><h2 data-x="site">' + esc(U.insSiteTitle) + '</h2><span class="sub">' + esc(U.insSiteSub) + '</span></div></div>' +
        '<div class="panel-b" style="display:flex;flex-direction:column;gap:10px"><p class="s14" style="margin:0">' + esc(U.insSiteText(BRAND.domain, S.cited, S.named, BRAND.short)) + '</p>' +
        '<div style="display:flex;flex-direction:column;gap:2px">' + S.questions.slice(0, 4).map(id => { const q = allQ().find(x => x.id === id); return q ? '<button class="link s13" style="text-align:left" ' + click(() => openQuestion(id)) + '>' + esc(qShown(q)) + '</button>' : ''; }).join('') + '</div></div></div>' : '';
      const missed = mode === 'own' && INS.missed.length ? '<div class="panel"><div class="panel-h"><div><h2 data-x="missed">' + esc(U.insMissedTitle) + '</h2><span class="sub">' + esc(U.insMissedSub) + '</span></div></div><div>' +
        INS.missed.slice(0, 5).map(c => '<div class="row ins-row" style="cursor:default"><span class="ins-name"><b>' + esc(c.name) + '</b><span class="small muted">' + esc(U.insMissedIn(c.answers)) + '</span></span><span></span>' +
          '<button class="btn sm plain" ' + click(() => addCompetitor(c.name)) + '>+ ' + esc(U.insAdd) + '</button></div>').join('') + '</div></div>' : '';
      if (!persona && !site && !missed) return '';
      const side = site + missed;
      return persona && side ? '<div class="grid g-main" style="align-items:start">' + persona + '<div style="display:flex;flex-direction:column;gap:16px">' + side + '</div></div>'
        : '<div class="grid g-main" style="align-items:start">' + (persona || site) + (persona ? '' : missed) + '</div>';
    }

    // Sort weight for one engine's status: cited > mentioned > absent > none.
    const ST_RANK = { cited: 3, mentioned: 2, absent: 1, notrun: 0, inactive: -1 };
    const coverage = q => ENGINES.reduce((n, e) => n + (isHit(status(q, e.id).k) ? 1 : 0), 0);

    function viewQuestions() {
      const l = L();
      const inScope = q => state.scope === 'all' || (state.scope === 'key' && q.key) || (state.scope === 'more' && !q.key && !q.custom) || (state.scope === 'custom' && q.custom);
      const words = state.qSearch.toLowerCase().split(/\s+/).filter(Boolean);
      const scoped = allQ().filter(inScope);
      let rows = scoped.filter(q => (!state.onlyGaps || isGap(q)) && (state.qTopic === 'all' || q.tags.indexOf(state.qTopic) !== -1) && (state.qPersona === 'all' || (q.persona || '') === state.qPersona) &&
        words.every(w => (q.text + ' ' + (q.tr || '') + ' ' + catLabels(q.tags)).toLowerCase().indexOf(w) !== -1));
      const dir = state.qDir;
      const sorters = {
        text: (a, b) => a.text.localeCompare(b.text) * dir,
        cov: (a, b) => (coverage(a) - coverage(b)) * dir || (b.key - a.key),
      };
      ENGINES.forEach(e => { sorters[e.id] = (a, b) => (ST_RANK[status(a, e.id).k] - ST_RANK[status(b, e.id).k]) * dir || (b.key - a.key); });
      if (sorters[state.qSort]) rows = rows.slice().sort(sorters[state.qSort]);
      visibleQs = rows;
      const sortBtn = (id, label) => {
        const on = state.qSort === id;
        return '<button class="th' + (on ? ' on' : '') + '" aria-sort="' + (on ? (dir > 0 ? 'ascending' : 'descending') : 'none') + '" ' +
          click(() => set(on ? (dir > 0 ? { qDir: -1 } : { qSort: 'default', qDir: 1 }) : { qSort: id, qDir: id === 'text' ? 1 : -1 })) + '>' + esc(label) +
          (on ? ic(dir > 0 ? 'up' : 'down', 12) : '') + '</button>';
      };
      const count = f => allQ().filter(f).length;
      const scopes = [['key', l.ui.scopeKey, q => q.key], ['more', l.ui.scopeMore, q => !q.key && !q.custom], ['custom', l.ui.scopeCustom, q => q.custom], ['all', l.all, () => true]]
        .map(f => '<button class="' + (state.scope === f[0] ? 'on' : '') + '" aria-pressed="' + (state.scope === f[0]) + '" ' + click(() => set({ scope: f[0], qSel: -1 })) + '>' + esc(f[1]) + '<span class="c">' + count(f[2]) + '</span></button>').join('');
      const topicOpts = '<option value="all">' + esc(l.ui.allTopics) + '</option>' + CATS.map(c => '<option value="' + c.id + '"' + (state.qTopic === c.id ? ' selected' : '') + '>' + esc(catLabel(c.id)) + '</option>').join('');
      const opts = CATS.map(c => '<option value="' + c.id + '"' + (state.newCat === c.id ? ' selected' : '') + '>' + esc(catLabel(c.id)) + '</option>').join('');
      const body = rows.map((q, n) => {
        const act = isActive(q); const gap = isGap(q); const hasData = !!q.r;
        let label, fn, cls;
        if (!act) { label = l.actActivate; fn = () => toggleActive(q); cls = 'ghost'; }
        else if (gap) { label = l.actClose; fn = () => openDraft(q.id); cls = 'outline'; }
        else if (!hasData) { label = l.actWait; fn = null; cls = 'ghost'; }
        else { label = l.actExpand; fn = () => openDraft(q.id); cls = 'plain'; }
        const meta = (q.key ? l.metaKey : q.custom ? l.metaCustom : l.metaManual) + (q.persona && personaName(q.persona) ? ' · ' + personaName(q.persona) : '') + ' · ' + catLabels(q.tags) + (q.r && q.comp ? ' · ' + (absentCount(q) < answeredCount(q) ? l.compAlso : l.comp) + q.comp : '');
        const sel = n === state.qSel || q.id === state.drawerQ;
        return '<div class="row qgrid qrow' + (sel ? ' sel' : '') + '" ' + click(e => { if (!e.target.closest('input, button')) { state.qSel = n; openQuestion(q.id); } }) + '>' +
          '<input type="checkbox"' + (act ? ' checked' : '') + ' aria-label="' + esc((act ? l.ariaOff : l.ariaOn) + q.text) + '" ' + attr('change', () => toggleActive(q)) + '>' +
          '<div style="display:flex;flex-direction:column;gap:2px;min-width:0"><button class="link qt" style="color:' + (act ? 'var(--fg)' : 'var(--muted)') + ';font-weight:500;text-align:left;min-height:0;display:block" ' + click(() => { state.qSel = n; openQuestion(q.id); }) + '>' + esc(qShown(q)) + '</button>' + qAsked(q) +
          '<span class="small muted">' + esc(meta) + (groupOf(q) ? ' ' : '') + '</span>' + (q.season ? '<span class="small season-line" data-x="season" style="color:' + (inSeasonNow(q) ? 'var(--fg2)' : 'var(--muted)') + '">' + esc(seasonLine(q)) + '</span>' : '') + (groupOf(q) ? '<span style="align-self:flex-start">' + proofGroupBadge(q) + '</span>' : '') + '</div>' +
          ENGINES.map(e => '<div>' + chip(status(q, e.id), true) + '</div>').join('') +
          '<div style="display:flex;justify-content:flex-end"><button class="btn sm ' + cls + '"' + (fn ? ' ' + click(fn) : ' disabled') + '>' + esc(label) + '</button></div></div>';
      }).join('');
      const empty = '<div class="empty">' + ic('search', 22) + '<b>' + esc(l.ui.noMatch) + '</b><span class="s13">' + esc(l.ui.noMatchSub) + '</span>' +
        '<button class="btn sm plain" ' + click(() => set({ qSearch: '', qTopic: 'all', qPersona: 'all', onlyGaps: false, scope: 'all' })) + '>' + esc(l.ui.clear) + '</button></div>';
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.questions) + '</h1><p>' + esc(l.questionsSub(QUESTIONS.filter(q => q.key).length)) + '</p></div></div>' +
        '<div class="toolbar">' +
        '<div class="search">' + ic('search', 15) + '<label for="q-filter" class="sr">' + esc(l.ui.filterQ) + '</label><input id="q-filter" data-filter type="search" placeholder="' + esc(l.ui.filterQ) + '" value="' + esc(state.qSearch) + '" ' + attr('input', e => set({ qSearch: e.target.value, qSel: -1 })) + '></div>' +
        '<div class="seg" role="group" aria-label="Scope" data-x="scope">' + scopes + '</div>' +
        '<label for="q-topic" class="sr">' + esc(l.topicLabel) + '</label><select id="q-topic" ' + attr('change', e => set({ qTopic: e.target.value, qSel: -1 })) + '>' + topicOpts + '</select>' +
        (PERSONAS.length ? '<label for="q-persona" class="sr">' + esc(l.ui.personaLabel) + '</label><select id="q-persona" ' + attr('change', e => set({ qPersona: e.target.value, qSel: -1 })) + '>' +
          '<option value="all">' + esc(l.ui.allPersonas) + '</option>' + PERSONAS.map(p => '<option value="' + esc(p.id) + '"' + (state.qPersona === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>').join('') + '</select>' : '') +
        '<button class="toggle' + (state.onlyGaps ? ' on' : '') + '" data-x="onlyGaps" aria-pressed="' + state.onlyGaps + '" ' + click(() => set({ onlyGaps: !state.onlyGaps, qSel: -1 })) + '>' + esc(l.onlyGaps) + '</button>' +
        '<span class="count-note">' + esc(l.ui.shown(rows.length, scoped.length)) + '</span></div>' +
        '<div class="table-wrap"><div class="scroll"><div style="min-width:820px">' +
        '<div class="qgrid h thead"><span></span>' + sortBtn('text', l.ui.colQuestion) + ENGINES.map(e => sortBtn(e.id, e.name)).join('') + '<span style="text-align:right" data-x="coverage">' + sortBtn('cov', l.ui.colCoverage) + '</span></div>' +
        (rows.length ? body : empty) + '</div></div></div>' +
        '<div class="legend">' +
        ['cited', 'mentioned', 'absent'].map(k => '<span>' + chip({ k }, true) + esc(l.dot[k]) + '</span>').join('') +
        '<span>' + esc(l.legendNote) + '</span><span style="margin-left:auto">' + '<kbd>J</kbd><kbd>K</kbd> · <kbd>↵</kbd> · <kbd>/</kbd></span></div>' +
        silentHint() + (proofKeyQs().length ? proofSplitCard() : '') +
        '<div class="card" style="gap:10px"><h2>' + esc(l.newQLabel) + '</h2><div class="form">' +
        '<label for="newq" class="sr">' + esc(l.newQLabel) + '</label><input id="newq" type="text" maxlength="300" value="' + esc(state.newQ) + '" placeholder="' + esc(l.newQPh) + '" ' + attr('input', e => { state.newQ = e.target.value; }) + ' ' + attr('keydown', e => { if (e.key === 'Enter') addQuestion(); }) + '>' +
        '<label for="newcat" class="sr">' + esc(l.topicLabel) + '</label><select id="newcat" ' + attr('change', e => { state.newCat = e.target.value; }) + '>' + opts + '</select>' + seasonPicker() +
        '<button class="btn" ' + click(() => addQuestion()) + '>' + esc(l.save) + '</button></div>' +
        '<span class="small" style="color:' + (state.formMsg === 'short' ? 'var(--warn)' : C.muted) + '">' + esc(state.formMsg === 'short' ? l.msg.short : l.formHint) + '</span></div></section>';
    }

    // ---------- Answer viewer (TASKS.md D1) ----------
    // Shown in the question drawer: each stored answer with brand and
    // competitor names highlighted.
    // The assistant's own web searches before it answered: what a page has to be written for.
    function searchList(list) {
      if (!Array.isArray(list) || !list.length) return '';
      const l = L();
      return '<div class="searches"><span class="small muted">' + esc(l.ui.searchesTitle) + '</span><ul>' +
        list.map(x => '<li>' + esc(x.q) + (x.n > 1 ? ' <span class="muted">×' + x.n + '</span>' : '') + '</li>').join('') + '</ul></div>';
    }
    function answerItems(ans) {
      const l = L();
      const engineIdx = id => ENGINES.findIndex(e => e.id === id);
      return '<div class="answers">' + ans.map(a => {
        const i = engineIdx(a.engine);
        const row = a.qid ? LATEST_ROW[a.qid + '|' + a.engine] : null;
        const siteUnnamed = row && !row.mentioned && BRAND.domain && (row.cited_urls || []).some(d => d === BRAND.domain || d.endsWith('.' + BRAND.domain));
        return '<div class="answer"><div class="small muted" style="display:flex;align-items:center;gap:6px">' +
          (i >= 0 ? '<span class="swatch" style="background:var(--viz-' + (i + 1) + ')"></span><b style="color:var(--fg);font-weight:600">' + esc(ENGINES[i].name) + '</b>' : esc(a.engine)) +
          '<span>· ' + esc(a.model === 'demo' ? l.answerDemo : a.model + ' · ' + a.date) + '</span></div>' +
          (a.variant > 0 && a.prompt ? '<div class="small" style="color:var(--fg2);margin-top:4px">' + esc(l.answerVariant) + ': ' + esc(a.prompt) + '</div>' : '') +
          (siteUnnamed ? '<div class="small" style="color:var(--amber);margin-top:4px">' + esc(l.ui.answerSiteUnnamed(BRAND.domain, BRAND.short)) + '</div>' : '') +
          '<p>' + CORE.highlightMentions(a.text, BRAND_NAMES, COMPETITORS) + '</p>' + searchList(a.searches) + '</div>';
      }).join('') + '</div>';
    }

    // ---------- Share of voice (TASKS.md D2) ----------
    function sovSection() {
      if (!Object.keys(ANSWERS).length || !COMPETITORS.length) return '';
      const l = L();
      const rows = CORE.shareOfVoice(ANSWERS, QUESTIONS, CATS.map(c => c.id), BRAND_NAMES, COMPETITORS)
        .filter(r => r.answers > 0)
        .map(r => ({ label: catLabel(r.cat), sub: l.sovAnswers(r.answers) + (r.top.length ? ' · ' + l.sovTop + r.top[0].name : ''), value: r.share }));
      return '<div class="panel"><div class="panel-h"><div><h2 data-x="sov">' + esc(l.sovTitle) + '</h2><span class="sub">' + esc(l.sovSub) + '</span></div></div>' +
        '<div class="panel-b" style="padding-top:6px;padding-bottom:6px">' + CH.barList(rows) + '</div></div>';
    }

    // Questions no assistant answered with a company or a source (3+ answers): offered for replacing.
    // The old one is switched off (its answers stay); the new one is added as an own question.
    function silentHint() {
      if (!FULL_ANSWERS || !COMPETITORS) return '';
      const l = L(); const S = l.ui.silent;
      const ids = new Set(MONITOR.silentQuestions(RUN_ROWS.filter(r => !r.variant), BRAND_NAMES, COMPETITORS));
      const items = allQ().filter(q => ids.has(q.id) && isActive(q)).map(q => {
        const c = { name: BRAND.short || BRAND.name, offer: ((own && own.about && own.about.offer) || catLabel((q.tags || [])[0] || '')), where: (own && own.about && own.about.where) || '', competitors: COMPETITORS };
        const rep = MONITOR.replacementQuestion(q, c, allQ().map(x => x.text), { brandNames: BRAND_NAMES, description: c.offer, topics: [] });
        return { q, rep };
      }).slice(0, 5);
      if (!items.length) return '';
      return '<div class="card" data-silent="hint" style="gap:8px"><h2>' + esc(S.title) + '</h2><span class="small muted">' + esc(S.text) + '</span>' +
        items.map(it => '<div class="row" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:200px">' + esc(qShown(it.q)) + (it.rep ? '<span class="small muted" style="display:block">' + esc(S.with) + ': ' + esc(it.rep.text) + '</span>' : '') + '</span>' +
          (it.rep ? '<button class="btn sm outline" data-silent="replace" ' + click(() => replaceSilent(it.q, it.rep)) + '>' + esc(S.replace) + '</button>' : '<span class="small muted">' + esc(S.none) + '</span>') + '</div>').join('') + '</div>';
    }
    function replaceSilent(q, rep) {
      const a = Object.assign({}, state.active); a[q.id] = false;
      const nq = { id: 'c' + Date.now().toString(36), text: rep.text, tags: [(q.tags || [])[0] || state.newCat], key: false, custom: true, createdAt: new Date().toISOString() };
      if (q.persona) nq.persona = q.persona;
      if (rep.lang) nq.lang = rep.lang;
      set({ active: a, custom: state.custom.concat([nq]) });
      toast(L().ui.silent.toast);
    }
    function toggleActive(q) { const a = Object.assign({}, state.active); a[q.id] = !isActive(q); set({ active: a }); }
    function addQuestion(stay) {
      const text = state.newQ.trim();
      if (text.length < 8) { set({ formMsg: 'short' }); return; }
      const q = { id: 'c' + Date.now().toString(36), text: text.slice(0, 300), tags: [state.newCat], key: false, custom: true, createdAt: new Date().toISOString() };
      if (state.newOcc) q.season = { occasion: state.newOcc };
      set(Object.assign({ custom: state.custom.concat([q]), newQ: '', newOcc: '', formMsg: '' }, stay === true ? {} : { scope: 'custom', onlyGaps: false }));
      toast(L().ui.toastQAdded);
    }

    // Reads the JSON scripts/export_monitoring.py produces (built from a real
    // monitoring/run.py run) -- pure client-side file read, no network call.
    // This is what makes a real monitoring run actually visible: run.py
    // writes to SQLite, export_monitoring.py turns that into this shape, and
    // this is where it gets loaded back into the running app. Replaces
    // own.demo wholesale (results/cited_sources/audit_meta); keeps any
    // existing trend/pieces since a single export has neither.
    // Takes monitoring_export.json or the whole "monitoring-results" zip that
    // a GitHub run hands out (no unzipping needed).
    async function loadMonitoringFile(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      let text = null;
      try {
        const buf = await file.arrayBuffer();
        const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
        text = head[0] === 0x50 && head[1] === 0x4b ? await CORE.readZipText(buf, 'monitoring_export.json') : new TextDecoder().decode(buf);
      } catch (err) { text = null; }
      if (text == null) { set({ monitoringMsg: 'error' }); return; }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || !parsed.results) throw new Error('missing results');
        // An export with a setup section brings its own questions; result ids
        // refer to those, so they replace the current ones.
        if (validSetup(parsed.setup)) {
          own.brand = parsed.setup.brand; own.categories = parsed.setup.categories; own.questions = parsed.setup.questions; own.proof = parsed.setup.proof || null;
          own.runList = runListFromSetup(parsed.setup);
        }
        own.demo = demoFromExport(parsed, own.demo);
        applySiteAudit(own, parsed);
        saveOwn(own);
        boot();
        toast(L().ui.setup.toastLoaded);
      } catch (err) {
        set({ monitoringMsg: 'error' });
      }
    }

    function viewSources() {
      const l = L(); const S = D.demo.cited_sources;
      const max = S.length ? Math.max.apply(null, S.map(c => c.cites)) : 0;
      const words = state.srcSearch.toLowerCase().split(/\s+/).filter(Boolean);
      let rows = S.filter(c => (state.srcFilter === 'all' || c.present === false) &&
        words.every(w => (c.name + ' ' + (l.kinds[c.kind] || '') + ' ' + (l.acts[c.act] || '')).toLowerCase().indexOf(w) !== -1));
      if (state.srcSort === 'name') rows = rows.slice().sort((a, b) => a.name.replace(/^\W+/, '').localeCompare(b.name.replace(/^\W+/, '')));
      else rows = rows.slice().sort((a, b) => b.cites - a.cites);
      const body = rows.map(c => {
        const col = c.present === true ? 'var(--st-cited)' : c.present === false ? 'var(--st-absent)' : 'var(--st-none)';
        return '<div class="row sgrid"><div style="display:flex;flex-direction:column;gap:1px;min-width:0"><span style="font-weight:500">' + esc(c.name) + '</span><span class="small muted">' + esc(l.srcMeta(c.qs)) + '</span></div>' +
          '<span><span class="badge" style="background:var(--soft);color:var(--fg2)">' + esc(l.kinds[c.kind]) + '</span></span>' +
          '<div style="display:flex;align-items:center;gap:10px" data-tt="' + esc(l.colCites + ': ' + c.cites) + '"><div class="bar-t" style="flex-grow:1"><div style="width:' + pct(c.cites, max) + '%;background:var(--series)"></div></div><span class="mono s13" style="width:24px;text-align:right">' + c.cites + '</span></div>' +
          '<span class="s13" style="display:flex;align-items:center;gap:8px;color:' + (c.present === false ? 'var(--warn)' : 'var(--fg2)') + '"><span class="swatch" style="border-radius:50%;background:' + col + '"></span>' + esc(c.present === true ? l.yes : c.present === false ? l.no : l.na) + '</span>' +
          '<span class="s13" style="color:' + (c.present === false ? 'var(--fg)' : 'var(--muted)') + ';font-weight:' + (c.present === false ? 500 : 400) + '">' + esc(l.acts[c.act]) + '</span></div>';
      }).join('');
      // Where citations come from: total cites per source type, one hue.
      const byKind = {};
      S.forEach(c => { byKind[c.kind] = (byKind[c.kind] || 0) + c.cites; });
      const totalCites = S.reduce((a, c) => a + c.cites, 0);
      const kindRows = Object.keys(byKind).sort((a, b) => byKind[b] - byKind[a]).map(k => ({ label: l.kinds[k] || k, value: pct(byKind[k], totalCites), tip: (l.kinds[k] || k) + ': ' + byKind[k] }));
      const yes = S.filter(c => c.present === true).length, no = S.filter(c => c.present === false).length;
      const panels = S.length ? '<div class="grid g-main">' +
        '<div class="panel"><div class="panel-h"><h2 data-x="srcKinds">' + esc(l.ui.srcKinds) + '</h2><span class="sub">' + esc(l.colCites) + '</span></div><div class="panel-b" style="padding-top:6px;padding-bottom:6px">' + CH.barList(kindRows) + '</div></div>' +
        '<div class="panel"><div class="panel-h"><h2 data-x="srcPresence">' + esc(l.ui.srcPresence) + '</h2></div><div class="panel-b" style="display:flex;align-items:center;gap:20px">' +
        CH.ring(pct(yes, S.length), { size: 96, stroke: 10, label: l.ui.srcPresence }) +
        '<div style="display:flex;flex-direction:column;gap:8px;font-size:13px">' +
        '<span style="display:flex;gap:8px;align-items:center"><span class="swatch" style="background:var(--st-cited)"></span>' + esc(l.srcStatYes) + ' <b class="num">' + yes + '</b></span>' +
        '<span style="display:flex;gap:8px;align-items:center"><span class="swatch" style="background:var(--st-absent)"></span>' + esc(l.srcStatTargets) + ' <b class="num">' + no + '</b></span>' +
        '<button class="btn sm outline" style="align-self:flex-start;margin-top:4px" ' + click(() => set({ srcFilter: 'targets' })) + '>' + esc(l.srcOnlyTargets) + ic('arrow', 14) + '</button></div></div></div></div>' : '';
      const empty = '<div class="empty">' + ic('search', 22) + '<b>' + esc(l.ui.noMatch) + '</b><button class="btn sm plain" ' + click(() => set({ srcSearch: '', srcFilter: 'all' })) + '>' + esc(l.ui.clear) + '</button></div>';
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.sources) + '</h1><p>' + esc(l.srcSub) + '</p></div></div>' +
        '<div class="kpis">' + stat(S.length, l.srcStatTotal, '', false, 'srcTotal') + stat(yes, l.srcStatYes, 'var(--accent)', false, 'srcYes') + stat(no, l.srcStatTargets, 'var(--warn)', false, 'srcTargets') + '</div>' +
        panels + gapsPanel() +
        (S.length ? '<div class="toolbar"><div class="search">' + ic('search', 15) + '<label for="src-filter" class="sr">' + esc(l.ui.filterSrc) + '</label><input id="src-filter" data-filter type="search" placeholder="' + esc(l.ui.filterSrc) + '" value="' + esc(state.srcSearch) + '" ' + attr('input', e => set({ srcSearch: e.target.value })) + '></div>' +
          '<div class="seg" role="group">' + [['all', l.srcAll, S.length], ['targets', l.srcOnlyTargets, no]].map(f => '<button class="' + (state.srcFilter === f[0] ? 'on' : '') + '" aria-pressed="' + (state.srcFilter === f[0]) + '" ' + click(() => set({ srcFilter: f[0] })) + '>' + esc(f[1]) + '<span class="c">' + f[2] + '</span></button>').join('') + '</div>' +
          '<div class="seg" role="group" aria-label="Sort">' + [['cites', l.colCites], ['name', l.colSource]].map(f => '<button class="' + (state.srcSort === f[0] ? 'on' : '') + '" aria-pressed="' + (state.srcSort === f[0]) + '" ' + click(() => set({ srcSort: f[0] })) + '>' + ic('sort', 12) + ' ' + esc(f[1]) + '</button>').join('') + '</div>' +
          '<span class="count-note">' + esc(l.ui.shown(rows.length, S.length)) + '</span></div>' : '') +
        (S.length ? '<div class="table-wrap"><div class="scroll"><div style="min-width:860px"><div class="sgrid h thead"><span>' + esc(l.colSource) + '</span><span>' + esc(l.colType) + '</span><span>' + esc(l.colCites) + '</span><span>' + esc(l.colPresent) + '</span><span>' + esc(l.colNext) + '</span></div>' +
          (rows.length ? body : empty) + '</div></div></div>'
          : mode === 'own' ? (RUN_ROWS.length ? noLinksCard() : noChecksCard(l.ui.noChecks.sources)) : '<div class="empty">' + esc(l.noRows) + '</div>') +
        sovSection() +
        '<span class="small muted">' + esc(mode === 'own' ? l.srcNoteOwn : l.srcNote) + '</span></section>';
    }

    // Outside sites the assistants read while naming someone else (own checks only;
    // the demo's invented list already carries its targets in the table).
    function gapsPanel() {
      if (!RUN_ROWS.some(r => r.cited_urls.length)) return '';
      const G = L().ui.gaps;
      const gaps = MONITOR.sourceGaps(RUN_ROWS, BRAND_NAMES, COMPETITORS, BRAND.domain).slice(0, 8);
      const rows = gaps.map(g => '<div class="row gap-row"><div style="display:flex;flex-direction:column;gap:4px;min-width:0">' +
        // The demo's sites are invented (.example), so they are not links there.
        (mode === 'own' ? '<a class="link" style="font-weight:550" target="_blank" rel="noopener noreferrer" href="https://' + esc(g.domain) + '" title="' + esc(G.open) + '">' + esc(g.domain) + '</a>' : '<span style="font-weight:550">' + esc(g.domain) + '</span>') +
        '<span class="small muted">' + esc(G.line(g.answers, g.named) + ' · ' + G.qs(g.questions.length)) + '</span>' +
        (g.rivals.length ? '<span class="s13" style="display:flex;flex-wrap:wrap;gap:4px;align-items:center"><span class="muted">' + esc(G.instead) + '</span>' + g.rivals.map(r => '<span class="badge" style="background:var(--soft);color:var(--fg2)">' + esc(r.name) + ' · ' + r.answers + '</span>').join('') + '</span>' : '') +
        '</div><span class="s13" style="color:var(--fg2)">' + esc(G.act[g.kind] || G.act.portal) + '</span></div>').join('');
      return '<div class="panel"><div class="panel-h"><div><h2 data-x="gaps">' + esc(G.title) + '</h2><span class="sub">' + esc(G.sub) + '</span></div></div>' +
        (rows ? '<div>' + rows + '</div>' : '<div class="panel-b"><span class="s13 muted">' + esc(G.none) + '</span></div>') + '</div>';
    }

    // Own brand, nothing checked yet: say so and lead to the check, instead
    // of showing zeros or developer commands. The file loader stays for local use.
    function noChecksCard(text) {
      const N = L().ui.noChecks;
      return '<div class="panel"><div class="check-card"><div class="check-h">' + ic('impact', 18) + '<h2>' + esc(N.title) + '</h2></div>' +
        '<p class="s13" style="margin:0;color:var(--fg2)">' + esc(text) + '</p>' +
        '<div><button class="btn" ' + click(() => set({ tab: 'runs' })) + '>' + esc(N.btn) + ic('arrow', 15) + '</button></div></div></div>' +
        (IS_LOCAL ? '<details class="site-dev"><summary class="s13 muted">' + esc(N.dev) + '</summary>' + loadMonitoringCard() + '</details>' : '');
    }
    // Checked, but no answer carried a link: say why, and what brings sources.
    function noLinksCard() {
      const N = L().ui.noLinks;
      const onlyGemini = RUN_ROWS.every(r => r.engine === 'gemini');
      return '<div class="panel"><div class="check-card"><div class="check-h">' + ic('sources', 18) + '<h2>' + esc(N.title) + '</h2></div>' +
        '<p class="s13" style="margin:0;color:var(--fg2)">' + esc(onlyGemini ? N.gemini : N.other) + '</p>' +
        (onlyGemini ? '<div><button class="btn" ' + click(() => set({ tab: 'runs' })) + '>' + esc(N.btn) + ic('arrow', 15) + '</button></div>' : '') + '</div></div>' +
        (IS_LOCAL ? '<details class="site-dev"><summary class="s13 muted">' + esc(L().ui.noChecks.dev) + '</summary>' + loadMonitoringCard() + '</details>' : '');
    }
    function loadMonitoringCard() {
      const l = L();
      return ownHint('python monitoring/run.py --dry-run', l.srcHint) +
        '<div class="card" style="gap:10px;margin-top:12px">' +
        '<span class="s14" style="font-weight:500">' + esc(l.loadMonitoringTitle) + '</span>' +
        '<span class="s13 muted">' + esc(l.loadMonitoringHint) + '</span>' +
        '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' +
        '<label for="src-monitoring-file" class="btn sm plain" style="cursor:pointer">' + esc(l.chooseFile) + '</label>' +
        '<input id="src-monitoring-file" type="file" accept="application/json,.json,application/zip,.zip" class="sr" ' + attr('change', loadMonitoringFile) + '>' +
        (state.monitoringMsg === 'error' ? '<span class="s13 warn">' + esc(l.loadMonitoringError) + '</span>' : '') +
        '</div></div>';
    }

    // Reads either JSON built from a real scripts/audit_crawl.py crawl --
    // page scores (scripts/score_pages.py -> own.pages) or audit findings
    // (scripts/audit_findings.py -> own.audit), told apart by shape. Same
    // pure client-side FileReader pattern as loadMonitoringFile.
    function loadPageScoresFile(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!Array.isArray(parsed)) throw new Error('not an array');
          const isFindings = parsed.length > 0 && parsed.every(x => x && x.priority && x.en && x.de);
          if (isFindings) own.audit = parsed; else own.pages = parsed;
          saveOwn(own);
          boot();
        } catch (err) {
          set({ pagesMsg: 'error' });
        }
      };
      reader.readAsText(file);
    }

    // ---------- Files for assistants (TASKS.md D8) ----------
    // Organization JSON-LD and llms.txt, built from the setup, the products
    // and the library without an assistant call; unknowns stay placeholders.
    function siteFacts() {
      const about = (own && own.about) || {};
      const base = about.website || BRAND.domain || '';
      const pages = (D.pages || []).slice().sort((a, b) => b.score - a.score)
        .map(g => ({ title: g[state.lang] || g.en || g.path, url: g.url || (base && g.path ? base.replace(/\/+$/, '') + g.path : '') }));
      const products = CATS.filter(c => CAT_BY_ID[c.id] && CAT_BY_ID[c.id].page).map(c => ({ title: catLabel(c.id), url: CAT_BY_ID[c.id].page }));
      return { name: BRAND.name || BRAND.short, url: base, description: about.offer ? (BRAND.short || BRAND.name) + ': ' + about.offer : '',
        where: about.where || BRAND.city || '', topics: CATS.map(c => catLabel(c.id)), products, pages };
    }
    const PH_ONLY = /\[(placeholder|platzhalter)[^\]\n]*\]/gi;
    function aiFilesPanel() {
      const F = L().ui.files; const open = state.aiFile;
      const text = open === 'org' ? CORE.buildOrgJsonLd(siteFacts(), state.lang) : open === 'llms' ? CORE.buildLlmsTxt(siteFacts(), state.lang) : '';
      const btn = (k, label) => '<button class="btn sm' + (open === k ? '' : ' plain') + '" aria-pressed="' + (open === k) + '" ' + click(() => set({ aiFile: open === k ? null : k })) + '>' + esc(label) + '</button>';
      return '<div class="panel" id="ai-files"><div class="panel-h"><div><h2 data-x="aiFiles">' + esc(F.title) + '</h2><span class="sub">' + esc(F.sub) + '</span></div></div>' +
        '<div class="panel-b" style="display:flex;flex-direction:column;gap:12px"><div style="display:flex;gap:8px;flex-wrap:wrap">' + btn('org', F.org) + btn('llms', F.llms) + '</div>' +
        (open ? '<p class="s13 muted" style="margin:0">' + esc(open === 'org' ? F.orgWhere : F.llmsWhere) + '</p>' +
          '<pre class="code-out">' + esc(text).replace(PH_ONLY, m => '<mark class="ph-mark">' + m + '</mark>') + '</pre>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" ' + click(() => copyToClipboard(text, 'file')) + '>' + esc(state.copied === 'file' ? L().copied : F.copy) + '</button>' +
          '<button class="btn sm plain" ' + click(() => downloadFile(open === 'org' ? 'organization-schema.html' : 'llms.txt', text)) + '>' + esc(F.download) + '</button></div>' : '') +
        '</div></div>';
    }
    function openAiFile(k) {
      set({ aiFile: k });
      const el = document.getElementById('ai-files'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function viewWebsite() {
      const l = L(); const A = D.audit; const P = D.pages; const meta = D.demo.audit_meta;
      const prioCol = { high: ['var(--warn-soft)', 'var(--warn)'], mid: ['var(--amber-soft)', 'var(--amber)'], low: ['var(--soft)', 'var(--muted)'] };
      const order = { high: 0, mid: 1, low: 2 };
      const AI_FILE_FOR = { 'f-llms': 'llms', 'f-org-schema': 'org' };
      const rows = A.slice().sort((a, b) => (!!state.auditDone[a.id] - !!state.auditDone[b.id]) || (order[a.priority] - order[b.priority])).map(a => {
        const done = !!state.auditDone[a.id]; const t = a[state.lang];
        return '<div class="row agrid" style="opacity:' + (done ? .55 : 1) + '">' +
          '<input type="checkbox"' + (done ? ' checked' : '') + ' aria-label="' + esc(l.doneAria + t[0]) + '" style="margin-top:3px" ' + attr('change', () => { const m = Object.assign({}, state.auditDone); m[a.id] = !done; set({ auditDone: m }); if (!done) toast(L().ui.toastSaved); }) + '>' +
          '<div style="display:flex;flex-direction:column;gap:6px;min-width:0"><span style="font-weight:550;text-decoration:' + (done ? 'line-through' : 'none') + '">' + esc(t[0]) + '</span><span class="s13" style="color:var(--fg2)">' + esc(t[1]) + '</span><span class="s13"><b style="font-weight:600">' + esc(l.todo) + ' </b>' + esc(t[2]) + '</span>' +
          (AI_FILE_FOR[a.id] && !done ? '<button class="btn sm plain" style="align-self:flex-start" ' + click(() => openAiFile(AI_FILE_FOR[a.id])) + '>' + esc(l.ui.files.create) + '</button>' : '') + '</div>' +
          '<div class="small" style="display:flex;flex-direction:column;gap:6px;align-items:flex-end"><span class="badge" style="background:' + prioCol[a.priority][0] + ';color:' + prioCol[a.priority][1] + '">' + esc(l.prio[a.priority]) + '</span><span class="muted">' + esc(l.effort[a.effort]) + '</span></div></div>';
      }).join('');
      const pages = P.slice().sort((a, b) => a.score - b.score).map(g => {
        const col = g.score < 50 ? 'var(--st-absent)' : 'var(--series)';
        return '<div class="row pgrid"><div style="display:flex;flex-direction:column;gap:1px;min-width:0"><span style="font-weight:500">' + esc(g[state.lang]) + '</span><span class="small muted" style="overflow-wrap:anywhere">' + esc(BRAND.domain + g.path) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:10px;padding-top:4px"><div class="bar-t" style="flex-grow:1"><div style="width:' + g.score + '%;background:' + col + '"></div></div><span class="mono s13" style="width:26px;text-align:right">' + g.score + '</span></div>' +
          '<span style="display:flex;flex-wrap:wrap;gap:4px;align-items:center">' + g.missing.map(m => '<span class="badge" style="background:var(--soft);color:var(--fg2)">' + esc(l.miss[m]) + '</span>').join('') +
          (mode === 'own' && g.url && rewriteEngine() ? '<button class="btn sm plain" style="margin-left:auto" data-tt="' + esc(l.ui.rewrite.cost(engineName(rewriteEngine()))) + '" ' + click(() => state.rewriteOpen === g.url ? set({ rewriteOpen: null }) : state.rewrites[g.url] ? set({ rewriteOpen: g.url }) : rewritePage(g)) + '>' + ic('write', 13) + esc(state.rewriteOpen === g.url && state.rewrites[g.url] ? l.ui.rewrite.close : state.rewrites[g.url] ? l.ui.rewrite.show : l.ui.rewrite.btn) + '</button>' : '') + '</span></div>' +
          (mode === 'own' && g.url ? rewritePanel(g) : '');
      }).join('');
      const avg = P.length ? Math.round(P.reduce((x, g) => x + g.score, 0) / P.length) : 0;
      const doneN = A.filter(a => state.auditDone[a.id]).length;
      const panels = (P.length || A.length) ? '<div class="grid g-2">' +
        (P.length ? '<div class="panel"><div class="panel-h"><h2 data-x="webDist">' + esc(l.ui.webDist) + '</h2><span class="sub">' + esc(l.webStatAvg) + ': ' + avg + '</span></div><div class="panel-b">' +
          CH.histogram(P.map(g => g.score), { h: 110, tip: (lo, hi, n) => l.ui.webDistTip(lo, hi, n) }) + '</div></div>' : '') +
        (A.length ? '<div class="panel"><div class="panel-h"><h2 data-x="webProgress">' + esc(l.ui.webProgress) + '</h2></div><div class="panel-b" style="display:flex;align-items:center;gap:20px">' +
          CH.ring(pct(doneN, A.length), { size: 96, stroke: 10, color: 'var(--fg)', label: l.ui.webProgress }) +
          '<div style="display:flex;flex-direction:column;gap:6px;font-size:13px"><span><b class="num">' + doneN + '</b> / ' + A.length + ' ' + esc(l.webStatDone) + '</span>' +
          ['high', 'mid', 'low'].map(pr => { const n = A.filter(a => a.priority === pr && !state.auditDone[a.id]).length; return n ? '<span style="display:flex;align-items:center;gap:8px"><span class="badge" style="background:' + prioCol[pr][0] + ';color:' + prioCol[pr][1] + '">' + esc(l.prio[pr]) + '</span><span class="num">' + n + '</span></span>' : ''; }).join('') +
          '</div></div></div>' : '') + '</div>' : '';
      const W = l.ui.site;
      const compare = P.length ? auditComparePanel() : '';
      const sub = mode !== 'own' ? l.webSub(meta.date, meta.pages, meta.posts) : meta.source === 'ai' ? W.sub(meta.date, meta.pages, engineName(meta.engine)) : meta.date ? l.webSub(meta.date, meta.pages, meta.posts) : W.subNone;
      const devLoad = IS_LOCAL ? '<details class="site-dev"><summary class="s13 muted">' + esc(W.dev) + '</summary>' + ownHint('python scripts/audit_crawl.py --base https://yoursite.com\npython scripts/audit_findings.py\npython scripts/score_pages.py', l.webHint) + loadPageScoresCard('web-audit-file') + '</details>' : '';
      const emptyOwn = '<div class="empty">' + esc(W.empty) + '</div>';
      if (mode === 'own' && !P.length && !A.length) {
        return '<section><div class="page-head"><div class="head"><h1>' + esc(l.webTitle) + '</h1><p>' + esc(sub) + '</p></div></div>' + siteCard() + aiFilesPanel() + devLoad + '</section>';
      }
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.webTitle) + '</h1><p>' + esc(sub) + '</p></div></div>' +
        (mode === 'own' ? siteCard() : '') +
        '<div class="kpis">' + stat(Math.max(meta.pages + meta.posts, P.length), meta.source === 'ai' ? l.ui.site.statPages : l.webStatPages) + stat(A.filter(a => a.priority === 'high' && !state.auditDone[a.id]).length, l.webStatHigh, 'var(--warn)') + stat(avg, l.webStatAvg) + stat(doneN + '/' + A.length, l.webStatDone) + '</div>' +
        panels + compare +
        '<div class="panel"><div class="panel-h"><h2 data-x="webActions">' + esc(l.webActions) + '</h2></div>' + (rows ? '<div>' + rows + '</div>' : '<div class="panel-b">' + (mode === 'own' ? emptyOwn : '<div class="empty">' + esc(l.noRows) + '</div>') + '</div>') + '</div>' +
        '<div class="panel"><div class="panel-h"><div><h2 data-x="webPages">' + esc(l.webPages) + '</h2><span class="sub">' + esc(l.webPagesSub) + '</span></div></div>' +
        (pages ? '<div class="scroll"><div style="min-width:760px">' + pages + '</div></div>' : '<div class="panel-b">' + (mode === 'own' ? emptyOwn : '<div class="empty">' + esc(l.noRows) + '</div>') + '</div>') + '</div>' +
        aiFilesPanel() +
        '<span class="small muted">' + esc(mode === 'own' ? (meta.source === 'ai' ? W.note : '') : l.webNote) + '</span>' + (mode === 'own' ? devLoad : '') + '</section>';
    }

    // ---------- Website check: baseline and before / after ----------
    // The baseline is a saved copy of the page scores and findings (browser
    // storage only). The demo ships an invented one (data/audit_baseline.json).
    // The comparison itself is CORE.compareAudits (mirrored in scripts/audit_compare.py).
    const activeBaseline = () => state.baseline || (mode !== 'own' && D.audit_baseline) || null;
    function saveBaseline() {
      const slim = p => ({ path: p.path, en: p.en, de: p.de, score: p.score, missing: p.missing || [] });
      const find = f => ({ id: f.id, priority: f.priority, en: f.en, de: f.de });
      set({ baseline: { date: new Date().toISOString().slice(0, 10), pages: D.pages.map(slim), findings: D.audit.map(find) } });
      toast(L().ui.site.cmp.toastSaved);
    }
    function auditComparePanel() {
      const C = L().ui.site.cmp; const lang = state.lang;
      const base = activeBaseline();
      if (!base) {
        return '<div class="panel" id="audit-compare"><div class="panel-h"><div><h2>' + esc(C.title) + '</h2><span class="sub">' + esc(C.none) + '</span></div>' +
          '<button class="btn sm" id="baseline-save" ' + click(saveBaseline) + '>' + esc(C.save) + '</button></div></div>';
      }
      const r = CORE.compareAudits(base, { pages: D.pages, findings: D.audit });
      const col = { better: 'var(--st-cited)', worse: 'var(--warn)', same: 'var(--muted)' };
      const arrow = { better: '▲', worse: '▼', same: '●' };
      const verdict = v => '<span style="color:' + col[v] + ';font-weight:550" class="s13">' + arrow[v] + ' ' + esc(C.verdict[v]) + '</span>';
      const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n);
      const row = (label, b, a, delta, v, unit) => '<div class="row" style="display:flex;gap:12px;align-items:center;justify-content:space-between"><span style="min-width:0;overflow-wrap:anywhere">' + esc(label) + '</span>' +
        '<span style="display:flex;gap:12px;align-items:center;white-space:nowrap"><span class="mono s13">' + b + (unit || '') + ' → ' + a + (unit || '') + ' (' + signed(delta) + ')</span>' + verdict(v) + '</span></div>';
      const changed = r.pages.filter(p => p.verdict !== 'same');
      const quiet = r.pages.length - changed.length;
      const list = (title, items) => items.length ? '<div class="panel-b" style="display:flex;flex-direction:column;gap:6px"><span class="s13" style="font-weight:600">' + esc(title) + '</span>' + items.join('') + '</div>' : '';
      const crit = fs => fs.map(f => '<div class="s13">' + esc(f[lang][0]) + '</div>');
      return '<div class="panel" id="audit-compare"><div class="panel-h"><div><h2>' + esc(C.title) + '</h2><span class="sub">' + esc(C.sub(base.date || '', r.tolerance)) + '</span></div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm plain" id="baseline-save" ' + click(saveBaseline) + '>' + esc(C.saveNew) + '</button>' +
        (state.baseline ? '<button class="btn sm plain" id="baseline-remove" ' + click(() => set({ baseline: null })) + '>' + esc(C.remove) + '</button>' : '') + '</div></div>' +
        '<div class="panel-b" style="display:flex;align-items:baseline;gap:14px;flex-wrap:wrap" id="audit-compare-overall"><span class="s13 muted">' + esc(C.overall) + '</span><span class="num" style="font-size:24px">' + r.overall.before + ' → ' + r.overall.after + '</span>' + verdict(r.overall.verdict) + '<span class="s13 muted">' + signed(r.overall.delta) + '</span></div>' +
        (changed.length ? list(C.pages, changed.map(p => row(p[lang], p.before, p.after, p.delta, p.verdict))) : '') +
        (quiet ? '<div class="panel-b"><span class="s13 muted">' + esc(C.quiet(quiet)) + '</span></div>' : '') +
        list(C.added, r.added.map(p => '<div class="s13">' + esc(p[lang]) + ' · <span class="mono">' + p.score + '</span></div>')) +
        list(C.removed, r.removed.map(p => '<div class="s13">' + esc(p[lang]) + ' · <span class="mono">' + p.score + '</span></div>')) +
        list(C.rules, r.rules.map(x => row(C.rule[x.rule], x.before, x.after, x.delta, x.verdict, '%'))) +
        list(C.newCritical, crit(r.newCritical)) + list(C.resolvedCritical, crit(r.resolvedCritical)) + '</div>';
    }

    function loadPageScoresCard(inputId) {
      const l = L();
      return '<div class="card" style="gap:10px;margin-top:12px">' +
        '<span class="s14" style="font-weight:500">' + esc(l.loadPagesTitle) + '</span>' +
        '<span class="s13 muted">' + esc(l.loadPagesHint) + '</span>' +
        '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' +
        '<label for="' + inputId + '" class="btn sm plain" style="cursor:pointer">' + esc(l.chooseFile) + '</label>' +
        '<input id="' + inputId + '" type="file" accept="application/json,.json" class="sr" ' + attr('change', loadPageScoresFile) + '>' +
        (state.pagesMsg === 'error' ? '<span class="s13 warn">' + esc(l.loadPagesError) + '</span>' : '') +
        '</div></div>';
    }

    // ---------- Proof mode: work group vs. comparison group ----------
    // Groups come from the data (question "group", start date from the
    // target's proof.json or the demo) unless the visitor split the questions
    // in the app (state.proof, saved in the browser).
    const DATA_PROOF_START = (mode === 'own' ? own && own.proof && own.proof.start : D.demo.proof && D.demo.proof.start) || '';
    const proofKeyQs = () => QUESTIONS.filter(q => q.key && !q.about);
    function proofGroups() {
      const g = {};
      proofKeyQs().forEach(q => { const v = state.proof ? state.proof.groups[q.id] : q.group; if (v === 'work' || v === 'hold') g[q.id] = v; });
      return g;
    }
    const groupOf = q => proofGroups()[q.id] || '';
    const proofStart = () => (state.proof ? state.proof.start : DATA_PROOF_START) || '';
    // The answer history the comparison reads: the saved rows, or the demo's weekly history.
    const PROOF_ROWS = (() => {
      const P = mode === 'demo' && D.demo.proof;
      if (!P) return RUN_ROWS;
      const rows = [];
      Object.keys(P.hits).forEach(qid => P.hits[qid].forEach((flags, w) => flags.split('').forEach((c, e) => rows.push({ question_id: qid, engine: ENG_CODE_ORDER[e], timestamp: P.weeks[w] + 'T06:00:00Z', mentioned: +c, variant: 0 }))));
      return rows;
    })();
    function proofResult() {
      const groups = proofGroups(), start = proofStart();
      if (!start || !Object.keys(groups).length) return null;
      return CORE.proofCompare(groups, PROOF_ROWS, start);
    }
    const proofToday = () => new Date().toISOString().slice(0, 10);
    function proofSplit() {
      const l = L();
      const start = (state.proofStart || proofStart() || proofToday());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return;
      const qs = proofKeyQs().map(q => ({ id: q.id, tags: q.tags }));
      const groups = CORE.splitGroups(qs, { rates: CORE.baselineRates(PROOF_ROWS, start) });
      set({ proof: { start, groups } });
      toast(l.ui.proof.splitDone);
    }
    function proofClear() { set({ proof: { start: '', groups: {} } }); toast(L().ui.proof.cleared); }
    function proofGroupBadge(q) {
      const g = groupOf(q);
      return g ? '<span class="badge" data-x="proofGroup" style="background:' + (g === 'work' ? 'var(--ok-soft, var(--line2))' : 'var(--line2)') + ';color:var(--fg2)" data-tt="' + esc(L().ui.proof.groupTip) + '">' + esc(g === 'work' ? L().ui.proof.groupWork : L().ui.proof.groupHold) + '</span>' : '';
    }
    function proofSplitCard() {
      const P = L().ui.proof;
      const has = Object.keys(proofGroups()).length > 0;
      return '<div class="card" style="gap:10px" data-x="proofSplit"><h2>' + esc(P.splitTitle) + '</h2><span class="small muted">' + esc(P.splitText) + '</span><div class="form">' +
        '<label for="proof-start" class="s13">' + esc(P.start) + '</label><input id="proof-start" type="date" value="' + esc(state.proofStart || proofStart() || proofToday()) + '" ' + attr('change', e => { state.proofStart = e.target.value; }) + '>' +
        '<button class="btn" id="proof-split" ' + click(proofSplit) + '>' + esc(has ? P.resplit : P.split) + '</button>' +
        (has ? '<button class="btn plain" ' + click(proofClear) + '>' + esc(P.clear) + '</button>' : '') + '</div></div>';
    }
    function proofPanel() {
      const l = L(), P = l.ui.proof;
      const r = proofResult();
      if (!r) return '';
      const rr = x => Math.round(x * 100);
      const sd = r.series.weeks.map(w => w.slice(5));
      const startIdx = r.series.weeks.findIndex(w => w >= CORE.weekStart(r.start));
      const tips = r.series.weeks.map((w, i) => w + '\n' + P.chartFor(r.series.work[i] == null ? '–' : r.series.work[i] + '%', r.series.hold[i] == null ? '–' : r.series.hold[i] + '%'));
      const chart = r.series.weeks.length ? CH.compareChart({ labels: sd, mark: startIdx, tips, alt: P.chartAlt, series: [
        { name: P.work, color: 'var(--viz-1)', values: r.series.work }, { name: P.hold, color: 'var(--viz-2)', values: r.series.hold }] }, { w: 1080, h: 240 }) : '';
      const legend = '<div class="legend" style="margin-top:6px"><span><span class="swatch" style="background:var(--viz-1)"></span>' + esc(P.work) + ' (' + r.n.work + ')</span>' +
        '<span><span class="swatch" style="background:var(--viz-2)"></span>' + esc(P.hold) + ' (' + r.n.hold + ')</span><span>' + esc(P.startLine + ': ' + r.start) + '</span></div>';
      const sentence = r.verdict === 'unclear' ? P.reason[r.reason] || P.reason.nodata : P.sentence[r.verdict](rr(r.workChange), rr(r.holdChange));
      const pct1 = x => Math.round(x * 1000) / 10;
      // For "not clear" no effect number is shown, only how much data there is.
      const rowsHtml = [[P.rowN, P.n(r.n.work, r.n.hold)], [P.rowDays, P.days(r.days)]].concat(r.verdict === 'unclear' ? [] : [
        [P.rowWork, P.pp(pct1(r.workChange))], [P.rowHold, P.pp(pct1(r.holdChange))], [P.rowDiff, P.pp(pct1(r.difference))], [P.rowP, (r.exact ? '' : '≈ ') + Math.round(r.p * 1000) / 10 + '%', P.pTip]])
        .map(x => '<div class="row" style="display:flex;justify-content:space-between;gap:12px"' + (x[2] ? ' data-tt="' + esc(x[2]) + '"' : '') + '><span class="s13 muted">' + esc(x[0]) + '</span><span class="mono s13">' + esc(x[1]) + '</span></div>').join('');
      return '<div class="panel" id="proof-panel"><div class="panel-h"><div><h2 data-x="proofPanel">' + esc(P.title) + '</h2><span class="sub">' + esc(P.sub) + '</span></div></div><div class="panel-b" style="display:flex;flex-direction:column;gap:10px">' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span class="delta ' + (r.verdict === 'likely' ? 'up' : 'flat') + '" id="proof-verdict" data-verdict="' + r.verdict + '">' + esc(P.verdict[r.verdict]) + '</span><span class="s14">' + esc(sentence) + '</span></div>' +
        (chart ? chart + legend : '<div class="empty">' + esc(P.empty) + '</div>') +
        '<details class="proof-numbers"><summary class="s13" style="cursor:pointer">' + esc(P.numbers) + '</summary><div style="display:flex;flex-direction:column;gap:4px;margin-top:8px">' + rowsHtml + '<span class="small muted" style="margin-top:6px">' + esc(P.method) + '</span></div></details></div></div>';
    }

    function viewImpact(ctx) {
      const l = L(); const pieces = D.demo.pieces;
      if (mode === 'own' && !FULL_ANSWERS) {
        return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.impact) + '</h1><p>' + esc(l.impSub) + '</p></div></div>' + noChecksCard(l.ui.noChecks.impact) + '</section>';
      }
      const T = trendData(ctx);
      const trend = T.values;
      const noise = T.CI && T.CI.length > 1 && CORE.intervalsOverlap(T.CI[T.CI.length - 2], T.CI[T.CI.length - 1]);
      const rows = pieces.map(p => {
        if (p.date) {
          // An own page: before / after from the stored answers to its questions.
          const eff = MONITOR.pieceEffect(RUN_ROWS, p.qs, p.date);
          p = Object.assign({}, p, { before: pct(eff.before.named, eff.before.total), after: eff.after.total ? pct(eff.after.named, eff.after.total) : null, eff });
        }
        const ago = trend.length - (p.week || 0); const early = p.date ? !p.eff.after.total : ago < 4;
        const qs = p.qs.map(id => { const q = QUESTIONS.find(x => x.id === id); return q ? qShown(q) : id; }).join(' · ');
        const d = p.after - p.before;
        return '<div class="row igrid"><span class="mark">' + p.mark + '</span><div style="display:flex;flex-direction:column;gap:1px;min-width:0"><span style="font-weight:500">' + esc(p[state.lang]) + '</span><span class="small muted">' + (p.date ? esc(l.ui.pub.meta(p.date)) + (p.url ? ' · <a class="link" target="_blank" rel="noopener noreferrer" href="' + esc(p.url) + '">' + esc(p.url.replace(/^https?:\/\//, '').slice(0, 60)) + '</a>' : '') : esc(l.pieceMeta(l.ptypes[p.type], ago))) + '</span></div>' +
          '<span class="s13" style="color:var(--fg2)">' + esc(qs) + '</span><span class="mono s13">' + (p.eff ? esc(l.ui.pub.ba(p.eff.before.named, p.eff.before.total, p.eff.after.named, p.eff.after.total)) : p.before + '% → ' + p.after + '%') + '</span>' +
          '<span>' + (early ? '<span class="delta flat">' + esc(p.date ? l.ui.pub.waiting : l.tooEarly) + '</span>' : p.eff && !effectClear(p.eff) ? '<span class="delta flat" data-tt="' + esc(l.ui.pub.unsureTip) + '">' + esc(l.ui.pub.unsure(l.pp(d))) + '</span>' : '<span class="delta ' + (d > 0 ? 'up' : d < 0 ? 'down' : 'flat') + '">' + esc(l.pp(d)) + '</span>') + '</span></div>';
      }).join('');
      const totalDelta = ctx.nowPct - trend[0];
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.impact) + '</h1><p>' + esc(l.impSub) + '</p></div></div>' +
        proofPanel() + '<div class="kpis">' +
        '<div class="kpi-tile"><div class="top">' + esc(l.impStatNow) + '</div><div class="mid"><span class="n">' + ctx.nowPct + '%</span>' + CH.sparkline(trend, { w: 104, h: 34 }) + '</div></div>' +
        '<div class="kpi-tile"><div class="top">' + esc(l.impStatDelta) + '</div><div class="mid"><span class="n ' + (totalDelta >= 0 ? '' : 'warn') + '">' + esc(l.pp(totalDelta)) + '</span></div></div>' +
        '<div class="kpi-tile"><div class="top">' + esc(l.impStatCount) + '</div><div class="mid"><span class="n">' + pieces.length + '</span><span style="display:flex;gap:4px">' + pieces.map(p => '<span class="mark">' + p.mark + '</span>').join('') + '</span></div></div></div>' +
        '<div class="panel"><div class="panel-h"><div><h2 data-x="impChart">' + esc(l.impChart) + '</h2><span class="sub">' + esc(l.ui.trendSub) + '</span></div></div><div class="panel-b">' +
        cmpNote(T) + (noise ? '<p class="s13 muted" style="margin:0 0 8px">' + esc(l.impNoise) + '</p>' : '') +
        CH.lineChart({ values: trend, labels: T.labels, ci: T.CI ? T.CI.map(c => ({ lo: c.lo, hi: c.hi })) : null, markers: T.markers, tips: T.tips, alt: T.CI ? l.impCiAlt(T.CI) : l.impAlt(trend[0], ctx.nowPct) }, { w: 1080, h: 300 }) +
        (Object.keys(T.markers).length ? '<div class="legend" style="margin-top:6px"><span>' + esc(l.ui.trendMarkers) + '</span></div>' : '') + '</div></div>' +
        '<div class="panel"><div class="panel-h"><h2 data-x="impPieces">' + esc(l.impPieces) + '</h2></div><div class="scroll"><div style="min-width:760px">' +
        (rows || (mode === 'own' ? '<div class="panel-b s14" style="display:flex;flex-direction:column;gap:6px"><b>' + esc(l.ui.pub.emptyTitle) + '</b><span class="muted">' + esc(l.ui.pub.emptyText) + '</span></div>' : '<div class="empty">' + esc(l.noRows) + '</div>')) + '</div></div></div>' +
        '<span class="small muted">' + esc(mode === 'own' ? l.impNoteOwn : l.impNote) + '</span></section>';
    }

    function placeholderBadge() {
      return '<span class="badge" style="align-self:flex-start;background:var(--warn-soft);color:var(--warn)">' + esc(L().closeNow) + '</span>';
    }

    function libraryRow(o) {
      const l = L();
      return '<div class="row lgrid"><span class="mono small" style="color:' + TYPE_FG[o.b.type] + '">' + esc(l.types[o.b.type]) + '</span>' +
        '<div style="display:flex;flex-direction:column;gap:4px;min-width:0"><span>' + esc(blockText(o.b)) + '</span>' +
        (o.b.placeholder ? placeholderBadge() : '<span class="small muted">' + esc(o.b.source ? (o.b.source.charAt(0) === '/' ? BRAND.domain + o.b.source : L().importFrom + o.b.source) : '') + '</span>') + '</div>' +
        '<span class="s13" style="text-align:right;color:' + (o.cov ? C.warn : C.faint) + '">' + esc(o.cov ? l.openQs(o.cov) : '–') + '</span></div>';
    }

    // Library is reworked as a worklist, not a flat catalog: blocks that still
    // need real content (placeholders) are their own section, surfaced first
    // with a "Close now" badge, so there's something to act on rather than a
    // buried "[placeholder]" label mixed in among finished content.
    function viewLibrary(ctx) {
      const l = L();
      const blocksNow = allBlocksList();
      const coverage = b => ctx.gapQs.filter(q => overlaps(b.tags, q.tags)).length;
      const catTabs = [{ id: 'all' }].concat(CATS).map(c => tabBtn(c.id === 'all' ? l.all : catLabel(c.id), state.libCat === c.id, () => set({ libCat: c.id }))).join('');
      const typePills = ['all'].concat(TYPES).map(t => '<button class="pill' + (state.libType === t ? ' on' : '') + '" ' + click(() => set({ libType: t })) + '>' + esc(t === 'all' ? l.all : l.types[t]) + '</button>').join('');
      const words = state.libSearch.toLowerCase().split(/\s+/).filter(Boolean);
      const filtered = blocksNow.filter(b => (state.libCat === 'all' || b.tags.indexOf(state.libCat) !== -1) && (state.libType === 'all' || b.type === state.libType) &&
        words.every(w => (b.en + ' ' + b.de).toLowerCase().indexOf(w) !== -1))
        .map(b => ({ b, cov: coverage(b) }))
        .sort((x, y) => (y.cov - x.cov) || (TYPES.indexOf(x.b.type) - TYPES.indexOf(y.b.type)));
      const needsContent = filtered.filter(o => o.b.placeholder);
      const ready = filtered.filter(o => !o.b.placeholder);
      const withSource = blocksNow.filter(b => !b.placeholder).length;
      const typeOpts = TYPES.map(t => '<option value="' + t + '"' + (state.newBlockType === t ? ' selected' : '') + '>' + esc(l.types[t]) + '</option>').join('');
      const catPills = CATS.map(c => '<button class="pill' + (state.newBlockCats.indexOf(c.id) !== -1 ? ' on' : '') + '" ' + click(() => {
        const has = state.newBlockCats.indexOf(c.id) !== -1;
        set({ newBlockCats: has ? state.newBlockCats.filter(x => x !== c.id) : state.newBlockCats.concat([c.id]) });
      }) + '>' + esc(catLabel(c.id)) + '</button>').join('');
      return '<section><div class="head"><h1>' + esc(l.tabs.library) + '</h1><p>' + esc(blocksNow.length ? l.libSub(blocksNow.length, withSource) : l.libEmpty) + '</p></div>' +
        // An empty library shows only the two ways to fill it, no filters.
        (blocksNow.length ? '<div style="display:flex;flex-direction:column;gap:10px"><div class="toolbar"><div class="search">' + ic('search', 15) + '<label for="lib-filter" class="sr">' + esc(l.ui.filterLib) + '</label><input id="lib-filter" data-filter type="search" placeholder="' + esc(l.ui.filterLib) + '" value="' + esc(state.libSearch) + '" ' + attr('input', e => set({ libSearch: e.target.value })) + '></div>' +
        '<span class="count-note">' + esc(l.ui.shown(filtered.length, blocksNow.length)) + '</span></div>' +
        '<div class="tabs-row">' + catTabs + '</div><div style="display:flex;flex-wrap:wrap;gap:6px">' + typePills + '</div></div>' +
        (needsContent.length ? '<div class="panel"><div class="panel-h"><h2 class="warn">' + esc(l.libNeedsContent) + ' <span class="nav-count warn" style="margin-left:6px">' + needsContent.length + '</span></h2></div>' + needsContent.map(libraryRow).join('') + '</div>' : '') +
        '<div class="panel"><div class="panel-h"><h2 data-x="libList">' + esc(state.libCat === 'all' ? l.libReady : l.libRec(catLabel(state.libCat))) + '</h2></div>' +
        (ready.length ? ready.map(libraryRow).join('') : '<div class="empty">' + esc(l.noRows) + '</div>') + '</div>' : '') +
        '<div class="grid g-2" style="align-items:start">' +
        '<div class="card"><div class="listhead" style="min-height:0"><h2 data-x="addBlock">' + esc(l.addBlockTitle) + '</h2></div>' +
        '<label for="newblocktype" class="sr">' + esc(l.blockTypeLabel) + '</label><select id="newblocktype" ' + attr('change', e => { state.newBlockType = e.target.value; }) + '>' + typeOpts + '</select>' +
        '<label for="newblocktext" class="sr">' + esc(l.blockTextLabel) + '</label><textarea id="newblocktext" rows="2" style="min-height:44px;padding:10px 14px;border:1px solid var(--input);border-radius:6px;font:inherit;resize:vertical" placeholder="' + esc(l.blockTextPh) + '" ' + attr('input', e => { state.newBlockText = e.target.value; }) + '>' + esc(state.newBlockText) + '</textarea>' +
        '<div style="display:flex;flex-direction:column;gap:6px"><span class="s13 muted">' + esc(l.blockCatLabel) + '</span><div style="display:flex;flex-wrap:wrap;gap:6px">' + catPills + '</div></div>' +
        '<button class="btn" style="align-self:flex-start" ' + click(addBlock) + '>' + esc(l.saveBlock) + '</button>' +
        '<span class="small" style="color:' + (state.blockMsg ? 'var(--accent-strong)' : C.muted) + '">' + esc(state.blockMsg ? l.msg[state.blockMsg] : l.blockFormHint) + '</span></div>' +
        importCard() + '</div></section>';
    }
    // ---------- Import: suggest blocks from your own content, then review ----------
    // Text never leaves the browser: pasted, or read from a local file with
    // FileReader. Suggestions are verbatim sentences (CORE.extractBlockCandidates);
    // nothing reaches the library until a person accepts it.
    function htmlToText(html) {
      const marked = String(html).replace(/<\/(p|h[1-6]|li|div|section|article|blockquote|tr|dd|dt)>/gi, '$&\n\n').replace(/<br\s*\/?>/gi, '\n');
      const doc = new DOMParser().parseFromString(marked, 'text/html');
      doc.querySelectorAll('script, style, noscript, nav, header, footer, form').forEach(n => n.remove());
      return ((doc.querySelector('main') || doc.body || doc.documentElement).textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n');
    }
    function loadImportFile(e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result || '');
        const name = file.name.toLowerCase();
        const text = /\.html?$/.test(name) ? htmlToText(raw) : /\.(md|markdown)$/.test(name) ? CORE.textFromMarkdown(raw) : raw;
        state.importText = text.slice(0, 200000);
        state.importSource = file.name;
        suggestBlocks();
      };
      reader.readAsText(file);
    }
    function suggestBlocks() {
      const text = state.importText.trim();
      if (text.length < 40) { set({ importMsg: 'short' }); return; }
      const stamp = Date.now().toString(36);
      const cands = CORE.extractBlockCandidates(text, CATS.map(c => ({ id: c.id, keywords: c.kw })), 40)
        .map((c, i) => Object.assign({ id: 'imp' + stamp + i }, c));
      set({ importCands: cands, importSource: state.importSource || L().importPasted, importMsg: cands.length ? 'found' : 'none' });
    }
    function acceptCands(ids) {
      const take = state.importCands.filter(c => ids.indexOf(c.id) !== -1 && c.categories.length && c.text.trim().length >= 8);
      if (!take.length) { set({ importMsg: 'noCat' }); return; }
      const now = new Date().toISOString();
      const blocks = take.map((c, i) => ({ id: 'cb' + Date.now().toString(36) + i, type: c.type, text: c.text.trim().slice(0, 600), categories: c.categories.slice(), source: state.importSource, createdAt: now }));
      const left = state.importCands.filter(c => take.indexOf(c) === -1);
      set({ customBlocks: state.customBlocks.concat(blocks), importCands: left, importMsg: left.length ? 'accepted' : 'done', importAccepted: blocks.length });
    }
    function updateCand(id, patch, rerender) {
      const cands = state.importCands.map(c => c.id === id ? Object.assign({}, c, patch) : c);
      if (rerender) set({ importCands: cands }); else { state.importCands = cands; persist(); }
    }
    function importCard() {
      const l = L();
      const msg = state.importMsg === 'found' ? l.importFound(state.importCands.length)
        : state.importMsg === 'accepted' || state.importMsg === 'done' ? l.importAccepted(state.importAccepted || 0)
        : state.importMsg ? l.importMsgs[state.importMsg] : l.importHint;
      const rows = state.importCands.map((c, n) => {
        const typeOpts = TYPES.map(t => '<option value="' + t + '"' + (c.type === t ? ' selected' : '') + '>' + esc(l.types[t]) + '</option>').join('');
        const cur = c.categories[0] || '';
        const catOpts = '<option value=""' + (cur ? '' : ' selected') + '>' + esc(l.importTopicPh) + '</option>' +
          CATS.map(k => '<option value="' + k.id + '"' + (cur === k.id ? ' selected' : '') + '>' + esc(catLabel(k.id)) + '</option>').join('');
        return '<div class="cand"><div class="cand-controls">' +
          '<label for="imp-type-' + c.id + '" class="sr">' + esc(l.importTypeAria(n + 1)) + '</label><select id="imp-type-' + c.id + '" ' + attr('change', e => updateCand(c.id, { type: e.target.value }, true)) + '>' + typeOpts + '</select>' +
          '<label for="imp-cat-' + c.id + '" class="sr">' + esc(l.importTopicAria(n + 1)) + '</label><select id="imp-cat-' + c.id + '" ' + attr('change', e => updateCand(c.id, { categories: e.target.value ? [e.target.value].concat(c.categories.filter(x => x !== e.target.value)) : [] }, true)) + '>' + catOpts + '</select>' +
          '<button id="imp-ok-' + c.id + '" class="btn sm" ' + (cur ? '' : 'disabled ') + click(() => acceptCands([c.id])) + '>' + esc(l.importAccept) + '</button>' +
          '<button id="imp-no-' + c.id + '" class="btn sm plain" ' + click(() => set({ importCands: state.importCands.filter(x => x.id !== c.id), importMsg: '' })) + '>' + esc(l.importReject) + '</button></div>' +
          '<label for="imp-text-' + c.id + '" class="sr">' + esc(l.importTextAria(n + 1)) + '</label><textarea id="imp-text-' + c.id + '" rows="2" ' + attr('input', e => updateCand(c.id, { text: e.target.value }, false)) + '>' + esc(c.text) + '</textarea></div>';
      }).join('');
      const ready = state.importCands.filter(c => c.categories.length).map(c => c.id);
      return '<div class="card"><div class="listhead" style="min-height:0"><h2 data-x="import">' + esc(l.importTitle) + '</h2></div>' +
        '<label for="importtext" class="sr">' + esc(l.importTextLabel) + '</label><textarea id="importtext" rows="4" placeholder="' + esc(l.importPh) + '" ' + attr('input', e => { state.importText = e.target.value; state.importSource = ''; }) + '>' + esc(state.importText) + '</textarea>' +
        '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px">' +
        '<button class="btn" ' + click(suggestBlocks) + '>' + esc(l.importSuggest) + '</button>' +
        '<label for="import-file" class="btn plain" style="cursor:pointer">' + esc(l.importFile) + '</label>' +
        '<input id="import-file" type="file" accept=".txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html" class="sr" ' + attr('change', loadImportFile) + '></div>' +
        '<span class="small" role="status" style="color:' + (state.importMsg && state.importMsg !== 'noCat' && state.importMsg !== 'none' && state.importMsg !== 'short' ? 'var(--accent-strong)' : C.muted) + '">' + esc(msg) + '</span>' +
        (rows ? '<div class="cands"><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center"><span class="s13 muted" style="flex:1 1 200px">' + esc(l.importReview(state.importSource)) + '</span>' +
          '<button class="btn sm" ' + (ready.length ? '' : 'disabled ') + click(() => acceptCands(ready)) + '>' + esc(l.importAcceptAll(ready.length)) + '</button>' +
          '<button class="btn sm plain" ' + click(() => set({ importCands: [], importMsg: '' })) + '>' + esc(l.importDiscardAll) + '</button></div>' + rows + '</div>' : '') +
        '</div>';
    }

    function addBlock() {
      const text = state.newBlockText.trim();
      if (text.length < 8) { set({ blockMsg: 'blockShort' }); return; }
      if (!state.newBlockCats.length) { set({ blockMsg: 'noCat' }); return; }
      const b = { id: 'cb' + Date.now().toString(36), type: state.newBlockType, text: text.slice(0, 600), categories: state.newBlockCats.slice(), createdAt: new Date().toISOString() };
      set({ customBlocks: state.customBlocks.concat([b]), newBlockText: '', newBlockCats: [], blockMsg: '' });
      toast(L().ui.toastBlock);
    }

    // Demo: one worked example from question to finished article, so the
    // result is visible without connecting an assistant (data/demo_article.json).
    const EXAMPLE = mode === 'demo' && D.example && D.example.polished ? D.example : null;
    function loadExample() {
      const E = EXAMPLE; if (!E) return;
      const d = Object.assign({}, state.drafts); d[E.question] = E.blocks.slice();
      const m = Object.assign({}, state.polished); m[E.question] = E.polished[state.lang];
      const f = Object.assign({}, state.factConfirm); delete f[E.question];
      const pf = Object.assign({}, state.polishedFrom); pf[E.question] = draftKey(E.blocks);
      set({ tab: 'write', selectedQ: E.question, allBlocks: false, drafts: d, polished: m, factConfirm: f, polishedFrom: pf });
    }
    // What the assistants answer to this question today (TASKS.md I5): who
    // they name, which sources they read, so the draft closes the real gap.
    // The start of an answer: whole words, and "…" only when something was cut.
    const excerpt = (t, n) => {
      const s = String(t || '').replace(/\s+/g, ' ').trim();
      if (s.length <= n) return s;
      return s.slice(0, n).replace(/\s+\S*$/, '').replace(/[\s.,;:!?–-]+$/, '') + ' …';
    };
    function todayAnswers(q) {
      if (!RUN_ROWS.length) return '';
      const W = L().ui.today;
      const rows = ENGINES.map(e => LATEST_ROW[q.id + '|' + e.id]).filter(Boolean);
      if (!rows.length) return '';
      const item = r => {
        const e = ENGINES.find(x => x.id === r.engine);
        const m = MONITOR.detectMention(r.answer_text, BRAND_NAMES, COMPETITORS);
        const others = m.providers.filter(p => p !== '(brand)');
        const src = (r.cited_urls || []).slice(0, 5);
        const plain = CORE.textFromMarkdown ? CORE.textFromMarkdown(r.answer_text) : r.answer_text;
        return '<div class="today-item"><div class="small" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-weight:600">' + esc(e ? e.name : r.engine) + '</b>' +
          '<span class="' + (m.mentioned ? 'good' : 'warn') + '">' + esc(m.mentioned ? W.named(BRAND.short) : W.notNamed(BRAND.short)) + '</span></div>' +
          (others.length ? '<span class="s13">' + esc((m.mentioned ? W.also : W.instead)(others.join(', '))) + '</span>' : '') +
          (src.length ? '<span class="s13 muted">' + esc(W.sources(src.join(', '))) + '</span>' : '') +
          '<span class="s13 muted today-ex">' + esc(excerpt(plain, 260)) + '</span></div>';
      };
      return '<details class="panel today"><summary class="panel-h" style="cursor:pointer"><div><h2 data-x="today">' + esc(W.title) + '</h2><span class="sub">' + esc(W.sub(BRAND.short)) + '</span></div>' +
        '<span class="today-open s13 muted">' + esc(W.open(rows.length)) + ic('down', 16) + '</span></summary>' +
        '<div class="panel-b" style="display:flex;flex-direction:column;gap:12px">' + rows.map(item).join('') + '</div></details>';
    }

    // Own blocks can be edited in place, e.g. to fill in [placeholder: ...].
    const isCustomBlock = id => state.customBlocks.some(cb => cb.id === id);
    const markPlaceholders = t => esc(t).replace(/\[(placeholder|platzhalter)[^\]]*\]/gi, m => '<mark class="ph-mark">' + m + '</mark>');
    function saveBlockText(id) {
      const el = document.getElementById('eb-' + id);
      const text = el ? el.value.trim().slice(0, 700) : '';
      if (text.length < 8) return;
      set({ editBlock: null, customBlocks: state.customBlocks.map(cb => cb.id === id ? Object.assign({}, cb, { text, placeholder: MONITOR.hasPlaceholder(text) }) : cb) });
    }

    // Mark a page as live, so Impact can compare before / after (TASKS.md I14).
    function publishBox(q) {
      if (mode !== 'own' || !own) return '';
      const P = L().ui.pub;
      const done = (D.demo.pieces || []).find(p => p.date && (p.qs || []).includes(q.id));
      if (done) return '<span class="s13 good" style="display:inline-flex;align-items:center;gap:6px">' + ic('check', 13) + esc(P.done(done.date)) + ' · <button class="link s13" ' + click(() => set({ tab: 'impact' })) + '>' + esc(P.see) + '</button></span>';
      if (state.pubFor !== q.id) return '<button class="btn sm" ' + click(() => set({ pubFor: q.id })) + '>' + esc(P.mark) + '</button>';
      const today = new Date().toISOString().slice(0, 10);
      return '<span class="pub-form"><label for="pub-url" class="sr">' + esc(P.url) + '</label><input id="pub-url" type="url" placeholder="' + esc(P.urlPh) + '">' +
        '<label for="pub-date" class="sr">' + esc(P.date) + '</label><input id="pub-date" type="date" value="' + today + '" max="' + today + '">' +
        '<button class="btn sm" ' + click(() => markPublished(q)) + '>' + esc(P.save) + '</button><button class="btn sm plain" ' + click(() => set({ pubFor: null })) + '>' + esc(L().ui.cancel) + '</button></span>';
    }
    function markPublished(q) {
      const date = (document.getElementById('pub-date') || {}).value || new Date().toISOString().slice(0, 10);
      const url = String((document.getElementById('pub-url') || {}).value || '').trim().slice(0, 300);
      const list = (own.demo.pieces || []).slice();
      const mark = String.fromCharCode(65 + (list.length % 26));
      list.push({ mark, date, url, type: 'page', de: q.text, en: q.text, qs: [q.id] });
      own.demo = Object.assign({}, own.demo, { pieces: list });
      saveOwn(own);
      set({ pubFor: null });  // D is own, so the new page shows without a reboot (which would leave the draft)
      toast(L().ui.pub.toast);
    }

    // One request: a first draft as citable blocks, straight into the studio.
    async function aiDraft(q) {
      const id = ['gemini', 'claude', 'gpt'].find(x => KEYS[x]);
      if (!id) { openSetup(); return; }
      if (DRAFT_AI.busy) return;
      Object.assign(DRAFT_AI, { busy: id, for: q.id, error: null });
      render();
      const rows = ENGINES.map(e => LATEST_ROW[q.id + '|' + e.id]).filter(Boolean);
      const comps = [...new Set(rows.reduce((a, r) => a.concat(MONITOR.detectMention(r.answer_text, BRAND_NAMES, COMPETITORS).providers.filter(p => p !== '(brand)')), []))];
      const srcs = [...new Set(rows.reduce((a, r) => a.concat(r.cited_urls || []), []))].filter(d => d !== BRAND.domain).slice(0, 5);
      const about = (own && own.about) || {};
      const lang = q.lang || state.lang;
      let blocks = null, err = null;
      try {
        const r = await aiCall(id, Object.assign({}, engineCfg(id), { max_tokens: 3000 }), MONITOR.draftPrompt({
          company: { name: BRAND.short || BRAND.name, website: about.website || BRAND.domain || '', offer: about.offer || '', where: about.where || BRAND.city || '' },
          question: q.text, persona: q.persona ? personaName(q.persona) : '', lang, today: { competitors: comps, sources: srcs.slice(0, 3), searches: MONITOR.questionSearches(RUN_ROWS, q.id, 5) } }), KEYS[id]);
        blocks = MONITOR.parseDraftBlocks(r.answer_text);
      } catch (e) { err = e; }
      DRAFT_AI.busy = null;
      if (!blocks) { DRAFT_AI.error = err ? runErrorText(id, err) : L().ui.aiDraft.failed; render(); return; }
      const now = new Date().toISOString();
      const src = L().ui.aiDraft.source(engineName(id));
      const made = blocks.map((b, i) => ({ id: 'cb' + Date.now().toString(36) + i, type: b.type, text: b.text, categories: (q.tags || []).slice(0, 2), source: src, createdAt: now, placeholder: MONITOR.hasPlaceholder(b.text) }));
      const d = Object.assign({}, state.drafts); d[q.id] = made.map(b => b.id);
      set({ customBlocks: state.customBlocks.concat(made), drafts: d });
      toast(L().ui.aiDraft.done(made.length, made.filter(b => b.placeholder).length));
    }
    function aiDraftCard(q) {
      if (mode !== 'own') return '';
      const A = L().ui.aiDraft;
      const id = ['gemini', 'claude', 'gpt'].find(x => KEYS[x]);
      const busy = DRAFT_AI.busy && DRAFT_AI.for === q.id;
      return '<div class="panel ai-draft"><div class="panel-b" style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">' +
        (busy ? '<span class="spinner" aria-hidden="true"></span><div style="flex:1 1 300px"><b>' + esc(A.busy(engineName(DRAFT_AI.busy))) + '</b><span class="s13 muted" style="display:block">' + esc(A.busyText) + '</span></div>'
          : '<div style="flex:1 1 300px;display:flex;flex-direction:column;gap:2px"><b>' + esc(A.title) + '</b><span class="s13 muted">' + esc(id ? A.text(engineName(id)) : A.noKey) + '</span>' +
            (DRAFT_AI.error && DRAFT_AI.for === q.id ? '<span class="s13 warn">' + esc(DRAFT_AI.error) + '</span>' : '') + '</div>' +
            (id ? '<button class="btn" ' + click(() => aiDraft(q)) + '>' + ic('write', 15) + esc(A.btn) + '</button>' : '<button class="btn plain" ' + click(openSetup) + '>' + esc(A.connect) + '</button>')) +
        '</div></div>';
    }

    // ---------- Write: tick blocks, get a text ----------
    // One screen: the question on top, blocks to tick on the left, the text
    // on the right. The ticked blocks are the only facts the text may use.
    const draftKey = ids => ids.slice().sort().join(',');
    function writeQuestions(ctx, sel) {
      const gaps = ctx.gapQs;
      const list = gaps.concat(allQ().filter(q => isActive(q) && gaps.indexOf(q) === -1));
      return list.indexOf(sel) === -1 ? [sel].concat(list) : list;
    }
    // Before the first tick: one fitting block per type, best fit first, at least 3.
    function defaultPick(ranked) {
      const fit = ranked.filter(o => o.r > 0), pick = [], types = {};
      fit.forEach(o => { if (pick.length < 6 && !types[o.b.type]) { types[o.b.type] = 1; pick.push(o.b.id); } });
      fit.forEach(o => { if (pick.length < 3 && pick.indexOf(o.b.id) === -1) pick.push(o.b.id); });
      return pick;
    }
    function viewWrite(ctx) {
      const l = L(), W = l.ui.w;
      const sel = allQ().find(q => q.id === state.selectedQ) || ctx.gapQs[0] || QUESTIONS[0];
      if (state.selectedQ !== sel.id) state.selectedQ = sel.id;
      const blocksNow = allBlocksList();
      // Relevance is BM25 (app/core.js) against the question's wording; both
      // languages of a block count, so a German question finds English blocks.
      const relevanceMap = {};
      CORE.rankByRelevance(sel.text, blocksNow.map(b => ({ id: b.id, text: b.en + ' ' + b.de }))).forEach(r => { relevanceMap[r.id] = r.relevance; });
      const rel = b => relevanceMap[b.id] || 0;
      const ranked = blocksNow.map(b => ({ b, r: rel(b) })).sort((x, y) => y.r - x.r);
      const ids = state.drafts[sel.id] || defaultPick(ranked);
      const picked = ranked.filter(o => ids.indexOf(o.b.id) !== -1).map(o => o.b);
      // Lead with a statement or definition, as the score and the article expect.
      const lead = picked.filter(b => b.type === 'statement' || b.type === 'definition');
      const draftBlocks = lead.concat(picked.filter(b => lead.indexOf(b) === -1));
      const n = draftBlocks.length;
      const toggle = id => { const now = ids.slice(); const i = now.indexOf(id); if (i === -1) now.push(id); else now.splice(i, 1); setDraft(now); };

      const sc = scoreDraft(draftBlocks, rel);
      const scoreColor = n === 0 ? C.faint : sc.score >= 70 ? C.accent : sc.score >= 40 ? C.amber : C.warn;
      const phOpen = draftBlocks.some(b => b.placeholder);
      const verdict = n === 0 ? l.verdict.empty : sc.score >= 70 ? (phOpen ? l.verdict.fill : l.verdict.good) : sc.score >= 40 ? l.verdict.mid : l.verdict.low;
      const crit = l.crit.map((c, i) => '<div class="crit"><span style="color:' + (sc.met[i] ? C.accent : C.faint) + '">' + (sc.met[i] ? '✓' : '○') + '</span><div><span style="color:' + (sc.met[i] ? C.fg : C.muted) + '">' + esc(c[0]) + '</span>' +
        (!sc.met[i] && n > 0 ? '<span class="small muted">' + esc(c[1].replace('{p}', Math.round(sc.avgRel * 100))) + '</span>' : '') + '</div></div>').join('');
      const score = '<details class="wscore" data-x="geoScore"><summary>' + CH.ring(n === 0 ? null : sc.score, { size: 44, stroke: 5, color: scoreColor, unit: '', label: l.ui.scoreRing + ' ' + sc.score + '/100' }) +
        '<span><b style="color:' + scoreColor + '">' + esc(verdict) + '</b><span class="s13 muted" style="display:block">' + esc(W.scoreSub) + '</span></span></summary><div class="wscore-b">' + crit + '</div></details>';

      const shown = ranked.filter(o => state.allBlocks || o.r > 0 || ids.indexOf(o.b.id) !== -1);
      const list = shown.map(o => {
        const b = o.b, on = ids.indexOf(b.id) !== -1, cid = 'wb-' + b.id;
        if (state.editBlock === b.id) return '<div class="wblock on"><label for="eb-' + esc(b.id) + '" class="sr">' + esc(l.ui.editBlock) + '</label><textarea id="eb-' + esc(b.id) + '" class="eb-text" rows="4" maxlength="700">' + esc(blockText(b)) + '</textarea>' +
          '<span style="display:flex;gap:6px"><button class="btn sm" ' + click(() => saveBlockText(b.id)) + '>' + esc(l.ui.saveBlock) + '</button><button class="btn sm plain" ' + click(() => set({ editBlock: null })) + '>' + esc(l.ui.cancel) + '</button></span></div>';
        return '<div class="wblock' + (on ? ' on' : '') + '"><input type="checkbox" id="' + esc(cid) + '"' + (on ? ' checked' : '') + ' ' + attr('change', () => toggle(b.id)) + '>' +
          '<label for="' + esc(cid) + '"><span class="small" style="display:flex;justify-content:space-between;gap:8px"><span class="mono" style="color:' + TYPE_FG[b.type] + '" data-x="type.' + b.type + '">' + esc(l.types[b.type]) + '</span><span class="muted" data-x="fit">' + esc(o.r > 0 ? l.rel(Math.round(o.r * 100)) : l.relLow) + '</span></span>' +
          '<span class="s14">' + (b.placeholder ? markPlaceholders(blockText(b)) : esc(blockText(b))) + '</span></label>' +
          (isCustomBlock(b.id) ? '<button class="icon" aria-label="' + esc(l.ui.editBlock) + '" data-tt="' + esc(l.ui.editBlock) + '" ' + click(() => set({ editBlock: b.id })) + '>' + ic('write', 13) + '</button>' : '') + '</div>';
      }).join('');

      const left = '<div class="wcol"><div class="wcol-h"><h2 data-x="wpick">' + esc(W.pick) + '</h2><span class="s13 muted">' + esc(W.picked(n)) + '</span></div>' + score +
        (mode === 'own' && !ranked.some(o => o.r > 0) ? aiDraftCard(sel) : '') +
        '<div class="wlist">' + (list || '<p class="s13 muted">' + esc(W.noFit) + '</p>') + '</div>' +
        '<div style="display:flex;gap:14px;flex-wrap:wrap"><button class="link s13" ' + click(() => set({ allBlocks: !state.allBlocks })) + '>' + esc(state.allBlocks ? l.onlyMatching : l.showAll) + '</button>' +
        '<button class="link s13" ' + click(() => set({ tab: 'library' })) + '>' + esc(W.addBlock) + '</button></div></div>';

      const opts = writeQuestions(ctx, sel).map(q => '<option value="' + esc(q.id) + '"' + (q.id === sel.id ? ' selected' : '') + '>' + esc(qShown(q) + (isGap(q) ? ' · ' + l.missingShort(absentCount(q), answeredCount(q)) : '')) + '</option>').join('');
      const statusLine = ENGINES.map(e => e.name + ' ' + l.dot[status(sel, e.id).k]).join(' · ');
      return '<section class="wpage"><div class="head"><label for="wq" class="s13 muted">' + esc(W.question) + '</label>' +
        '<select id="wq" class="wq" ' + attr('change', e => set({ selectedQ: e.target.value, editBlock: null, noteOpen: null })) + '>' + opts + '</select>' +
        '<span class="s13 muted" data-x="status">' + esc(statusLine) + '</span></div>' + todayAnswers(sel) +
        '<div class="wgrid">' + left + writeText(sel, draftBlocks, ids) + '</div></section>';
    }
    // Right side: one button writes the text; then read, fix, check, copy.
    function writeText(sel, draftBlocks, ids) {
      const l = L(), W = l.ui.w, P = l.ui.polish;
      const n = draftBlocks.length;
      const items = draftItems(draftBlocks);
      const composed = n ? CORE.composeArticle(items, sel.text, state.lang) : '';
      const polished = (state.polished[sel.id] || '').trim();
      const editing = !!state.polishEdit[sel.id];
      const eng = polishEngine();
      const busy = POLISH_AI.busy && POLISH_AI.for === sel.id;
      const from = state.polishedFrom[sel.id];
      const stale = polished && from && from !== draftKey(ids);
      const setEdit = on => { const m = Object.assign({}, state.polishEdit); if (on) m[sel.id] = true; else delete m[sel.id]; set({ polishEdit: m, noteOpen: null }); };
      const isExample = EXAMPLE && sel.id === EXAMPLE.question && polished && polished === EXAMPLE.polished[state.lang].trim();

      let bar;
      if (busy) bar = '<div class="check-h"><span class="spinner" aria-hidden="true"></span><span class="s14">' + esc(P.busy(engineName(POLISH_AI.busy))) + '</span></div>';
      else {
        const main = eng ? '<button class="btn"' + (n ? '' : ' disabled') + ' ' + click(() => polishArticle(sel, composed, ids)) + '>' + ic('write', 15) + esc(polished ? P.again(engineName(eng)) : P.btn(engineName(eng))) + '</button>'
          : EXAMPLE && !polished ? '<button class="btn" ' + click(loadExample) + '>' + esc(l.ui.example.btn) + '</button><button class="btn plain" ' + click(openSetup) + '>' + esc(W.connect) + '</button>'
            : '<button class="btn" ' + click(openSetup) + '>' + esc(W.connect) + '</button>';
        bar = (n || polished ? '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">' + main +
          (n ? '<button class="btn plain" ' + click(() => copyToClipboard(CORE.buildPolishPrompt(composed, state.lang), 'prompt')) + ' data-x="prompt">' + esc(state.copied === 'prompt' ? l.copied : l.artCopyPrompt) + '</button>' : '') + '</div>' : '') +
          '<p class="s13 muted" style="margin:0">' + esc(!n ? W.none : eng ? P.sub(engineName(eng)) : EXAMPLE && !polished ? l.ui.example.text(EXAMPLE.blocks.length) : W.noKey) + '</p>';
      }
      const err = POLISH_AI.error && POLISH_AI.for === sel.id ? '<p class="s13 warn" style="margin:0">' + esc(POLISH_AI.error) + '</p>' : '';

      let body;
      if (editing) body = '<label for="polished-' + esc(sel.id) + '" class="s13" style="font-weight:500">' + esc(l.artPasteLabel) + '</label>' +
        '<textarea id="polished-' + esc(sel.id) + '" rows="18" placeholder="' + esc(l.artPastePh) + '" ' + attr('input', e => {
          const m = Object.assign({}, state.polished); m[sel.id] = e.target.value; const f = Object.assign({}, state.factConfirm); delete f[sel.id];
          state.polished = m; state.factConfirm = f; persist();
        }) + '>' + esc(state.polished[sel.id] || '') + '</textarea>' +
        '<div><button class="btn sm" ' + click(() => setEdit(false)) + '>' + esc(P.read) + '</button></div>';
      else if (polished) {
        const html = CORE.mdToHtml(polished), claims = claimsFor(sel.id, polished);
        body = (stale ? '<p class="s13 warn" role="status" style="margin:0">' + esc(W.stale) + '</p>' : '') +
          (isExample ? '<p class="s13 muted" style="margin:0">' + esc(l.ui.example.note(EXAMPLE.date)) + '</p>' : '') +
          placeholderHint(html) + '<div class="preview art-read">' + markNotes(html, sel.id, claims) + '</div>' + noteBox(sel.id, html, claims) +
          '<div style="display:flex;gap:14px;flex-wrap:wrap"><button class="link s13" ' + click(() => setEdit(true)) + '>' + esc(P.edit) + '</button>' +
          '<button class="link s13" ' + click(() => { const m = Object.assign({}, state.polished); delete m[sel.id]; set({ polished: m }); }) + '>' + esc(l.artClear) + '</button></div>';
      } else body = n ? '<span class="s13 muted">' + esc(W.preview) + '</span><div class="preview">' + markPlaceholdersHtml(CORE.mdToHtml(composed)) + '</div>' +
          (!eng ? '<div><button class="link s13" ' + click(() => setEdit(true)) + '>' + esc(W.paste) + '</button></div>' : '') : '';

      return '<div class="wcol wtext"><div class="wcol-h"><h2 data-x="wtext">' + esc(W.text) + '</h2></div>' + bar + err + body +
        (polished && !editing ? checksPanel(sel, composed, polished, items) : '') + '</div>';
    }
    // Under a written text: does it keep to the blocks, and is it easy to quote?
    function checksPanel(sel, composed, polished, items) {
      const l = L();
      const facts = CORE.checkFacts(composed, polished, BRAND_NAMES.concat(COMPETITORS), [String(new Date().getFullYear())]);
      const dropped = CORE.blockCoverage(items, polished).filter(c => c.dropped);
      const clean = facts.ok && !dropped.length;
      const confirmed = !!state.factConfirm[sel.id];
      const flag = (label, list, fmt) => list.length ? '<div class="flags"><span class="s13" style="font-weight:500">' + esc(label) + '</span><ul>' + list.map(x => '<li>' + fmt(x) + '</li>').join('') + '</ul></div>' : '';
      const kind = x => esc(l.artKinds[x.kind] + ': ') + '<span class="mono">' + esc(x.value) + '</span>';
      const quot = CORE.citabilityChecks(polished, state.lang);
      const checks = quot.map(c => '<div class="crit"><span style="color:' + (c.ok ? C.accent : C.warn) + '">' + (c.ok ? '✓' : '!') + '</span><div><span>' + esc(l.artChecks[c.id]) + '</span>' +
        (c.items && c.items.length ? '<span class="small muted">' + esc(c.items.slice(0, 2).map(t => t.length > 90 ? t.slice(0, 90) + '…' : t).join(' / ')) + '</span>' : '') + '</div></div>').join('');
      const factBlock = clean ? '<p class="s14" style="margin:0;color:' + C.accent + '">✓ ' + esc(l.artFactsOk) + '</p>'
        : '<div role="status" class="factwarn"><span class="s14" style="font-weight:500;color:' + C.warn + '">' + esc(l.artFactsBad) + '</span>' +
          flag(l.artMissing, facts.missing, kind) + flag(l.artAdded, facts.added, kind) +
          flag(l.artDropped, dropped, x => esc(x.text.length > 120 ? x.text.slice(0, 120) + '…' : x.text)) +
          '<label class="s14" style="display:flex;gap:8px;align-items:center;min-height:44px;cursor:pointer"><input type="checkbox" id="factconfirm-' + esc(sel.id) + '"' + (confirmed ? ' checked' : '') + ' ' +
          attr('change', () => { const m = Object.assign({}, state.factConfirm); m[sel.id] = !confirmed; set({ factConfirm: m }); }) + '><span>' + esc(l.artConfirm) + '</span></label></div>';
      const canExport = clean || confirmed;
      return '<div class="wchecks"><h3 data-x="factCheck">' + esc(l.ui.w.checks) + '</h3>' + factBlock + claimBlock(sel, composed, polished) +
        '<details><summary class="s13">' + esc(l.ui.w.quotable(quot.filter(c => c.ok).length, quot.length)) + '</summary><div style="display:flex;flex-direction:column;gap:10px;padding-top:10px">' + checks + '</div></details>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn sm" ' + (canExport ? '' : 'disabled ') + click(() => copyToClipboard(polished, 'artmd')) + '>' + esc(state.copied === 'artmd' ? l.copied : l.artCopyMd) + '</button>' +
        '<button class="btn sm plain" ' + (canExport ? '' : 'disabled ') + click(() => copyToClipboard(CORE.articleToHtml(polished, state.lang), 'arthtml')) + '>' + esc(state.copied === 'arthtml' ? l.copied : l.artCopyHtml) + '</button>' +
        publishBox(sel) + '</div></div>';
    }

    // ---------- Blocks -> readable article (compose, polish elsewhere, check) ----------
    // Step 2 in the app: the connected assistant writes the article from the
    // composed blocks (Claude first, it writes the best prose of the three).
    // The answer lands in the same field as a pasted rewrite, so step 3's fact
    // check runs on it unchanged.
    const polishEngine = () => ['claude', 'gpt', 'gemini'].find(x => KEYS[x]) || null;
    // Writing gets Claude's strongest model: in a test on 2026-12-04 the
    // monitoring model still invented small claims about the company and
    // ignored "no FAQ section"; Opus with thinking kept to the material.
    // Thinking is always on for Opus 5.5, so it needs room for it.
    const WRITE_CFG = { claude: { model: 'claude-opus-5-5', thinking: 'adaptive', max_tokens: 16000 } };
    async function polishArticle(sel, composed, ids) {
      const id = polishEngine();
      if (!id || POLISH_AI.busy) return;
      const token = ++POLISH_AI.token;
      Object.assign(POLISH_AI, { busy: id, for: sel.id, error: null });
      render();
      let text = '', err = null;
      try {
        const r = await aiCall(id, Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false, max_tokens: 3000 }, WRITE_CFG[id] || {}), CORE.buildPolishPrompt(composed, state.lang), KEYS[id], { timeoutMs: 240000 });
        text = CORE.cleanPolished(r.answer_text);
      } catch (e) { err = e; }
      if (token !== POLISH_AI.token) return;
      POLISH_AI.busy = null;
      if (!text.trim() || text.trim().length < 80) { POLISH_AI.error = err ? runErrorText(id, err) : L().ui.polish.failed; render(); return; }
      const m = Object.assign({}, state.polished); m[sel.id] = text;
      const f = Object.assign({}, state.factConfirm); delete f[sel.id];
      const pf = Object.assign({}, state.polishedFrom); pf[sel.id] = draftKey(ids || []);
      const pe = Object.assign({}, state.polishEdit); delete pe[sel.id];
      set({ polished: m, factConfirm: f, polishedFrom: pf, polishEdit: pe });
      checkClaims(sel.id, composed, text);
    }
    // Second look at a written article: sentences about the company that the
    // blocks don't back (CORE.buildClaimPrompt). The cheaper monitoring model
    // is enough here; a hint to read again, it doesn't block the export.
    // Gemini first: free on its free tier, and this is a hint, not the writing itself.
    const claimEngine = () => ['gemini', 'claude', 'gpt'].find(x => KEYS[x]) || null;
    async function checkClaims(qid, composed, text) {
      const id = claimEngine();
      if (!id || !text.trim()) return;
      const token = ++CLAIM_AI.token;
      Object.assign(CLAIM_AI, { busy: id, for: qid, error: null });
      render();
      let list = null, err = null;
      try {
        const r = await aiCall(id, Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false, max_tokens: 2000 }), CORE.buildClaimPrompt(composed, text, BRAND.name || BRAND.short), KEYS[id]);
        list = CORE.parseClaims(r.answer_text, text);
      } catch (e) { err = e; }
      if (token !== CLAIM_AI.token) return;
      CLAIM_AI.busy = null;
      if (!list) { CLAIM_AI.error = err ? runErrorText(id, err) : L().ui.claims.failed; render(); return; }
      const c = Object.assign({}, state.claims); c[qid] = { text, list, engine: id };
      set({ claims: c });
    }
    // Claims found for exactly this text (an edit makes them stale).
    const claimsFor = (qid, text) => { const c = state.claims[qid]; return c && c.text.trim() === String(text || '').trim() ? c.list : null; };
    const markClaimsHtml = (html, list) => (list || []).reduce((h, c) => { const e = esc(c.sentence); return h.indexOf(e) === -1 ? h : h.split(e).join('<mark class="claim-mark" data-tt="' + esc(c.why) + '">' + e + '</mark>'); }, html);
    // [Placeholders] stand out in the previews: they must be filled before publishing.
    const markPlaceholdersHtml = html => html.replace(/\[[^\]\n<>]{2,160}\]/g, m => '<mark class="ph-mark">' + m + '</mark>');
    // In the article view the marks are clickable: they open a note with the choices (noteOpen = 'ph:2' or 'claim:0').
    const PH_RE = /\[[^\]\n<>]{2,160}\]/g;
    const markNotes = (html, qid, list) => {
      let i = 0;
      const open = key => 'tabindex="0" role="button" aria-expanded="' + (state.noteOpen && state.noteOpen.id === qid && state.noteOpen.key === key ? 'true' : 'false') + '" ' + click(() => set({ noteOpen: state.noteOpen && state.noteOpen.id === qid && state.noteOpen.key === key ? null : { id: qid, key } })) + ' ' + attr('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.click(); } });
      const withPh = html.replace(PH_RE, m => { const k = 'ph:' + i++; return '<mark class="ph-mark note-mark" ' + open(k) + '>' + m + '</mark>'; });
      let j = 0;
      return (list || []).reduce((h, c) => { const e = esc(c.sentence); return h.indexOf(e) === -1 ? h : h.split(e).join('<mark class="claim-mark note-mark" ' + open('claim:' + j++) + '>' + e + '</mark>'); }, withPh);
    };
    const placeholderCount = html => (html.match(PH_RE) || []).length;
    // Always-visible line above an article: how many placeholders are open and what to do with them.
    function placeholderHint(html) {
      const N = L().ui.note; const n = placeholderCount(html);
      return n ? '<p class="note-hint s13" role="status"><strong>' + esc(N.open(n)) + '</strong> ' + esc(N.how) + '</p>'
        : '<p class="note-hint ok s13" role="status">✓ ' + esc(N.none) + '</p>';
    }
    // The note under the article for the clicked placeholder or flagged statement.
    function noteBox(qid, html, list) {
      const o = state.noteOpen; if (!o || o.id !== qid) return '';
      const N = L().ui.note; const isPh = o.key.indexOf('ph:') === 0; const idx = +o.key.split(':')[1];
      let text = '';
      if (isPh) text = (html.match(PH_RE) || [])[idx]; else { const c = (list || [])[idx]; text = c && c.sentence + (c.why ? ' (' + c.why + ')' : ''); }
      if (!text) return '';
      return '<div class="note-box" role="region" aria-label="' + esc(isPh ? N.phTitle : N.flagTitle) + '"><strong class="s14">' + esc(isPh ? N.phTitle : N.flagTitle) + '</strong>' +
        '<span class="s13 mono" style="display:block;margin-top:4px">' + esc(text) + '</span><ul class="s13">' + (isPh ? N.phChoices : N.flagChoices).map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' +
        '<div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn sm" ' + click(() => { const m = Object.assign({}, state.polishEdit); m[qid] = true; set({ polishEdit: m, noteOpen: null }); }) + '>' + esc(N.edit) + '</button>' +
        '<button class="btn sm plain" ' + click(() => set({ noteOpen: null })) + '>' + esc(N.keep) + '</button></div></div>';
    };
    function claimBlock(sel, composed, polished) {
      const X = L().ui.claims; const list = claimsFor(sel.id, polished);
      if (CLAIM_AI.busy && CLAIM_AI.for === sel.id) return '<div class="check-h"><span class="spinner" aria-hidden="true"></span><span class="s14">' + esc(X.busy(engineName(CLAIM_AI.busy))) + '</span></div>';
      const run = claimEngine() ? '<button class="btn sm plain" style="align-self:flex-start" ' + click(() => checkClaims(sel.id, composed, polished)) + '>' + esc(list ? X.again : X.btn(engineName(claimEngine()))) + '</button>' : '';
      const err = CLAIM_AI.error && CLAIM_AI.for === sel.id ? '<p class="s13 warn" style="margin:0">' + esc(CLAIM_AI.error) + '</p>' : '';
      if (!list) return '<div class="claims"><p class="s13 muted" style="margin:0">' + esc(claimEngine() ? X.intro : X.noKey) + '</p>' + err + run + '</div>';
      if (!list.length) return '<div class="claims"><p class="s14" style="margin:0;color:' + C.accent + '">✓ ' + esc(X.ok(BRAND.short || BRAND.name)) + '</p>' + run + '</div>';
      return '<div class="claims factwarn"><span class="s14" style="font-weight:500;color:' + C.amber + '">' + esc(X.found(list.length)) + '</span>' +
        '<ul>' + list.map(c => '<li><span>' + esc(c.sentence) + '</span><span class="small muted" style="display:block">' + esc(c.why) + '</span></li>').join('') + '</ul>' +
        '<span class="s13 muted">' + esc(X.hint) + '</span>' + run + '</div>';
    }
    function draftItems(blocks) { return blocks.map(b => ({ type: b.type, text: blockText(b) })); }
    function copyToClipboard(text, kind) {
      const done = () => { set({ copied: kind }); toast(L().ui.toastCopied); setTimeout(() => set({ copied: null }), 1500); };
      try { navigator.clipboard.writeText(text).then(done, () => {}); } catch (e) { /* clipboard unavailable */ }
    }

    // ---------- Focus preservation (see render) ----------
    const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';
    const focusLabel = el => (el.getAttribute('aria-label') || el.textContent || '').trim();
    function captureFocus() {
      const el = document.activeElement;
      if (!el || el === document.body || !root.contains(el) || el.classList.contains('skip')) return null;
      const all = Array.from(root.querySelectorAll(FOCUSABLE));
      return { id: el.id, caret: el.id ? el.selectionStart : null, label: focusLabel(el), index: all.indexOf(el) };
    }
    function restoreFocus(k) {
      if (!k) return;
      // Disabled controls can't take focus, so they're never a target.
      let el = k.id ? document.getElementById(k.id) : null;
      if (el && el.disabled) el = null;
      // Never the skip link: it is only meant for a deliberate first Tab press.
      const all = Array.from(root.querySelectorAll(FOCUSABLE)).filter(x => !x.disabled && !x.classList.contains('skip'));
      if (!el && k.label) {
        const same = all.filter(x => focusLabel(x) === k.label);
        el = same.length === 1 ? same[0] : same.find(x => all.indexOf(x) === k.index) || same[0];
      }
      if (!el && k.index >= 0) el = all[Math.min(k.index, all.length - 1)];
      if (!el) return;
      el.focus({ preventScroll: true });
      if (typeof k.caret === 'number' && el.setSelectionRange) { try { el.setSelectionRange(k.caret, k.caret); } catch (e) { /* not a text input */ } }
    }

    // Every view gets exactly one <h1> for screen-reader navigation; views
    // whose visible design has no page title get a visually hidden one.
    const withH1 = (html, title) => html.indexOf('<h1') === -1 ? '<h1 class="sr">' + esc(title) + '</h1>' + html : html;

    // ---------- Checking: ask the assistants from this browser ----------
    const engineCfg = engineCfgOf;
    const engineName = id => (ENGINES.find(e => e.id === id) || { name: id }).name;
    const connected = () => ENGINES.filter(e => KEYS[e.id]);
    const ownCompetitors = () => (own && (own.competitors || (own.demo && own.demo.competitors))) || [];
    // Every competitor the answers are searched for: the company's and each product's.
    const allCompetitors = () => competitorsOf(own);
    const money = v => v.toLocaleString(state.lang === 'de' ? 'de-DE' : 'en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
    // Engines answer in parallel, ~10 s per question (measured 2026-11-23).
    const checkMinutes = n => Math.max(1, Math.ceil(n * 10 / 60));
    const checkCost = n => connected().reduce((a, e) => a + (engineCfg(e.id).usd_per_call || 0) * n, 0);

    // ---------- Radar: questions that are just starting to come up ----------
    // Data from monitoring/radar.py via the export (own brand) or the demo.
    // Tracking a candidate makes it one of your questions, so it joins the
    // run list; from then on monitoring shows whether writing for it paid off.
    const RADAR_STRONG = 70;
    const radarData = () => (D.demo && D.demo.radar && Array.isArray(D.demo.radar.candidates)) ? D.demo.radar : null;
    const radarTrackedQ = c => { const id = state.radarTracked[c.id]; return id ? allQ().find(q => q.id === id) || null : null; };
    function radarStrong() {
      const RD = radarData();
      if (!RD) return 0;
      return CORE.radarList(RD.candidates, { hidden: state.radarHidden }).list.filter(c => (c.score != null ? c.score >= RADAR_STRONG : CORE.radarHorizon(c) === 'now') && !radarTrackedQ(c)).length;
    }
    function trackRadar(c) {
      const have = radarTrackedQ(c);
      if (have) return have.id;
      const cat = c.category && CAT_BY_ID[c.category] ? c.category : DEFAULT_CAT;
      const q = { id: 'c' + Date.now().toString(36), text: String(c.query).slice(0, 300), tags: [cat], key: false, custom: true, createdAt: new Date().toISOString(), radar: c.id };
      const tracked = Object.assign({}, state.radarTracked); tracked[c.id] = q.id;
      set({ custom: state.custom.concat([q]), radarTracked: tracked });
      toast(L().ui.radar.toastTracked);
      return q.id;
    }
    function writeRadar(c) { openDraft(trackRadar(c)); }
    function hideRadar(c, hide) { const h = Object.assign({}, state.radarHidden); if (hide) h[c.id] = true; else delete h[c.id]; set({ radarHidden: h }); }

    // ---------- Website: the assistant reads the site ----------
    // Two requests with the visitor's key (Gemini first, it's free): home page
    // and robots.txt, then the most important pages. See MONITOR.siteLinksPrompt.
    const siteEngine = () => ['gemini', 'claude'].find(x => KEYS[x]) || null;
    // A better version of one checked page, written from the page itself.
    // Claude (Opus, which reads the page with web fetch) writes best; Gemini
    // reads it with URL context and is free.
    const rewriteEngine = () => ['claude', 'gemini'].find(x => KEYS[x]) || null;
    async function rewritePage(g) {
      const id = rewriteEngine();
      if (!id || REWRITE_AI.busy) return;
      const token = ++REWRITE_AI.token;
      Object.assign(REWRITE_AI, { busy: id, for: g.url, error: null });
      set({ rewriteOpen: g.url });
      const c = { name: own.brand.name };
      let text = '', err = null;
      try {
        // Basic web fetch with a cap: the newer fetch tool read 38,000-65,000 tokens for one page (2026-12-05).
        const cfg = Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false, max_tokens: 4000, fetch_pages: 1, fetch_basic: true, fetch_max_tokens: 10000 }, WRITE_CFG[id] || {});
        const r = await aiCall(id, cfg, MONITOR.pageRewritePrompt(c, g.url, g.missing, state.lang), KEYS[id], { timeoutMs: 240000 });
        text = /^\s*NO_TEXT/.test(r.answer_text || '') ? '' : CORE.cleanPolished(r.answer_text);
      } catch (e) { err = e; }
      if (token !== REWRITE_AI.token) return;
      REWRITE_AI.busy = null;
      if (!text.trim() || text.trim().length < 120) { REWRITE_AI.error = err ? runErrorText(id, err) : L().ui.rewrite.failed; render(); return; }
      const m = Object.assign({}, state.rewrites); m[g.url] = { text, lang: state.lang, date: new Date().toISOString().slice(0, 10), engine: id };
      set({ rewrites: m });
      checkRewriteClaims(g.url);
    }
    // The statement check for a rewrite: the assistant fetches the original page
    // itself (basic web fetch, capped: about 1.5 cents with Claude in a test on
    // 2026-12-05; the newer fetch tool read 38,000+ tokens) or Gemini reads it free.
    const REWRITE_CLAIMS = { busy: null, error: null, token: 0 };
    async function checkRewriteClaims(url) {
      const id = ['gemini', 'claude'].find(x => KEYS[x]); const done = state.rewrites[url];
      if (!id || !done) return;
      const token = ++REWRITE_CLAIMS.token;
      Object.assign(REWRITE_CLAIMS, { busy: url, error: null });
      render();
      let list = null, err = null;
      try {
        const cfg = Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false, max_tokens: 2000, fetch_pages: 1, fetch_max_tokens: 8000, fetch_basic: true });
        const r = await aiCall(id, cfg, CORE.buildClaimPrompt('', done.text, own.brand.name, url), KEYS[id]);
        list = /^\s*NO_PAGE/.test(r.answer_text || '') ? null : CORE.parseClaims(r.answer_text, done.text);
      } catch (e) { err = e; }
      if (token !== REWRITE_CLAIMS.token) return;
      REWRITE_CLAIMS.busy = null;
      if (!list) { REWRITE_CLAIMS.error = err ? runErrorText(id, err) : L().ui.claims.failed; render(); return; }
      const m = Object.assign({}, state.rewrites); m[url] = Object.assign({}, m[url], { claims: list }); set({ rewrites: m });
    }
    function rewriteClaims(url, done) {
      const X = L().ui.claims;
      if (REWRITE_CLAIMS.busy === url) return '<div class="check-h"><span class="spinner" aria-hidden="true"></span><span class="s13">' + esc(X.busyPage) + '</span></div>';
      const again = ['gemini', 'claude'].find(x => KEYS[x]) ? '<button class="btn sm plain" style="align-self:flex-start" ' + click(() => checkRewriteClaims(url)) + '>' + esc(done.claims ? X.again : X.btnPage) + '</button>' : '';
      const err = REWRITE_CLAIMS.error && !done.claims ? '<p class="s13 warn" style="margin:0">' + esc(REWRITE_CLAIMS.error) + '</p>' : '';
      if (!done.claims) return '<div class="claims">' + err + again + '</div>';
      if (!done.claims.length) return '<div class="claims"><p class="s14" style="margin:0;color:' + C.accent + '">✓ ' + esc(X.okPage(own.brand.short || own.brand.name)) + '</p></div>';
      return '<div class="claims factwarn"><span class="s14" style="font-weight:500;color:' + C.amber + '">' + esc(X.foundPage(done.claims.length)) + '</span>' +
        '<ul>' + done.claims.map(c => '<li><span>' + esc(c.sentence) + '</span><span class="small muted" style="display:block">' + esc(c.why) + '</span></li>').join('') + '</ul>' + again + '</div>';
    }
    function rewritePanel(g) {
      const X = L().ui.rewrite; const done = state.rewrites[g.url];
      const busy = REWRITE_AI.busy && REWRITE_AI.for === g.url;
      if (state.rewriteOpen !== g.url && !busy) return '';
      const close = click(() => set({ rewriteOpen: null }));
      return '<div class="rewrite">' +
        (busy ? '<div class="check-h"><span class="spinner" aria-hidden="true"></span><span class="s14">' + esc(X.busy(engineName(REWRITE_AI.busy))) + '</span></div>'
          : REWRITE_AI.error && REWRITE_AI.for === g.url && !done ? '<p class="s13 warn" style="margin:0">' + esc(REWRITE_AI.error) + '</p>'
            : done ? '<p class="s13 muted" style="margin:0">' + esc(X.note(engineName(done.engine), done.date)) + '</p>' + rewriteClaims(g.url, done) + '<div class="preview art-read">' + markClaimsHtml(markPlaceholdersHtml(CORE.mdToHtml(done.text)), done.claims) + '</div>' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" ' + click(() => copyToClipboard(done.text, 'rw-md')) + '>' + esc(state.copied === 'rw-md' ? L().copied : L().artCopyMd) + '</button>' +
              '<button class="btn sm plain" ' + click(() => copyToClipboard(CORE.articleToHtml(done.text, done.lang), 'rw-html')) + '>' + esc(state.copied === 'rw-html' ? L().copied : L().artCopyHtml) + '</button>' +
              (rewriteEngine() ? '<button class="btn sm plain" ' + click(() => rewritePage(g)) + '>' + esc(X.again) + '</button>' : '') + '</div>' : '') +
        (busy ? '' : '<button class="link s13" style="align-self:flex-start" ' + close + '>' + esc(X.close) + '</button>') + '</div>';
    }
    const ownWebsite = () => own ? ((own.about && own.about.website) || own.brand.domain || '') : '';
    async function checkSite() {
      if (mode !== 'own' || SITE_CHECK.busy || !ownWebsite()) return;
      const id = siteEngine();
      if (!id) { openSetup(); return; }
      const W = L().ui.site;
      const token = ++SITE_CHECK.token;
      Object.assign(SITE_CHECK, { busy: id, step: 1, error: null });
      render();
      const about = own.about || {};
      const c = { name: own.brand.name, website: ownWebsite(), offer: about.offer || CATS.map(x => catLabel(x.id)).join(', ') };
      const cfg = Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false });
      let links = null, pages = null, err = null;
      try {
        // Basic web fetch with a cap per page (see rewritePage): a fraction of the tokens.
        const r1 = await aiCall(id, Object.assign({}, cfg, { fetch_pages: 5, max_tokens: 1500, fetch_basic: true, fetch_max_tokens: 6000 }), MONITOR.siteLinksPrompt(c), KEYS[id]);
        links = MONITOR.parseSiteLinks(r1.answer_text, c.website);
        if (links && links.homeOk && token === SITE_CHECK.token) {
          // Product pages set under Products and topics are always checked, first.
          const productPages = (own.categories || []).map(x => x.page).filter(Boolean);
          links.links = productPages.concat(links.links.filter(u => !productPages.some(pp => MONITOR.samePage(pp, u)))).slice(0, Math.max(MONITOR.SITE_PAGES, productPages.length));
          SITE_CHECK.step = 2; SITE_CHECK.pages = links.links.length; SITE_CHECK.done = 0; render();
          // Two or three pages per request: with all of them at once the
          // assistant skipped most pages (4 of 6 in a test on 2026-12-04).
          // Pages it couldn't read get one more try on their own.
          const found = []; let answered = false;
          const ask = async urls => {
            if (token !== SITE_CHECK.token) return;
            try {
              const r = await aiCall(id, Object.assign({}, cfg, { fetch_pages: urls.length, max_tokens: 2500, fetch_basic: true, fetch_max_tokens: 8000 }), MONITOR.sitePagesPrompt(c, urls), KEYS[id]);
              const got = MONITOR.parseSitePages(r.answer_text, urls);
              if (got) { answered = true; got.forEach(p => found.push(p)); }
            } catch (e) { if (!found.length) err = e; }
            SITE_CHECK.done = found.length; render();
          };
          const groups = MONITOR.chunk(links.links, 3);
          for (const g of groups) await ask(g);
          const missed = links.links.filter(u => !found.some(p => MONITOR.samePage(p.url, u)));
          for (const u of missed) await ask([u]);
          pages = found.length ? found : answered ? [] : null;
        }
      } catch (e) { err = e; }
      if (token !== SITE_CHECK.token) return; // company switched or check restarted meanwhile
      SITE_CHECK.busy = null;
      if (!pages) {
        SITE_CHECK.error = err ? runErrorText(id, err) : links && !links.homeOk ? W.unreachable(c.website) : W.failed;
        render(); return;
      }
      own.pages = pages;
      own.audit = keepReviewed(own.audit, pages.length ? MONITOR.siteFindings(pages, links.blocked) : [MONITOR.siteNoTextFinding(c.website)].concat(MONITOR.siteFindings([], links.blocked)));
      own.demo = Object.assign({}, own.demo, { audit_meta: { date: new Date().toISOString().slice(0, 10), pages: pages.length, posts: 0, source: 'ai', engine: id } });
      saveOwn(own);
      // A running question check reboots the app itself when it's done.
      if (RUN.status !== 'running') boot({ tab: state.tab });
      toast(W.done(pages.length));
    }
    function siteCard() {
      const W = L().ui.site;
      const id = siteEngine(); const site = ownWebsite(); const meta = D.demo.audit_meta || {};
      const has = meta.source === 'ai' && (D.pages.length || D.audit.length);
      if (SITE_CHECK.busy) {
        return '<div class="panel"><div class="check-card"><div class="check-h"><span class="spinner" aria-hidden="true"></span><h2>' +
          esc(SITE_CHECK.step === 1 ? W.busy1(engineName(SITE_CHECK.busy)) : W.busy2(engineName(SITE_CHECK.busy), SITE_CHECK.pages || 0, SITE_CHECK.done || 0)) + '</h2></div>' +
          '<p class="s13 muted" style="margin:0">' + esc(W.busyText) + '</p></div></div>';
      }
      const err = SITE_CHECK.error ? '<p class="s13 warn" style="margin:0">' + esc(SITE_CHECK.error) + '</p>' : '';
      let action;
      if (!site) action = '<p class="s13 muted" style="margin:0">' + esc(W.noWebsite) + '</p><button class="btn" ' + click(() => { set({ setup: false }); startOnboarding(true); }) + '>' + esc(W.addWebsite) + '</button>';
      else if (!id) action = '<p class="s13 muted" style="margin:0">' + esc(KEYS.gpt ? W.needKeyGpt : W.needKey) + '</p><button class="btn" ' + click(openSetup) + '>' + esc(W.connect) + '</button>';
      else action = '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap"><button class="btn' + (has ? ' plain' : '') + '" ' + click(checkSite) + '>' + ic('search', 15) + esc(has ? W.again : W.btn) + '</button>' +
        '<span class="s13 muted">' + esc(W.cost[id]) + '</span></div>';
      if (has && !err) return '<div class="site-bar">' + action + '</div>';
      return '<div class="panel"><div class="check-card"><div class="check-h">' + ic('search', 18) + '<h2>' + esc(W.title) + '</h2></div>' +
        '<p class="s13" style="margin:0;color:var(--fg2)">' + esc(W.text(site || '-', engineName(id || 'gemini'))) + '</p>' + err + action + '</div></div>';
    }

    // Scan with the visitor's own key: one request, the AI's foresight
    // judgement (not measured data). Measured candidates from radar.py and
    // tracked ones survive a rescan; the rest is replaced.
    async function scanRadar() {
      if (mode !== 'own' || RADAR_SCAN.busy) return;
      const id = ['gemini', 'claude', 'gpt'].find(x => KEYS[x]);
      if (!id) { openSetup(); return; }
      const token = ++RADAR_SCAN.token;
      Object.assign(RADAR_SCAN, { busy: id, error: null });
      render();
      const about = own.about || {};
      const company = { name: own.brand.name, website: about.website || own.brand.domain || '', offer: about.offer || CATS.map(c => catLabel(c.id)).join(', '), where: about.where || own.brand.city || '',
        topics: CATS.map(c => catLabel(c.id)), questions: allQ().map(q => q.text), personas: own.personas || [] };
      let parsed = null, err = null;
      try {
        const r = await aiCall(id, Object.assign({}, engineCfg(id), { max_tokens: MONITOR.RADAR_SCAN_TOKENS }), MONITOR.radarScanPrompt(company, state.lang), KEYS[id]);
        parsed = MONITOR.parseRadarScan(r.answer_text, CATS.map(c => ({ id: c.id, label: catLabel(c.id) })));
      } catch (e) { err = e; }
      if (token !== RADAR_SCAN.token) return;
      RADAR_SCAN.busy = null;
      if (!parsed) { RADAR_SCAN.error = err ? runErrorText(id, err) : L().ui.radar.scanFailed; render(); return; }
      const prev = (own.demo && own.demo.radar) || {};
      const keep = (prev.candidates || []).filter(c => !(c.origins || []).includes('ai') || state.radarTracked[c.id]);
      const ids = new Set(keep.map(c => c.id));
      const measuredTopics = (prev.topics || []).filter(t => t.series && t.series.length > 1);
      const seen = Object.assign({}, own.radarSeen);
      parsed.candidates.forEach(c => { if (!seen[c.id]) seen[c.id] = parsed.generated; });
      own.radarSeen = seen;
      own.demo = Object.assign({}, own.demo, { radar: Object.assign({}, prev, { generated: parsed.generated, source: 'ai', engine: id,
        candidates: keep.concat(parsed.candidates.filter(c => !ids.has(c.id))), topics: measuredTopics.length ? measuredTopics : parsed.topics }) });
      saveOwn(own);
      boot({ tab: 'radar' });
      toast(L().ui.radar.toastScanned(parsed.candidates.length));
    }
    function jumpToRadar(id) {
      const el = document.getElementById('rc-' + id);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    }

    function viewRadar() {
      const l = L(); const R = l.ui.radar; const RD = radarData();
      const isAi = !!RD && RD.source === 'ai';
      const keyId = ['gemini', 'claude', 'gpt'].find(x => KEYS[x]);
      const head = '<div class="page-head"><div class="head"><h1>' + esc(l.tabs.radar) + '</h1><p>' + esc(R.sub) + '</p></div></div>';
      const scanNote = keyId ? R.scanCost(engineName(keyId)) : '';
      const scanBtn = (cls, label) => '<button class="btn' + (cls ? ' ' + cls : '') + '" ' + click(scanRadar) + (RADAR_SCAN.busy ? ' disabled' : '') + '>' + ic('radar', 15) + esc(label) + '</button>';
      const scanning = RADAR_SCAN.busy ? '<div class="panel"><div class="check-card"><div class="check-h"><span class="spinner" aria-hidden="true"></span><h2>' + esc(R.scanning) + '</h2></div><p class="s13 muted" style="margin:0">' + esc(R.scanningText(engineName(RADAR_SCAN.busy))) + '</p></div></div>' : '';
      const scanErr = RADAR_SCAN.error ? '<p class="s13 warn" style="margin:0">' + esc(RADAR_SCAN.error) + '</p>' : '';
      const devBox = IS_LOCAL && mode === 'own' ? '<details class="s13 muted"><summary style="cursor:pointer">' + esc(R.devTitle) + '</summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:8px">' +
        '<span>' + esc(R.devText) + '</span><code class="mono small" style="display:block;white-space:pre-wrap;background:var(--surface-2);border:1px solid var(--line);border-radius:6px;padding:8px 10px">' + esc(R.cmds) + '</code>' +
        '<label for="radar-file" class="btn sm plain" style="align-self:flex-start;cursor:pointer">' + ic('upload', 14) + esc(R.devLoad) + '</label>' +
        '<input id="radar-file" type="file" accept="application/json,.json,application/zip,.zip" class="sr" ' + attr('change', loadMonitoringFile) + '>' +
        (state.monitoringMsg === 'error' ? '<span class="s13 warn">' + esc(l.loadMonitoringError) + '</span>' : '') + '</div></details>' : '';

      if (!RD) {
        if (mode !== 'own') return '<section>' + head + '<div class="panel"><div class="panel-b"><div class="empty"><b>' + esc(R.emptyTitle) + '</b></div></div></div></section>';
        const hz = CORE.RADAR_HORIZONS.map((h, i) => '<div class="hz-step"><span class="hz-dot hz-' + h + '">' + (i + 1) + '</span><div><b>' + esc(R.hz[h]) + '</b><span class="s13 muted">' + esc(R.hzDo[h]) + '</span></div></div>').join('');
        const body = RADAR_SCAN.busy ? scanning : '<div class="panel"><div class="check-card"><div class="check-h">' + ic('radar', 18) + '<h2>' + esc(R.startTitle) + '</h2></div>' +
          '<p class="s14" style="margin:0">' + esc(R.startText(own.brand.short || own.brand.name)) + '</p>' +
          '<div class="hz-steps">' + hz + '</div>' +
          (keyId ? '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">' + scanBtn('', R.scan) + '<span class="s13 muted">' + esc(scanNote) + '</span></div>'
            : '<div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap"><button class="btn" ' + click(openSetup) + '>' + esc(R.connectFirst) + '</button><span class="s13 muted">' + esc(R.connectWhy) + '</span></div>') +
          scanErr + devBox + '</div></div>';
        return '<section>' + head + body + '</section>';
      }

      const r = CORE.radarList(RD.candidates, { filter: state.radarFilter, hidden: state.radarHidden, showHidden: state.radarShowHidden });
      const all = CORE.radarList(RD.candidates, { hidden: state.radarHidden }).list;
      const num = {}; all.forEach((c, i) => { num[c.id] = i + 1; });
      const topics = RD.topics || [];
      const date = d => d ? new Date(d + 'T00:00:00').toLocaleDateString(state.lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      const by = h => all.filter(c => CORE.radarHorizon(c) === h);
      const trackedQs = Object.keys(state.radarTracked).map(cid => allQ().find(q => q.id === state.radarTracked[cid])).filter(Boolean);
      const RES = (D.demo && D.demo.results) || {};
      const namedFor = trackedQs.filter(q => RES[q.id] && /(^| )[cm]/.test(RES[q.id].r)).length;
      const H = RD.hits || { flagged: Object.keys(own && own.radarSeen || {}).length || all.length, tracked: trackedQs.length, mentioned_after: namedFor };

      const tile = (h, label, value, sub) => '<div class="kpi-tile"' + (h ? ' data-x="hz.' + h + '"' : '') + '><div class="top"><span>' + (h ? '<span class="hz-dot sm hz-' + h + '"></span>' : '') + esc(label) + '</span></div><div class="mid"><span class="n">' + value + '</span></div><span class="l">' + esc(sub) + '</span></div>';
      const kpis = '<div class="kpis">' + CORE.RADAR_HORIZONS.map(h => tile(h, R.hz[h], by(h).length, R.hzShort[h])).join('') +
        tile('', R.kTracked, H.tracked, R.kTrackedSub(H.mentioned_after)) + '</div>';

      // The radar picture: rings = horizons, slices = topics.
      const secIds = [];
      all.forEach(c => { const k = c.category && CAT_BY_ID[c.category] ? c.category : '_'; if (!secIds.includes(k)) secIds.push(k); });
      const items = all.map(c => ({ ring: CORE.RADAR_HORIZONS.indexOf(CORE.radarHorizon(c)), sector: secIds.indexOf(c.category && CAT_BY_ID[c.category] ? c.category : '_'), n: num[c.id],
        tracked: !!radarTrackedQ(c), tt: num[c.id] + '. ' + c.query + ' · ' + R.hz[CORE.radarHorizon(c)], attrs: click(() => jumpToRadar(c.id)) }));
      const chart = '<div class="panel"><div class="panel-h"><div><h2 data-x="radarChart">' + esc(R.chartTitle) + '</h2><span class="sub">' + esc(R.chartSub) + '</span></div></div>' +
        '<div class="panel-b tradar-wrap">' + CH.radarChart(items, secIds.map(k => k === '_' ? R.otherTopic : catLabel(k)), { alt: R.chartAlt(all.length) }) +
        '<div class="legend s13">' + CORE.RADAR_HORIZONS.map(h => '<span><span class="hz-dot sm hz-' + h + '"></span>' + esc(R.ringKey[h]) + '</span>').join('') + '</div><div class="legend s13"><span><span class="swatch" style="border-radius:50%;background:var(--series)"></span>' + esc(R.legNew) + '</span><span><span class="swatch" style="border-radius:50%;background:var(--signal)"></span>' + esc(R.legTracked) + '</span></div></div></div>';

      const how = '<div class="panel"><div class="panel-h"><h2>' + esc(R.hzTitle) + '</h2></div><div class="panel-b hz-steps" style="margin:0">' +
        CORE.RADAR_HORIZONS.map((h, i) => '<div class="hz-step"><span class="hz-dot hz-' + h + '">' + (i + 1) + '</span><div><b>' + esc(R.hz[h]) + ' · ' + by(h).length + '</b><span class="s13 muted">' + esc(R.hzDo[h]) + '</span></div></div>').join('') +
        '<span class="small muted">' + esc(R.howNote) + '</span></div></div>';

      const trendCol = { up: 'var(--fg)', flat: 'var(--muted)', down: 'var(--warn)', none: 'var(--muted)' };
      const originLabel = o => R.origins[o.split(':')[0]] || o;
      const topicRow = t => {
        const tr = CORE.radarTrend(t.momentum);
        const tip = t.why || (t.sources || []).map(x => originLabel(x.source) + ' ' + x.recent + ' / ' + (Math.round(x.baseline * 10) / 10)).join(' · ');
        return '<div class="row" style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;padding:10px 18px"' + (tip ? ' data-tt="' + esc(tip) + '"' : '') + '>' +
          '<div style="display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-weight:500">' + esc(t.term) + '</span>' +
          '<span class="small" style="color:' + trendCol[tr] + '">' + esc(R.trend[tr]) + (t.growth != null ? ' · ' + esc(R.growth(t.growth)) : '') + '</span></div>' +
          (t.series && t.series.length > 1 ? CH.sparkline(t.series, { w: 84, h: 26, color: tr === 'down' ? 'var(--warn)' : 'var(--series)' }) : '<span></span>') + '</div>';
      };
      const trendsPanel = topics.length ? '<div class="panel"><div class="panel-h"><div><h2 data-x="radarTopics">' + esc(R.topicsTitle) + '</h2><span class="sub">' + esc(isAi ? R.topicsSubAi : R.topicsSub) + '</span></div></div><div>' + topics.map(topicRow).join('') + '</div></div>' : '';
      const hits = '<div class="panel"><div class="panel-h"><h2 data-x="radarHits">' + esc(R.hitsTitle) + '</h2></div><div class="panel-b" style="display:flex;flex-direction:column;gap:8px;font-size:13px">' +
        (RD.hits ? [[R.hFlagged, H.flagged], [R.hCheckable, H.checkable], [R.hSeenAgain, H.seen_again], [R.hTracked, H.tracked], [R.hNamed, H.mentioned_after]]
          : [[R.hFlaggedAi, H.flagged], [R.hTracked, H.tracked], [R.hNamed, H.mentioned_after]]).map(x =>
          '<span style="display:flex;justify-content:space-between;gap:12px"><span class="muted">' + esc(x[0]) + '</span><b class="num" style="font-weight:600">' + x[1] + '</b></span>').join('') +
        '<span class="small muted" style="margin-top:4px">' + esc(RD.hits ? R.hitsNote : R.hitsNoteAi) + '</span></div></div>';

      const partsHtml = c => !c.parts ? '' : '<div class="rparts">' + ['momentum', 'demand', 'open', 'fit'].map(k => {
        const v = c.parts[k];
        const note = k === 'open' ? ' ' + (c.open_measured ? R.measuredTip : R.estimatedTip) : '';
        return '<div data-tt="' + esc(R.partTips[k] + note) + '"><div class="rpart-l"><span>' + esc(R.parts[k]) + (k === 'open' && c.open_measured ? ' ' + ic('check', 11) : '') + '</span><span class="num">' + v + '</span></div>' +
          '<div class="bar-t"><div style="width:' + v + '%;background:' + (k === 'open' && c.open_measured ? 'var(--signal)' : 'var(--series)') + '"></div></div></div>';
      }).join('') + '</div>';
      const probeHtml = c => {
        const e = c.probe || {};
        const names = Object.keys(e);
        if (!names.length) return '';
        return '<span class="small muted">' + names.map(k => {
          const p = e[k]; const eng = ENGINES.find(x => x.id === k);
          return esc(R.probe(eng ? eng.name : k, p.named, p.cited, p.hedged)) + (p.brand ? ' · <b class="good" style="font-weight:600">' + esc(R.brandNamed) + '</b>' : '');
        }).join(' · ') + '</span>';
      };
      const row = c => {
        const tq = radarTrackedQ(c); const hidden = !!state.radarHidden[c.id]; const h = CORE.radarHorizon(c);
        const meta = [c.driver ? R.drivers[c.driver] : '', c.category && CAT_BY_ID[c.category] ? catLabel(c.category) : '',
          c.origins && !c.origins.includes('ai') ? c.origins.map(originLabel).join(' · ') : '', c.confidence ? R.conf[c.confidence] : '',
          c.origins && c.origins.includes('ai') ? '' : R.seen(c.count || 1, date((c.first_seen || '').slice(0, 10)))].filter(Boolean);
        const links = (c.links || []).slice(0, 2).map(k => '<a class="link s13" style="display:inline-flex;gap:4px;align-items:center;max-width:100%" target="_blank" rel="noopener noreferrer" href="' + esc(k.url) + '">' +
          ic('external', 13) + '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(k.title) + '</span></a>').join('');
        const why = (c.change ? '<span class="s13"><b style="font-weight:600">' + esc(R.changeL) + '</b> ' + esc(c.change) + '</span>' : '') +
          (c.signal ? '<span class="s13"><b style="font-weight:600">' + esc(R.signalL) + '</b> ' + esc(c.signal) + '</span>' : '');
        return '<div class="row rgrid" id="rc-' + esc(c.id) + '" style="' + (hidden ? 'opacity:.55' : '') + '">' +
          '<div style="display:flex;flex-direction:column;align-items:center;gap:4px"><span class="hz-dot hz-' + h + '" data-tt="' + esc(R.hz[h]) + '">' + (num[c.id] || '·') + '</span>' +
          (c.score != null ? '<span class="small muted num">' + c.score + '</span>' : '') + '</div>' +
          '<div style="display:flex;flex-direction:column;gap:8px;min-width:0"><span style="font-weight:550">' + esc(c.query) + '</span>' +
          '<span class="small muted">' + esc(meta.join(' · ')) + '</span>' + why +
          (c.variants && c.variants.length ? '<span class="small muted">~ ' + esc(c.variants.slice(0, 2).join(' · ')) + '</span>' : '') +
          partsHtml(c) + probeHtml(c) + (links ? '<div style="display:flex;flex-direction:column;gap:2px;min-width:0">' + links + '</div>' : '') + '</div>' +
          '<div class="ractions">' +
          (tq ? '<span class="badge" style="background:var(--accent-soft);color:var(--accent-strong);justify-content:center">' + ic('check', 13) + esc(R.tracked) + '</span>'
            : '<button class="btn sm" ' + click(() => trackRadar(c)) + '>' + esc(R.track) + '</button>') +
          '<button class="btn sm plain" ' + click(() => writeRadar(c)) + '>' + ic('write', 14) + esc(R.write) + '</button>' +
          '<button class="btn sm plain" ' + click(() => hideRadar(c, !hidden)) + '>' + esc(hidden ? R.restore : R.dismiss) + '</button></div></div>';
      };
      const fkeys = ['all', 'now', 'next', 'later'];
      const filter = fkeys.includes(state.radarFilter) ? state.radarFilter : 'all';
      const shown = filter === state.radarFilter ? r : CORE.radarList(RD.candidates, { filter, hidden: state.radarHidden, showHidden: state.radarShowHidden });
      const filters = '<div class="seg" role="group" aria-label="' + esc(R.listTitle) + '">' + fkeys.map(f =>
        '<button class="' + (filter === f ? 'on' : '') + '" aria-pressed="' + (filter === f) + '" ' + click(() => set({ radarFilter: f })) + '>' + esc(f === 'all' ? R.all : R.hz[f]) + '<span class="c">' + shown.counts[f] + '</span></button>').join('') + '</div>';
      const list = '<div class="panel"><div class="panel-h" style="flex-wrap:wrap;gap:10px"><div><h2>' + esc(R.listTitle) + '</h2><span class="sub">' + esc(R.listSub) + '</span></div>' + filters + '</div>' +
        (shown.list.length ? '<div>' + shown.list.map(row).join('') + '</div>' : '<div class="empty">' + esc(R.noneInFilter) + '</div>') +
        (shown.hidden ? '<div class="panel-b" style="border-top:1px solid var(--line2)"><button class="link s13" ' + click(() => set({ radarShowHidden: !state.radarShowHidden })) + '>' + esc(state.radarShowHidden ? R.hideHidden : R.showHidden(shown.hidden)) + '</button></div>' : '') + '</div>';

      const note = RD.demo_note ? '<div class="banner">' + ic('info', 15) + '<span class="item">' + esc(R.demoNote) + '</span></div>'
        : isAi ? '<div class="banner" style="flex-wrap:wrap">' + ic('info', 15) + '<span class="item" style="flex:1 1 320px">' + esc(R.aiNote(engineName(RD.engine), date(RD.generated))) + '</span>' +
          (mode === 'own' ? scanBtn('sm plain', R.rescan) : '') + '</div>' : '';
      return '<section>' + head + note + (RADAR_SCAN.busy ? scanning : '') + scanErr + kpis +
        '<div class="grid g-main" style="align-items:start">' + chart + '<div style="display:flex;flex-direction:column;gap:16px">' + how + trendsPanel + '</div></div>' +
        '<div class="grid g-main" style="align-items:start">' + list + '<div style="display:flex;flex-direction:column;gap:16px">' + hits + devBox + '</div></div>' +
        '<span class="small muted">' + esc(R.generated(date(RD.generated))) + '</span></section>';
    }

    // Switched on questions as saved to a file (a seasonal one stays in it) vs. what a check asks now (only questions in season).
    const runListSaved = () => allQ().filter(isActive);
    const runListNow = () => runListSaved().filter(inSeasonNow);

    // Connect a key: one tiny request to prove it works before it's stored.
    async function connectKey(id) {
      const l = L(); const R = l.ui.runs;
      const key = String(state.keyDraft[id] || '').trim();
      if (!key) return;
      set({ keyMsg: Object.assign({}, state.keyMsg, { [id]: 'checking' }) });
      let msg = 'ok';
      try {
        await aiCall(id, Object.assign({}, engineCfg(id), { max_searches: 0, grounding: false }), 'Reply with the word OK.', key, { sleep: () => Promise.resolve() });
      } catch (err) {
        if (err.status === 401 || err.status === 403 || err.status === 400) msg = 'bad';
        else if (err.status === 429 || err.status === 402) msg = 'credit';
        else msg = String(err.message || err).slice(0, 160);
      }
      if (msg === 'ok' || msg === 'credit') {
        KEYS[id] = key; saveKeys(KEYS);
        state.keyDraft = Object.assign({}, state.keyDraft, { [id]: '' });
        if (msg === 'ok') toast(R.okKey(engineName(id)));
      }
      set({ keyMsg: Object.assign({}, state.keyMsg, { [id]: msg }) });
    }
    function removeKey(id) { delete KEYS[id]; saveKeys(KEYS); set({ keyMsg: Object.assign({}, state.keyMsg, { [id]: '' }) }); }

    // Same summary the GitHub export produces, from the answers stored here.
    // A competitor found in the answers: add it and count every stored answer again.
    function addCompetitor(name) {
      if (mode !== 'own' || !own) return;
      // With a product in focus, the competitor belongs to that product.
      const cat = FOCUS && own.categories.find(c => c.id === FOCUS);
      const list = (cat ? (cat.competitors || []) : ownCompetitors()).slice();
      if (!list.some(c => c.toLowerCase() === name.toLowerCase())) list.push(name);
      if (cat) cat.competitors = list; else own.competitors = list;
      own.runs = MONITOR.redetect(own.runs || [], BRAND_NAMES, allCompetitors());
      applyRows(); saveOwn(own);
      boot({ tab: state.tab });
      toast(L().ui.toastCompAdded(name));
    }
    function applyRows() {
      own.demo = Object.assign({}, own.demo, MONITOR.summarize(own.runs || [], own.brand, allCompetitors(), aboutIdsOf(own)), { competitors: ownCompetitors() });
    }
    const repeats = () => (own && [1, 2, 3].includes(own.repeats)) ? own.repeats : 1;
    // Who answers what (monitoring/assistant_plan.py): how often each assistant is
    // asked, and a question's own assistants. Saves money where an assistant matters less.
    const assistantPlan = () => MONITOR.cleanPlan(own && own.assistants);
    // Past results per question and assistant: answers that stayed the same four checks
    // in a row wait up to four weeks (MONITOR.settled); key questions are always asked.
    const answerHistory = () => MONITOR.historyFromRows((own && own.runs) || [], own && own.brand && own.brand.domain);
    function setCadence(id, cadence) {
      if (!own) return;
      const p = assistantPlan();
      if (cadence === 'weekly') delete p[id]; else p[id] = cadence;
      if (Object.keys(p).length) own.assistants = p; else if (own.brand && own.brand.company_type === 'consumer') own.assistants = {}; /* chosen: everyone weekly, so no default comes back */ else delete own.assistants;
      saveOwn(own); render();
    }
    function toggleQuestionEngine(qid, id) {
      const q = own && (own.questions || []).find(x => x.id === qid);
      if (!q) return;
      const cur = MONITOR.cleanEngines(q.engines) || ENGINES.map(e => e.id);
      const next = cur.indexOf(id) !== -1 ? cur.filter(x => x !== id) : cur.concat([id]);
      if (!next.length) return; // a question needs at least one assistant
      if (next.length === ENGINES.length) delete q.engines; else q.engines = MONITOR.cleanEngines(next);
      saveOwn(own); boot({ tab: state.tab, drawerQ: qid });
    }
    // Gemini with Google Search names the pages it read; a key without billing refuses
    // the search (HTTP 429 on 2026-11-19). A check tries it; on a refusal it asks the
    // same question without search and remembers that for this key (stored as a short
    // hash, never the key).
    const SEARCH_OFF = 'geo-engine:gemini-search-off';
    const keyTag = k => { let h = 5381; for (let i = 0; i < String(k).length; i++) h = ((h << 5) + h + String(k).charCodeAt(i)) | 0; return String(h >>> 0); };
    const geminiSearchOff = () => { try { return !!KEYS.gemini && window.localStorage.getItem(SEARCH_OFF) === keyTag(KEYS.gemini); } catch (e) { return false; } };
    const markGeminiSearchOff = () => { try { window.localStorage.setItem(SEARCH_OFF, keyTag(KEYS.gemini)); } catch (e) { /* storage unavailable */ } };
    const checkCfg = e => e === 'gemini' ? Object.assign({}, engineCfg(e), { grounding: !geminiSearchOff() }) : engineCfg(e);
    async function askForCheck(e, text) {
      const cfg = checkCfg(e);
      try {
        return await aiCall(e, cfg, text, KEYS[e]);
      } catch (err) {
        if (e !== 'gemini' || !cfg.grounding || [400, 403, 429].indexOf(err.status) === -1) throw err;
        const ans = await aiCall(e, Object.assign({}, cfg, { grounding: false }), text, KEYS[e]);
        markGeminiSearchOff();
        return ans;
      }
    }
    async function startCheck() {
      if (RUN.status === 'running' || mode !== 'own') return;
      const engines = connected().map(e => e.id);
      const qs = runListNow();
      if (!engines.length || !qs.length) return;
      const brand = own.brand;
      const aliases = brand.aliases && brand.aliases.length ? brand.aliases : [brand.name];
      const comps = allCompetitors();
      const reps = repeats();
      const HIST = answerHistory();
      Object.assign(RUN, { status: 'running', q: 0, qTotal: qs.length, current: '', errors: {}, hits: 0, answers: 0, cancel: false, started: new Date().toISOString() });
      own.runs = own.runs || [];
      const dead = {};
      set({ tab: 'runs', setup: false });
      for (const q of qs) {
        if (RUN.cancel || engines.every(e => dead[e])) break;
        RUN.q++; RUN.current = qShown(q); render();
        const askNow = MONITOR.enginesFor(q, engines, assistantPlan(), new Date(), HIST[q.id]);
        await Promise.all(askNow.filter(e => !dead[e]).map(async e => {
          // Repeats of one engine go one after the other; engines run side by side.
          for (let i = 0; i < reps && !dead[e] && !RUN.cancel; i++) {
            try {
              const ans = await askForCheck(e, q.text);
              const row = MONITOR.makeRow(q, e, engineCfg(e).model, q.text, ans, aliases, comps, null, reps > 1 ? { check: RUN.started, run_index: i } : null);
              own.runs.push(row);
              RUN.answers++; if (row.mentioned) RUN.hits++;
            } catch (err) { dead[e] = true; RUN.errors[e] = err; }
          }
        }));
        own.runs = own.runs.slice(-2000);  // keeps storage well under the browser's limit
        applyRows(); saveOwn(own);
      }
      RUN.status = RUN.cancel ? 'stopped' : 'done';
      boot({ tab: 'runs' });
    }
    function runErrorText(e, err) {
      const R = L().ui.runs;
      return err.status === 401 || err.status === 403 ? R.errKey(engineName(e)) : err.status === 429 || err.status === 402 ? R.errCredit(engineName(e)) : R.errOther(engineName(e), String(err.message || err).slice(0, 140));
    }
    function runErrors() {
      return Object.keys(RUN.errors).map(e => '<p class="s13 warn" style="margin:0">' + esc(runErrorText(e, RUN.errors[e])) + '</p>').join('');
    }

    function connectPanel() {
      const l = L(); const R = l.ui.runs;
      const ext = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS.external + '</svg>';
      const cadenceSelect = e => {
        if (mode !== 'own' || !own) return '';
        const cur = assistantPlan()[e.id] || 'weekly';
        return '<label for="cad-' + e.id + '" class="sr">' + esc(R.cadenceLabel(e.name)) + '</label><select id="cad-' + e.id + '" class="cadence" ' +
          attr('change', ev => setCadence(e.id, ev.target.value)) + '>' + MONITOR.CADENCES.map(c => '<option value="' + c + '"' + (c === cur ? ' selected' : '') + '>' + esc(R.cadence[c]) + '</option>').join('') + '</select>';
      };
      const row = (e, i) => {
        const on = !!KEYS[e.id]; const msg = state.keyMsg[e.id] || '';
        return '<div class="key-row"><div class="key-top"><span class="swatch" style="background:var(--viz-' + (i + 1) + ')"></span><b>' + esc(e.name) + '</b>' +
          '<span class="small muted">' + esc(R.price[e.id]) + '</span>' +
          (on ? '<span class="chip cited" style="margin-left:auto">' + ic('check', 13) + esc(R.connected) + '</span>' + cadenceSelect(e) + '<button class="link s13" ' + click(() => removeKey(e.id)) + '>' + esc(R.remove) + '</button>'
            : '<a class="link s13" style="margin-left:auto" target="_blank" rel="noopener noreferrer" href="' + KEY_LINKS[e.id] + '">' + esc(R.getKey) + ext + '</a>') + '</div>' +
          (on ? '' : '<div class="key-in"><label for="key-' + e.id + '" class="sr">' + esc(R.paste(e.name)) + '</label>' +
            '<input id="key-' + e.id + '" type="password" autocomplete="off" spellcheck="false" placeholder="' + esc(R.paste(e.name)) + '" value="' + esc(state.keyDraft[e.id] || '') + '" ' +
            attr('input', ev => { state.keyDraft = Object.assign({}, state.keyDraft, { [e.id]: ev.target.value }); }) + ' ' + attr('keydown', ev => { if (ev.key === 'Enter') connectKey(e.id); }) + '>' +
            '<button class="btn" ' + (msg === 'checking' ? 'disabled ' : '') + click(() => connectKey(e.id)) + '>' + esc(msg === 'checking' ? R.checking : R.connect) + '</button></div>') +
          (msg === 'bad' ? '<span class="s13 warn">' + esc(R.badKey) + '</span>' : msg === 'credit' ? '<span class="s13" style="color:var(--amber)">' + esc(R.noCredit) + '</span>'
            : msg && msg !== 'ok' && msg !== 'checking' ? '<span class="s13 warn">' + esc(msg) + '</span>' : '') + '</div>';
      };
      // Gemini first: free, so the easiest way in. Colours stay tied to the engine.
      const order = ['gemini', 'claude', 'gpt'].map(id => ENGINES.find(e => e.id === id));
      return '<div class="keys-list">' + order.map(e => row(e, ENGINES.indexOf(e))).join('') + '</div>' +
        '<div class="key-foot"><label class="s13" style="display:flex;align-items:center;gap:8px;font-weight:400;cursor:pointer"><input type="checkbox"' + (KEYS.remember ? ' checked' : '') + ' ' +
        attr('change', () => { KEYS.remember = !KEYS.remember; saveKeys(KEYS); render(); }) + '>' + esc(R.remember) + '</label>' +
        (connected().length ? '<button class="link s13" style="margin-left:auto" ' + click(() => { ENGINES.forEach(e => { delete KEYS[e.id]; }); saveKeys(KEYS); render(); }) + '>' + esc(R.forget) + '</button>' : '') + '</div>' +
        (spendThisMonth().calls ? '<p class="s13 muted" style="margin:8px 0 0">' + esc(R.spent(spendThisMonth().usd > 0 && spendThisMonth().usd < 0.01 ? '< ' + money(0.01) : money(spendThisMonth().usd), spendThisMonth().calls)) + '</p>' : '');
    }

    // The big "check now" card, shared by the Runs page and the setup popup.
    function checkCard() {
      const l = L(); const R = l.ui.runs;
      const qs = runListNow();
      const con = connected();
      if (RUN.status === 'running') {
        const pctDone = Math.round((RUN.q - 1) / Math.max(1, RUN.qTotal) * 100);
        return '<div class="check-card"><div class="check-h"><span class="spinner" aria-hidden="true"></span><h2>' + esc(R.running) + '</h2>' +
          '<button class="btn plain sm" style="margin-left:auto" ' + (RUN.cancel ? 'disabled ' : '') + click(() => { RUN.cancel = true; render(); }) + '>' + esc(RUN.cancel ? R.stopping : R.stop) + '</button></div>' +
          '<div class="bar-t" style="height:10px"><div style="width:' + pctDone + '%;background:var(--accent)"></div></div>' +
          '<span class="s13 muted" role="status">' + esc(R.progress(RUN.q, RUN.qTotal)) + ' · ' + esc(RUN.current) + '</span>' +
          '<span class="small muted">' + esc(R.keepOpen) + '</span>' + runErrors() + '</div>';
      }
      const runs = (own && own.runs) || [];
      const lastDay = runs.length ? runs[runs.length - 1].timestamp.slice(0, 10) : '';
      const lastRows = runs.filter(r => r.timestamp.slice(0, 10) === lastDay);
      const after = RUN.status === 'done' || RUN.status === 'stopped'
        ? '<div class="check-done">' + ic('check', 16) + '<span>' + esc(RUN.status === 'done' ? R.doneTitle + '. ' + R.doneText(RUN.hits, RUN.answers) : R.stopped) + '</span>' +
          '<button class="btn sm" style="margin-left:auto" ' + click(() => { RUN.status = 'idle'; set({ tab: 'overview' }); }) + '>' + esc(R.seeResults) + '</button></div>' + runErrors()
        : lastDay ? '<span class="s13 muted">' + esc(R.last(lastDay, lastRows.filter(r => r.mentioned).length, lastRows.length)) + ' <button class="link s13" ' + click(() => set({ tab: 'overview' })) + '>' + esc(R.seeResults) + '</button></span>' : '';
      const reps = repeats();
      // With an assistant plan, each assistant costs only for the questions it answers today.
      const now = new Date();
      const hist = mode === 'own' ? answerHistory() : {};
      const asks = (q, id, h) => MONITOR.enginesFor(q, [id], assistantPlan(), now, h ? hist[q.id] : null).length;
      const cost = mode === 'own' ? connected().reduce((a, e) => a + (engineCfg(e.id).usd_per_call || 0) * reps *
        qs.filter(q => asks(q, e.id, true)).length, 0) : checkCost(qs.length * reps);
      const waiting = mode === 'own' ? connected().reduce((a, e) => a + qs.filter(q => asks(q, e.id, false) && !asks(q, e.id, true)).length, 0) : 0;
      const planned = Object.keys(assistantPlan()).filter(id => connected().some(e => e.id === id));
      const planLine = mode === 'own' && planned.length ? '<span class="s13 muted">' + esc(planned.map(id => R.planNote(engineName(id), R.cadence[assistantPlan()[id]])).join(' · ')) + '</span>' : '';
      const waitLine = waiting ? '<span class="s13 muted" data-tt="' + esc(R.settledTip) + '">' + esc(R.settled(waiting)) + '</span>' : '';
      const repSeg = '<div class="rep-row"><span class="s13" style="color:var(--fg2)">' + esc(R.repLabel) + '</span><div class="seg" role="group" aria-label="' + esc(R.repLabel) + '">' +
        [1, 2, 3].map(n => '<button class="' + (reps === n ? 'on' : '') + '" aria-pressed="' + (reps === n) + '" ' + click(() => { own.repeats = n; saveOwn(own); render(); }) + '>' + n + '</button>').join('') + '</div>' +
        '<span class="s13 muted">' + esc(reps > 1 ? R.repMore : R.repOne) + '</span></div>';
      return '<div class="check-card"><h2 class="check-title">' + esc(R.hero(BRAND.short)) + '</h2>' +
        (con.length ? '<span class="s14" style="color:var(--fg2)">' + esc(R.plan(qs.length, con.map(e => e.name).join(', '))) + '</span>' + repSeg +
          '<span class="s13 muted">' + esc(R.estimate(cost ? money(cost) : R.free, checkMinutes(qs.length * reps))) + '</span>' + planLine + waitLine +
          '<button class="btn big" ' + (qs.length ? '' : 'disabled ') + click(startCheck) + '>' + ic('runs', 18) + esc(R.checkNow) + '</button>'
          : '<span class="s14" style="color:var(--fg2)">' + esc(R.needKey) + '</span>') +
        after + '</div>';
    }

    // Demo only: what a check does, with the demo's latest numbers, so the page is not empty.
    function demoCheck(R) {
      const keyQs = allQ().filter(q => q.key);
      let named = 0, total = 0;
      keyQs.forEach(q => ENGINES.forEach(e => { const k = status(q, e.id).k; if (['cited', 'mentioned', 'absent'].includes(k)) { total++; if (k !== 'absent') named++; } }));
      return '<div class="panel"><div class="panel-h" data-x="demoCheck"><div><h2>' + esc(R.demoHow) + '</h2><span class="sub">' + esc(R.demoHowSub) + '</span></div></div>' +
        '<div class="panel-b" style="display:flex;flex-direction:column;gap:14px"><ol class="demo-steps">' + R.demoSteps.map(t => '<li>' + esc(t) + '</li>').join('') + '</ol>' +
        (total ? '<p class="s14" style="margin:0">' + esc(R.demoLast(BRAND.short, keyQs.length, ENGINES.length, named, total)) + '</p>' : '') +
        '<div><button class="btn plain" ' + click(() => set({ tab: 'questions' })) + '>' + esc(R.demoSee) + ic('arrow', 14) + '</button></div></div></div>';
    }

    // ---------- Visits from AI assistants, from the visitor's own analytics export (MONITOR.parseVisits) ----------
    // Only the numbers are kept, in the own company data (so in the backup); the file goes nowhere.
    async function loadVisits(e) {
      const file = e.target.files && e.target.files[0];
      if (!file || !own) return;
      const V = L().ui.visits; let r;
      try { r = MONITOR.parseVisits(new TextDecoder().decode(await file.arrayBuffer())); } catch (err) { r = { error: 'columns' }; }
      if (r.error) { state.visitsMsg = r.error; render(); return; }
      own.visits = Object.assign({ loaded: new Date().toISOString().slice(0, 10) }, r);
      state.visitsMsg = null;
      saveOwn(own); render(); toast(V.saved);
    }
    function visitsLine(v) {
      const V = L().ui.visits; const p = v.total ? Math.round(1000 * v.ai / v.total) / 10 : 0;
      return V.line(v.ai, v.total, p.toLocaleString(state.lang === 'de' ? 'de-DE' : 'en-GB')) + (v.keyEvents === null ? '' : ', ' + V.events(v.keyEvents));
    }
    const visitsBy = v => v.assistants.map(a => a.name + ' ' + a.visits).join(' · ');
    function visitsPanel() {
      const V = L().ui.visits; const v = own.visits;
      return '<div class="panel visits-panel"><div class="panel-h"><div><h2>' + esc(V.title) + '</h2><span class="sub">' + esc(V.sub) + '</span></div></div><div class="panel-b" style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">' +
        (v ? '<span class="s14"><b>' + esc(visitsLine(v)) + '</b></span>' + (v.ai ? '<span class="s13 muted">' + esc(visitsBy(v)) + '</span>' : '') + '<span class="small muted">' + esc(V.loaded(v.loaded)) + '</span>' : '<span class="s13 muted">' + esc(V.how) + '</span>') +
        (state.visitsMsg ? '<span class="s13 warn" role="alert">' + esc(V.errors[state.visitsMsg]) + '</span>' : '') +
        '<span style="display:flex;gap:8px;flex-wrap:wrap"><label for="visits-file" class="btn sm plain" style="cursor:pointer">' + ic('upload', 14) + esc(v ? V.again : V.load) + '</label><input id="visits-file" type="file" accept=".csv,text/csv" class="sr" ' + attr('change', loadVisits) + '>' +
        (v ? '<button class="btn sm plain" ' + click(() => { delete own.visits; saveOwn(own); render(); }) + '>' + esc(V.remove) + '</button>' : '') + '</span></div></div>';
    }
    // Overview: one line, only once a file was loaded.
    function visitsOverview() {
      const v = mode === 'own' && own && own.visits; if (!v) return '';
      const V = L().ui.visits;
      return '<div class="callout visits-line"><div style="display:flex;flex-direction:column;gap:2px"><span style="font-weight:600">' + esc(visitsLine(v)) + '</span><span class="s13 muted">' + esc((v.ai ? visitsBy(v) + '. ' : '') + V.notProof) + '</span></div></div>';
    }
    // Report: per assistant, and per week next to the visibility of the same week.
    function reportVisits() {
      const v = mode === 'own' && own && own.visits; if (!v) return '';
      const V = L().ui.visits; const rate = {}; (D.demo.trend_ci || []).forEach(w => { rate[w.week] = w.rate; });
      const td = x => '<td>' + esc(x === null || x === undefined ? '–' : String(x)) + '</td>';
      const table = (head, rows) => '<table><thead><tr>' + head.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(td).join('') + '</tr>').join('') + '</tbody></table>';
      return '<section class="rp-visits"><h2>' + esc(V.title) + '</h2><p>' + esc(visitsLine(v)) + '.</p>' +
        (v.assistants.length ? table([V.colAssistant, V.colVisits].concat(v.keyEvents === null ? [] : [V.colEvents]), v.assistants.map(a => [a.name, a.visits].concat(v.keyEvents === null ? [] : [a.keyEvents]))) : '') +
        (v.weeks.length > 1 ? table([V.colWeek, V.colVisits, V.colVis], v.weeks.slice(-12).map(w => [w.week, w.ai, rate[w.week] === undefined ? null : rate[w.week] + ' %'])) : '') +
        '<p class="rp-small">' + esc(V.basis(v.loaded) + ' ' + V.notProof) + '</p></section>';
    }

    function viewRuns() {
      const l = L(); const R = l.ui.runs;
      if (mode !== 'own') {
        return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.runs) + '</h1><p>' + esc(R.sub) + '</p></div></div>' +
          '<div class="callout"><div style="display:flex;flex-direction:column;gap:2px"><span style="font-weight:600">' + esc(R.demoTitle) + '</span><span class="s13 muted">' + esc(R.demoText) + '</span></div>' +
          '<button class="btn" ' + click(() => { if (own) switchToOwn(); else switchToOwn(); }) + '>' + esc(l.ui.setup.demoCta) + '</button></div>' + demoCheck(R) + '</section>';
      }
      const list = runListNow();
      const row = q => { const on = isActive(q); return '<div class="row" style="display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:12px;align-items:center;padding:9px 18px;' + (on ? '' : 'opacity:.6') + '">' +
        '<input type="checkbox"' + (on ? ' checked' : '') + ' aria-label="' + esc((on ? l.ariaOff : l.ariaOn) + q.text) + '" ' + attr('change', () => toggleActive(q)) + '>' +
        '<span>' + esc(qShown(q)) + '</span>' +
        '<button class="icon" aria-label="' + esc(l.ui.answers + ': ' + q.text) + '" data-tt="' + esc(l.ui.answers) + '" ' + click(() => openQuestion(q.id)) + '>' + ic('chevron', 14) + '</button></div>'; };
      const off = allQ().filter(q => !isActive(q));
      return '<section><div class="page-head"><div class="head"><h1>' + esc(l.tabs.runs) + '</h1><p>' + esc(R.sub) + '</p></div></div>' +
        '<div class="panel">' + checkCard() + '</div>' + visitsPanel() +
        '<div class="panel"><div class="panel-h"><div><h2>' + esc(R.assistants) + '</h2><span class="sub">' + esc(R.assistantsSub) + '</span></div></div>' + connectPanel() + '</div>' +
        '<div class="panel"><div class="panel-h"><div><h2>' + esc(R.listTitle(list.length)) + '</h2><span class="sub">' + esc(R.listSub) + '</span></div></div>' +
        '<div>' + list.map(row).join('') + off.map(row).join('') + '</div>' +
        '<div class="panel-b" style="border-top:1px solid var(--line2)"><div class="form"><label for="newq" class="sr">' + esc(l.newQLabel) + '</label><input id="newq" type="text" maxlength="300" value="' + esc(state.newQ) + '" placeholder="' + esc(l.newQPh) + '" ' + attr('input', e => { state.newQ = e.target.value; }) + ' ' + attr('keydown', e => { if (e.key === 'Enter') addQuestion(true); }) + '>' +
        '<label for="newcat" class="sr">' + esc(l.topicLabel) + '</label><select id="newcat" ' + attr('change', e => { state.newCat = e.target.value; }) + '>' + CATS.map(c => '<option value="' + c.id + '"' + (state.newCat === c.id ? ' selected' : '') + '>' + esc(catLabel(c.id)) + '</option>').join('') + '</select>' + seasonPicker() +
        '<button class="btn plain" ' + click(() => addQuestion(true)) + '>' + esc(l.save) + '</button></div>' +
        (state.formMsg === 'short' ? '<span class="small warn">' + esc(l.msg.short) + '</span>' : '') + '</div></div></section>';
    }

    // ---------- Setup: three steps, shown as a popup until they're done ----------
    const SETUP_KEY = 'geo-engine:setup-later';
    // Ids a GitHub run asks (run_list.json), compared with the current selection.
    function saveRunList() {
      const qs = runListSaved();
      const file = {
        _comment: 'Questions monitoring/run.py asks, saved from the GEO Engine app. Keep it in the target folder; delete it to go back to the settings.',
        saved: new Date().toISOString().slice(0, 10),
        questions: qs.map(q => Object.assign({ id: q.id, text: q.text, categories: q.tags }, q.custom ? { custom: true } : {}, q.season ? { season: q.season } : {}))
      };
      downloadFile('run_list.json', JSON.stringify(file, null, 2) + '\n', 'application/json');
      own.runList = qs.map(q => q.id);
      saveOwn(own);
      render();
      toast(L().ui.setup.toastSaved);
    }
    // Everything a scheduled GitHub run needs to check this brand, in one file
    // (scripts/import_target.py unpacks it; docs/WEEKLY_CHECKS.md). No keys.
    function saveTargetFile() {
      const run = runListSaved();
      // Proof mode: the split made in the app wins over the groups the data brought.
      const groups = state.proof ? state.proof.groups || {} : {};
      const groupFor = q => { const g = state.proof ? groups[q.id] : q.group; return g === 'work' || g === 'hold' ? { group: g } : {}; };
      const start = state.proof ? state.proof.start : own.proof && own.proof.start;
      const qs = (own.questions || []).map(q => Object.assign({ id: q.id, text: q.text, categories: q.categories || [], key: q.key !== false }, q.about_brand ? { about_brand: true } : {}, q.season ? { season: q.season } : {}, groupFor(q),
        MONITOR.cleanEngines(q.engines) ? { engines: MONITOR.cleanEngines(q.engines) } : {}));
      const known = new Set(qs.map(q => q.id));
      run.forEach(q => { if (!known.has(q.id)) qs.push(Object.assign({ id: q.id, text: q.text, categories: q.tags || [], key: true }, q.season ? { season: q.season } : {})); });
      const file = {
        _comment: 'Brand setup saved from the GEO Engine app for scheduled checks on GitHub. Put it in the root of your copy of the repository (docs/WEEKLY_CHECKS.md). Holds no API keys.',
        format: 'geo-engine-target/1', saved: new Date().toISOString().slice(0, 10),
        brand: Object.assign({ name: BRAND.name, short: BRAND.short || BRAND.name, domain: BRAND.domain || '', aliases: BRAND_NAMES }, BRAND.company_type ? { company_type: BRAND.company_type } : {}, ownWebsite() ? { website: ownWebsite() } : {}, reportLogo() ? { logo: reportLogo() } : {}),
        categories: (own.categories || []).map(c => Object.assign({ id: c.id, label_en: c.label_en, label_de: c.label_de, keywords: c.keywords || [] },
          c.page ? { page: c.page } : {}, c.competitors && c.competitors.length ? { competitors: c.competitors } : {})),
        competitors: COMPETITORS, questions: qs, run_list: run.map(q => q.id),
      };
      if (start) file.proof = { start: start };
      if (own && own.assistants !== undefined) file.assistants = assistantPlan();
      downloadFile('target.json', JSON.stringify(file, null, 2) + '\n', 'application/json');
      toast(L().ui.setup.toastTarget);
    }
    function setupSteps() {
      const S = L().ui.setup;
      const checked = ((own && own.runs) || []).length > 0 || Object.keys(D.demo.results || {}).length > 0;
      return [
        { id: 'brand', title: S.brand, done: true },
        { id: 'keys', title: S.keys, done: connected().length > 0 },
        { id: 'first', title: S.first, done: checked },
      ];
    }
    const setupLeft = () => setupSteps().filter(x => !x.done).length;
    function setupBody() {
      const l = L(); const S = l.ui.setup;
      const steps = setupSteps();
      const done = steps.filter(x => x.done).length;
      const openId = state.setupOpen || (steps.find(x => !x.done) || {}).id;
      const ext = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS.external + '</svg>';
      const bodies = {
        brand: () => '<p>' + esc(S.brandText(BRAND.name || BRAND.short)) + '</p><div class="setup-actions"><button class="btn sm plain" ' + click(() => { set({ setup: false }); startOnboarding(true); }) + '>' + esc(S.brandLink) + '</button></div>',
        keys: () => '<p>' + esc(S.keysText) + '</p><div class="setup-keys">' + connectPanel() + '</div>',
        first: () => '<p>' + esc(S.firstText) + '</p><div class="setup-check">' + checkCard() + '</div>',
      };
      const head = (id, n, title, isDone, opt) => {
        const open = id === openId;
        return '<button class="setup-h" aria-expanded="' + open + '" ' + click(() => set({ setupOpen: open ? '-' : id })) + '>' +
          '<span class="setup-n' + (isDone ? ' done' : '') + (opt ? ' opt' : '') + '">' + (isDone ? ic('check', 14) : opt ? ic('impact', 13) : n) + '</span>' +
          '<span class="t' + (isDone ? ' muted' : '') + '">' + esc(title) + '</span>' + ic(open ? 'up' : 'down', 14) + '</button>';
      };
      const step = (x, n) => '<div class="setup-step' + (x.id === openId ? ' open' : '') + '">' + head(x.id, n + 1, x.title, x.done) +
        (x.id === openId ? '<div class="setup-b">' + bodies[x.id]() + '</div>' : '') + '</div>';
      const repo = MON && MON.github_repo ? 'https://github.com/' + MON.github_repo + '/actions/workflows/monitoring.yml' : '';
      const autoOpen = openId === 'auto';
      const auto = '<div class="setup-step' + (autoOpen ? ' open' : '') + '">' + head('auto', 0, S.auto, false, true) +
        (autoOpen ? '<div class="setup-b"><p>' + esc(S.autoText) + '</p><div class="setup-actions">' +
          '<button class="btn sm" ' + click(saveTargetFile) + '>' + ic('download', 14) + esc(S.autoTarget) + '</button>' +
          '<a class="btn sm plain" target="_blank" rel="noopener noreferrer" href="' + GUIDE_WEEKLY + '">' + esc(S.autoGuide) + ext + '</a>' +
          '<label for="setup-file" class="btn sm plain" style="cursor:pointer">' + ic('upload', 14) + esc(S.autoLoad) + '</label>' +
          '<input id="setup-file" type="file" accept="application/json,.json,application/zip,.zip" class="sr" ' + attr('change', loadMonitoringFile) + '>' +
          '</div>' +
          (state.monitoringMsg === 'error' ? '<span class="s13 warn">' + esc(l.loadMonitoringError) + '</span>' : '') +
          '<details><summary class="s13 muted" style="cursor:pointer">' + esc(S.dev) + '</summary><p class="s13 muted" style="margin-top:6px">' + esc(S.devText) + '</p>' +
          '<div class="setup-actions">' + (repo ? '<a class="btn sm plain" target="_blank" rel="noopener noreferrer" href="' + repo + '">' + esc(S.autoRuns) + ext + '</a>' : '') +
          '<button class="btn sm plain" ' + click(saveRunList) + '>' + ic('download', 14) + esc(S.autoSave) + '</button></div></details></div>' : '') + '</div>';
      return '<div class="setup-prog"><span class="s13 muted">' + esc(S.progress(done, steps.length)) + '</span><div class="bar-t" style="flex-grow:1"><div style="width:' + Math.round(done / steps.length * 100) + '%;background:var(--fg)"></div></div></div>' +
        (done === steps.length ? '<p class="s14 good" style="margin:0;padding:0 20px 12px">' + esc(S.allDone) + '</p>' : '') +
        '<div class="setup-list">' + steps.map(step).join('') + '</div>' +
        '<div class="nav-group" style="padding:14px 20px 2px">' + esc(S.optional) + '</div><div class="setup-list">' + auto + '</div>';
    }
    function setupHtml(enter) {
      const S = L().ui.setup;
      const close = () => { try { window.sessionStorage.setItem(SETUP_KEY, '1'); } catch (e) { /* storage unavailable */ } set({ setup: false }); };
      const allSet = mode === 'own' && setupSteps().every(x => x.done);
      return '<div class="scrim' + (enter ? ' enter' : '') + '" ' + click(close) + '></div>' +
        '<div class="modal setup-modal' + (enter ? ' enter' : '') + '" role="dialog" aria-modal="true" aria-labelledby="setup-title">' +
        '<div class="setup-top"><div><h2 id="setup-title" style="font-size:18px">' + esc(allSet ? S.titleDone : S.title) + '</h2><p class="s13 muted" style="margin:4px 0 0">' + esc(allSet ? S.subDone : S.sub) + '</p></div>' +
        '<button class="icon-btn" data-autofocus aria-label="' + esc(L().ui.close) + '" ' + click(close) + '>' + ic('x', 16) + '</button></div>' +
        setupBody() + companiesSection() +
        (mode === 'own' && own ? (state.resetAsk
          ? '<div class="setup-reset" role="alert"><b>' + esc(S.resetTitle(BRAND.name || BRAND.short)) + '</b><span class="s13">' + esc(S.resetText) + '</span>' +
            '<div class="setup-actions"><button class="btn plain" ' + click(() => set({ resetAsk: false })) + '>' + esc(S.resetCancel) + '</button>' +
            '<button class="btn danger" ' + click(resetOwn) + '>' + esc(S.resetYes) + '</button></div></div>'
          : '') : '') +
        '<div class="setup-foot">' + (mode === 'own' && own && !state.resetAsk ? '<button class="link s13 warn" style="margin-right:auto" ' + click(() => set({ resetAsk: true })) + '>' + esc(S.reset) + '</button>' : '') +
        '<button class="btn plain" ' + click(close) + '>' + esc(S.later) + '</button></div></div>';
    }
    // Start over: this brand's questions, results and radar leave this
    // browser. Keys stay, so the next company can be checked right away.
    function resetOwn() {
      if (RUN.status === 'running') return;
      try {
        window.localStorage.removeItem(OWN_KEY);
        window.localStorage.removeItem('geo-engine:v1:own');
        window.sessionStorage.removeItem('geo-engine:setup-later');
      } catch (e) { /* storage unavailable */ }
      own = null;
      resetVolatile();
      mode = 'own'; saveMode('own');
      const next = parkedList()[0];
      if (next && unpark(next.id)) boot(); else startOnboarding();
    }
    function companiesSection() {
      const C = L().ui.companies;
      const parked = parkedList();
      const row = (name, on, act) => '<div class="co-row"><span class="co-name">' + (on ? ic('check', 14) : '<span style="width:14px"></span>') + '<b>' + esc(name) + '</b>' + (on ? '<span class="small muted">' + esc(C.active) + '</span>' : '') + '</span>' + (act || '') + '</div>';
      return '<div class="nav-group" style="padding:14px 20px 2px">' + esc(C.title) + '</div><div class="co-list">' +
        (own ? row(own.brand.short || own.brand.name, mode === 'own') : '') +
        parked.map(x => row(x.name, false, '<button class="btn sm plain" ' + click(() => switchCompany(x.id)) + '>' + esc(C.open) + '</button>')).join('') +
        '<div class="setup-actions" style="padding:6px 0 0"><button class="btn sm plain" ' + click(addCompany) + '>+ ' + esc(C.add) + '</button>' +
        (own ? '<button class="btn sm plain" ' + click(saveBackup) + '>' + ic('download', 14) + esc(C.save) + '</button>' : '') +
        '<label for="co-load" class="btn sm plain" style="cursor:pointer">' + ic('upload', 14) + esc(C.load) + '</label><input id="co-load" type="file" accept="application/json,.json" class="sr" ' + attr('change', loadBackup) + '></div>' +
        '<span class="small muted">' + esc(C.note) + '</span></div>';
    }
    function openSetup() { set({ setup: true, setupOpen: null, resetAsk: false, palette: false, navOpen: false, fx: 'setup' }); }

    // ---------- Shell helpers ----------
    const LOGO = '<svg width="18" height="18" viewBox="0 0 32 32" fill="none"><path d="M9 16a7 7 0 1 0 7-7" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/><circle cx="16" cy="16" r="2.8" fill="currentColor"/></svg>';
    const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl ';
    function switchToDemo() { if (mode !== 'demo') { mode = 'demo'; saveMode('demo'); boot(); } }
    function switchToOwn() {
      if (mode !== 'own') { if (own) { mode = 'own'; saveMode('own'); boot(); } else if (parkedList().length) switchCompany(parkedList()[0].id); else startOnboarding(); } else startOnboarding(true);
    }
    function companySwitch() {
      const parked = parkedList();
      if (!parked.length && !own) return '';  // demo without a company of one's own: the demo switch is enough
      const C = L().ui.companies;
      const cur = own ? [{ id: '', name: own.brand.short || own.brand.name }] : [];
      return '<label for="co-switch" class="sr">' + esc(C.switchLabel) + '</label><select id="co-switch" class="co-switch" ' + attr('change', e => { if (e.target.value === '+') addCompany(); else if (e.target.value === 'load') { e.target.value = ''; const f = document.getElementById('co-load-side'); if (f) f.click(); } else if (e.target.value) switchCompany(e.target.value); }) + '>' +
        cur.concat(parked).map(x => '<option value="' + esc(x.id) + '"' + (x.id === '' && mode === 'own' ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') +
        '<option value="+">+ ' + esc(C.add) + '</option><option value="load">' + esc(C.load) + '</option></select>' +
        '<input id="co-load-side" type="file" accept="application/json,.json" class="sr" tabindex="-1" aria-hidden="true" ' + attr('change', loadBackup) + '>';
    }
    function themeClick() { const t = toggleTheme(); render(); toast(L().ui.toastTheme(t)); }
    // The menu button opens the sidebar as a drawer on small screens and
    // hides or shows it on wide ones (remembered), so it always does something.
    let navHidden = false;
    try { navHidden = window.localStorage.getItem('geo-engine:nav-hidden') === '1'; } catch (e) { /* storage unavailable */ }
    function toggleNav() {
      if (window.matchMedia('(max-width: 999px)').matches) { set({ navOpen: !state.navOpen }); return; }
      navHidden = !navHidden;
      try { window.localStorage.setItem('geo-engine:nav-hidden', navHidden ? '1' : '0'); } catch (e) { /* storage unavailable */ }
      render();
    }
    function openPalette() { set({ palette: true, palQuery: '', palSel: 0, help: false, navOpen: false, fx: 'palette' }); }
    function sideSetup() {
      const S = L().ui.setup;
      if (mode === 'demo') return '<button class="side-cta" data-x="setup" ' + click(switchToOwn) + '>' + ic('run', 16) + '<span>' + esc(S.demoCta) + '</span>' + ic('chevron', 14) + '</button>';
      const steps = setupSteps(); const done = steps.filter(x => x.done).length;
      const B = L().ui.companies;
      const remind = backupDue() ? '<button class="side-hint backup-due" data-tt="' + esc(B.dueTip(lastBackup().slice(0, 10))) + '" ' +
        click(() => { saveBackup(); render(); toast(B.saved); }) + '>' + ic('download', 15) + '<span>' + esc(B.due) + '</span></button>' : '';
      if (done === steps.length) return remind + '<button class="side-hint" ' + click(openSetup) + '>' + ic('settings', 15) + '<span>' + esc(S.settings) + '</span></button>';
      return remind + '<button class="side-cta" data-x="setup" ' + click(openSetup) + '>' + CH.ring(Math.round(done / steps.length * 100), { size: 22, stroke: 3, color: 'var(--fg)', unit: '', label: S.progress(done, steps.length) }).replace(/<text[\s\S]*?<\/text>/, '') +
        '<span>' + esc(S.nav) + '</span><span class="nav-count">' + done + '/' + steps.length + '</span></button>';
    }
    function openQuestion(id) { set({ drawerQ: id, palette: false, fx: state.drawerQ ? null : 'drawer' }); }

    // Small numbers next to nav items: what needs attention on that page.
    function navCounts(ctx) {
      const l = L();
      const S = D.demo.cited_sources || [];
      const targets = S.filter(c => c.present === false).length;
      const high = D.audit.filter(a => a.priority === 'high' && !state.auditDone[a.id]).length;
      const ph = allBlocksList().filter(b => b.placeholder).length;
      return {
        questions: ctx.gapQs.length ? { n: ctx.gapQs.length, warn: true, tip: l.ui.bannerGaps(ctx.gapQs.length) } : null,
        radar: radarStrong() ? { n: radarStrong(), tip: l.ui.radar.navTip(radarStrong()) } : null,
        sources: targets ? { n: targets, tip: l.srcStatTargets + ': ' + targets } : null,
        website: high ? { n: high, warn: true, tip: l.webStatHigh + ': ' + high } : null,
        library: ph ? { n: ph, tip: l.libNeedsContent + ': ' + ph } : null,
      };
    }

    // Status chip for one engine's result: icon-like dot + label (+ rank).
    function chip(st, short) {
      const l = L();
      const k = st.k;
      const label = short ? (l.ui.chip[k] || '–') : l.dot[k];
      const sw = { cited: 'var(--st-cited)', mentioned: 'var(--st-mentioned)', absent: 'var(--st-absent)', notrun: 'var(--st-none)', inactive: 'var(--st-none)' }[k];
      const share = st.s ? l.ui.shareOf(st.s[0], st.s[1]) : '';
      return '<span class="chip ' + k + '" data-x="st.' + k + '"' + (short ? ' data-tt="' + esc(l.dot[k] + (st.p ? ' · ' + l.ui.position + ' ' + st.p : '') + (share ? ' · ' + share : '')) + '"' : '') + '><span class="swatch" style="background:' + sw + ';border-radius:50%"></span>' + esc(label) +
        (st.p ? '<span class="p">#' + st.p + '</span>' : '') + (st.s ? '<span class="p">' + st.s[0] + '/' + st.s[1] + '</span>' : '') + '</span>';
    }

    // ---------- Products and topics ----------
    // The switch in the top bar: all topics, or one in focus.
    function focusSwitch() {
      const cats = ALL_D.categories || [];
      if (cats.length < 2 && mode !== 'own') return '';
      const P = L().ui.products;
      const label = c => state.lang === 'de' ? (c.label_de || c.label_en) : (c.label_en || c.label_de);
      // Phones show the select only 112px wide: the long label would be cut off.
      const narrow = () => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 720px)').matches;
      return '<label class="focus-sw" data-x="focus"><span class="sr">' + esc(P.focus) + '</span><select ' + attr('change', e => {
        const v = e.target.value;
        if (v === '__edit') { e.target.value = FOCUS || ''; set({ products: (ALL_D.categories || []).map(c => ({ id: c.id, name: label(c), page: c.page || '', competitors: (c.competitors || []).join(', ') })) }); return; }
        saveFocus(v || null); boot({ tab: state.tab });
      }) + '><option value="">' + esc(narrow() ? P.allShort : P.all) + '</option>' +
        cats.map(c => '<option value="' + esc(c.id) + '"' + (c.id === FOCUS ? ' selected' : '') + '>' + esc(label(c)) + '</option>').join('') +
        (mode === 'own' ? '<option value="__edit">' + esc(P.edit) + '</option>' : '') + '</select></label>';
    }
    // While one is in focus, every page says so and offers the way back.
    function focusBar() {
      if (!FOCUS_CAT) return '';
      const P = L().ui.products;
      const name = state.lang === 'de' ? (FOCUS_CAT.label_de || FOCUS_CAT.label_en) : (FOCUS_CAT.label_en || FOCUS_CAT.label_de);
      // "Write a better version" of the product page, one click from here.
      const known = (D.pages || []).find(x => x.url && MONITOR.samePage(x.url, FOCUS_CAT.page));
      const g = { url: FOCUS_CAT.page, missing: known ? known.missing : [] };
      const write = mode === 'own' && !!FOCUS_CAT.page && !!rewriteEngine();
      const page = FOCUS_CAT.page ? '<a class="link" target="_blank" rel="noopener noreferrer" href="' + esc(FOCUS_CAT.page) + '">' + esc(FOCUS_CAT.page.replace(/^https?:\/\//, '').slice(0, 60)) + '</a>' : '';
      return '<div class="focus-bar"><span>' + esc(P.inFocus(name, '')) + (page ? ' ' + esc(P.page) + ': ' + page : '') + '</span>' +
        (write ? '<button class="btn sm plain" style="margin-left:auto" data-tt="' + esc(L().ui.rewrite.cost(engineName(rewriteEngine()))) + '" ' + click(() => state.rewriteOpen === g.url ? set({ rewriteOpen: null }) : state.rewrites[g.url] ? set({ rewriteOpen: g.url }) : rewritePage(g)) + '>' + ic('write', 13) + esc(state.rewriteOpen === g.url && state.rewrites[g.url] ? L().ui.rewrite.close : state.rewrites[g.url] ? L().ui.rewrite.show : L().ui.rewrite.btn) + '</button>' : '') +
        '<button class="link s13"' + (write ? '' : ' style="margin-left:auto"') + ' ' + click(() => { saveFocus(null); boot({ tab: state.tab }); }) + '>' + esc(P.showAll) + '</button>' + (write ? rewritePanel(g) : '') + '</div>';
    }
    // Edit products and topics: name, the page that should answer for it, its competitors.
    function productsHtml(enter) {
      const P = L().ui.products;
      const close = () => set({ products: null });
      const rows = state.products.map((r, i) => {
        const upd = (k, v) => { const list = state.products.slice(); list[i] = Object.assign({}, list[i], { [k]: v }); state.products = list; };
        return '<div class="prod-row"><label class="s13"><span>' + esc(P.name) + '</span><input type="text" maxlength="80" value="' + esc(r.name) + '" ' + attr('input', e => upd('name', e.target.value)) + '></label>' +
          '<label class="s13"><span>' + esc(P.page) + '</span><input type="url" maxlength="300" placeholder="https://…" value="' + esc(r.page) + '" ' + attr('input', e => upd('page', e.target.value)) + '></label>' +
          '<label class="s13"><span>' + esc(P.comps) + '</span><input type="text" maxlength="400" placeholder="' + esc(P.compsPh) + '" value="' + esc(r.competitors) + '" ' + attr('input', e => upd('competitors', e.target.value)) + '></label></div>';
      }).join('');
      return '<div class="scrim' + (enter ? ' enter' : '') + '" ' + click(close) + '></div>' +
        '<div class="modal setup-modal' + (enter ? ' enter' : '') + '" role="dialog" aria-modal="true" aria-labelledby="prod-title">' +
        '<div class="setup-top"><div><h2 id="prod-title" style="font-size:18px">' + esc(P.title) + '</h2><p class="s13 muted" style="margin:4px 0 0">' + esc(P.sub) + '</p></div>' +
        '<button class="icon-btn" data-autofocus aria-label="' + esc(L().ui.close) + '" ' + click(close) + '>' + ic('x', 16) + '</button></div>' +
        '<div class="prod-list">' + rows + '</div>' +
        '<div class="setup-foot"><button class="btn plain" ' + click(close) + '>' + esc(P.cancel) + '</button><button class="btn" ' + click(saveProducts) + '>' + esc(P.save) + '</button></div></div>';
    }
    function saveProducts() {
      if (mode !== 'own' || !own || !state.products) return;
      const clean = v => String(v || '').trim();
      state.products.forEach(r => {
        const c = own.categories.find(x => x.id === r.id);
        if (!c) return;
        if (clean(r.name)) { c.label_en = clean(r.name); c.label_de = clean(r.name); }
        const page = normalizePage(r.page);
        if (page) c.page = page; else delete c.page;
        const comps = clean(r.competitors).split(/[,;\n]/).map(clean).filter(Boolean);
        if (comps.length) c.competitors = [...new Set(comps)]; else delete c.competitors;
      });
      // New competitors change what the stored answers name: count them again.
      own.runs = MONITOR.redetect(own.runs || [], BRAND_NAMES, competitorsOf(own));
      applyRows(); saveOwn(own);
      state.products = null;
      boot({ tab: state.tab });
      toast(L().ui.products.saved);
    }

    // ---------- Overlays: question drawer, command palette, shortcut help ----------
    function overlays(fx) {
      let html = '';
      if (state.products) html += productsHtml(fx === 'products');
      if (state.drawerQ) html += drawerHtml(fx === 'drawer');
      if (state.palette) html += paletteHtml(fx === 'palette');
      if (state.help) html += helpHtml(fx === 'help');
      if (state.setup) html += setupHtml(fx === 'setup');
      return html;
    }

    // The list the drawer's prev/next buttons walk through: the rows visible on
    // the Questions page if that's where we are, otherwise all active questions.
    let visibleQs = [];
    function drawerList() { return state.tab === 'questions' && visibleQs.length ? visibleQs : allQ().filter(isActive); }

    function drawerHtml(enter) {
      const l = L();
      const q = allQ().find(x => x.id === state.drawerQ);
      if (!q) return '';
      const list = drawerList();
      const i = list.findIndex(x => x.id === q.id);
      const go = d => () => { const n = list[i + d]; if (n) set({ drawerQ: n.id, qSel: state.tab === 'questions' ? i + d : state.qSel }); };
      const act = isActive(q);
      const ans = (ANSWERS[q.id] || []).map(a => Object.assign({ qid: q.id }, a));
      const cards = ENGINES.map(e => '<div class="eng-card"><span class="name"><span class="swatch" style="background:var(--viz-' + (ENGINES.indexOf(e) + 1) + ')"></span>' + esc(e.name) + '</span>' + chip(status(q, e.id)) + '</div>').join('');
      const meta = '<dl class="kv"><dt>' + esc(l.ui.topics) + '</dt><dd>' + esc(catLabels(q.tags)) + '</dd>' +
        '<dt>' + esc(l.ui.kind) + '</dt><dd>' + esc(q.key ? l.metaKey : q.custom ? l.metaCustom : l.metaManual) + '</dd>' +
        (q.comp ? '<dt>' + esc(l.ui.compInstead) + '</dt><dd>' + esc(q.comp) + '</dd>' : '') +
        (mode === 'own' && (own.questions || []).some(x => x.id === q.id) ? '<dt>' + esc(l.ui.runs.askedBy) + '</dt><dd class="q-engines">' + ENGINES.map(e => {
          const on = !q.engines || q.engines.indexOf(e.id) !== -1;
          return '<button class="tag-btn' + (on ? ' on' : '') + '" aria-pressed="' + on + '" ' + click(() => toggleQuestionEngine(q.id, e.id)) + '>' + esc(e.name) + '</button>';
        }).join('') + '</dd>' : '') + '</dl>';
      const gap = isGap(q);
      return '<div class="scrim' + (enter ? ' enter' : '') + '" ' + click(() => set({ drawerQ: null })) + '></div>' +
        '<aside class="drawer' + (enter ? ' enter' : '') + '" role="dialog" aria-modal="true" aria-labelledby="drawer-title">' +
        '<div class="drawer-h"><div class="t"><span class="small muted">' + esc(q.key ? l.keyQ : l.tabs.questions) + (list.length ? ' · ' + (i + 1) + ' / ' + list.length : '') + '</span>' +
        '<h2 id="drawer-title">' + esc(qShown(q)) + '</h2>' + qAsked(q) + '</div>' +
        '<div class="drawer-nav"><button class="icon-btn" aria-label="' + esc(l.ui.prevQ) + '" data-tt="' + esc(l.ui.prevQ + ' (K)') + '" ' + (i > 0 ? click(go(-1)) : 'disabled') + '>' + ic('up', 16) + '</button>' +
        '<button class="icon-btn" aria-label="' + esc(l.ui.nextQ) + '" data-tt="' + esc(l.ui.nextQ + ' (J)') + '" ' + (i < list.length - 1 ? click(go(1)) : 'disabled') + '>' + ic('down', 16) + '</button>' +
        '<button class="icon-btn" data-autofocus aria-label="' + esc(l.ui.close) + '" data-tt="' + esc(l.ui.close + ' (Esc)') + '" ' + click(() => set({ drawerQ: null })) + '>' + ic('x', 16) + '</button></div></div>' +
        '<div class="drawer-b"><div style="display:flex;flex-direction:column;gap:8px"><h3>' + esc(l.ui.status) + '</h3><div class="eng-cards">' + cards + '</div></div>' + meta +
        '<div style="display:flex;flex-direction:column;gap:10px"><h3>' + esc(l.ui.answers) + '</h3>' +
        (ans.length ? '<div class="legend"><span><mark class="m-brand">' + esc(l.answerKeyBrand) + '</mark></span><span><mark class="m-comp">' + esc(l.answerKeyComp) + '</mark></span></div>' + answerItems(ans)
          : '<p class="s13 muted" style="margin:0">' + esc(l.ui.noAnswers) + '</p>') + '</div></div>' +
        '<div class="drawer-f">' +
        (act ? '<button class="btn' + (gap ? '' : ' plain') + '" ' + click(() => openDraft(q.id)) + '>' + ic('write', 15) + esc(gap ? l.actClose : l.actExpand) + '</button>' : '') +
        '<button class="btn plain" ' + click(() => toggleActive(q)) + '>' + esc(act ? l.ui.toggleOff : l.actActivate) + '</button>' +
        '</div></aside>';
    }

    // Command palette: pages, actions and every question, filtered by words.
    function paletteItems() {
      const l = L();
      const words = state.palQuery.toLowerCase().split(/\s+/).filter(Boolean);
      const hit = t => words.every(w => t.toLowerCase().indexOf(w) !== -1);
      const pages = ['overview'].concat(GROUPS.monitor, GROUPS.improve).map(id => ({
        group: l.ui.palPages, icon: id, label: l.tabs[id], hint: GROUP_OF[id] ? l.groups[GROUP_OF[id]] : '', run: () => set({ tab: id, palette: false })
      }));
      const actions = [
        { icon: 'help', label: l.explainLabel, hint: 'E', run: () => { set({ palette: false }); toggleExplain(); } },
        { icon: isDark() ? 'sun' : 'moon', label: isDark() ? l.ui.actLight : l.ui.actDark, hint: 'T', run: () => { set({ palette: false }); themeClick(); } },
        { icon: 'globe2', label: l.ui.actLang, hint: state.lang === 'en' ? 'DE' : 'EN', run: () => set({ lang: state.lang === 'en' ? 'de' : 'en', palette: false }) },
        { icon: 'write', label: l.ui.actWrite, run: () => set({ tab: 'write', palette: false }) },
        mode === 'demo' ? { icon: 'swap', label: l.ui.actOwn, run: () => { state.palette = false; switchToOwn(); } } : { icon: 'swap', label: l.ui.actDemo, run: () => { state.palette = false; switchToDemo(); } },
        mode === 'own' ? { icon: 'library', label: l.ui.actSetup, run: () => { state.palette = false; switchToOwn(); } } : null,
        mode === 'own' ? { icon: 'run', label: l.ui.setup.title, run: openSetup } : null,
        { icon: 'keyboard', label: l.ui.actHelp, hint: '?', run: () => set({ palette: false, help: true, fx: 'help' }) },
      ].filter(Boolean).map(a => Object.assign({ group: l.ui.palActions }, a));
      const qs = allQ().map(q => ({
        group: l.ui.palQuestions, icon: 'questions', label: qShown(q), also: q.text, hint: isGap(q) ? l.missingShort(absentCount(q), answeredCount(q)) : '', warn: isGap(q),
        run: () => set({ tab: 'questions', drawerQ: q.id, palette: false, fx: 'drawer' })
      }));
      const out = pages.concat(actions).filter(x => hit(x.label + ' ' + (x.hint || '')));
      return out.concat(qs.filter(x => words.length ? hit(x.label + ' ' + x.also) : false).slice(0, 12));
    }
    function paletteHtml(enter) {
      const l = L();
      const items = paletteItems();
      const sel = Math.max(0, Math.min(state.palSel, items.length - 1));
      let lastGroup = '';
      const list = items.map((it, n) => {
        const head = it.group !== lastGroup ? '<div class="pal-group">' + esc(it.group) + '</div>' : '';
        lastGroup = it.group;
        return head + '<button class="pal-item' + (n === sel ? ' sel' : '') + '" role="option" id="pal-opt-' + n + '" aria-selected="' + (n === sel) + '" tabindex="-1" ' + click(it.run) + '>' +
          ic(it.icon, 16) + '<span class="t">' + esc(it.label) + '</span>' + (it.hint ? '<span class="hint' + (it.warn ? ' warn' : '') + '">' + esc(it.hint) + '</span>' : '') + '</button>';
      }).join('');
      return '<div class="scrim' + (enter ? ' enter' : '') + '" ' + click(() => set({ palette: false })) + '></div>' +
        '<div class="palette' + (enter ? ' enter' : '') + '" role="dialog" aria-modal="true" aria-label="' + esc(l.ui.search) + '">' +
        '<div class="pal-in">' + ic('search', 18) + '<input id="pal-input" type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant="pal-opt-' + sel + '" autocomplete="off" spellcheck="false" placeholder="' + esc(l.ui.palPh) + '" value="' + esc(state.palQuery) + '" ' +
        attr('input', e => set({ palQuery: e.target.value, palSel: 0 })) + ' ' + attr('keydown', e => paletteKey(e, items, sel)) + '><span class="kbd">Esc</span></div>' +
        '<div class="pal-list" id="pal-list" role="listbox">' + (list || '<div class="empty">' + esc(l.ui.palEmpty) + '</div>') + '</div>' +
        '<div class="pal-foot"><span><span class="kbd">↑</span><span class="kbd">↓</span>' + esc(l.ui.palNav) + '</span><span><span class="kbd">↵</span>' + esc(l.ui.palOpen) + '</span><span><span class="kbd">Esc</span>' + esc(l.ui.palClose) + '</span></div></div>';
    }
    function paletteKey(e, items, sel) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = items.length;
        if (n) set({ palSel: (sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (items[sel]) items[sel].run();
      }
    }

    function helpHtml(enter) {
      const l = L();
      const k = s => s.split(' ').map(x => '<kbd>' + esc(x) + '</kbd>').join('');
      const rows = [
        [l.ui.keySearch, k(MOD.trim() + ' K')], [l.ui.keyGo, k('G') + '<span class="small muted">' + esc(l.ui.keyThen) + '</span>' + k('O')],
        [l.ui.keyNav, k('J K')], [l.ui.keyOpen, k('↵')], [l.ui.keyFilter, k('/')], [l.ui.keyTheme, k('T')], [l.explainLabel, k('E')], [l.ui.keyEsc, k('Esc')], [l.ui.keyHelp, k('?')],
      ].map(r => '<dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd>').join('');
      return '<div class="scrim' + (enter ? ' enter' : '') + '" ' + click(() => set({ help: false })) + '></div>' +
        '<div class="modal' + (enter ? ' enter' : '') + '" role="dialog" aria-modal="true" aria-labelledby="help-title">' +
        '<div style="display:flex;align-items:center;justify-content:space-between"><h2 id="help-title" style="font-size:16px">' + esc(l.ui.shortcuts) + '</h2>' +
        '<button class="icon-btn" data-autofocus aria-label="' + esc(l.ui.close) + '" ' + click(() => set({ help: false })) + '>' + ic('x', 16) + '</button></div>' +
        '<dl class="keys" style="margin:0">' + rows + '</dl></div>';
    }

    // ---------- Keyboard ----------
    const GO_KEYS = { o: 'overview', q: 'questions', a: 'radar', c: 'runs', s: 'sources', i: 'impact', w: 'website', e: 'write', l: 'library' };
    let gPressed = 0;
    onKey = e => {
      const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (state.palette) set({ palette: false }); else openPalette(); return; }
      if (state.deck && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const n = deckSlides().length;
        if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.target.closest('button, a'))) { e.preventDefault(); set({ deckAt: Math.min(n - 1, state.deckAt + 1) }); return; }
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); set({ deckAt: Math.max(0, state.deckAt - 1) }); return; }
        if (e.key.toLowerCase() === 'f') { deckFull(); return; }
        if (e.key === 'Escape') { if (!document.fullscreenElement) set({ deck: false }); return; }
      }
      if (e.key === 'Escape') {
        if (state.palette) set({ palette: false });
        else if (state.help) set({ help: false });
        else if (state.setup) { try { window.sessionStorage.setItem(SETUP_KEY, '1'); } catch (err) { /* storage unavailable */ } set({ setup: false }); }
        else if (state.drawerQ) set({ drawerQ: null });
        else if (state.navOpen) set({ navOpen: false });
        else if (typing && e.target.type === 'search') { e.target.blur(); }
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || state.palette) return;
      const key = e.key.toLowerCase();
      if (gPressed && Date.now() - gPressed < 1200 && GO_KEYS[key]) { gPressed = 0; e.preventDefault(); set({ tab: GO_KEYS[key] }); return; }
      gPressed = key === 'g' ? Date.now() : 0;
      if (e.key === '?') { e.preventDefault(); set({ help: !state.help, fx: state.help ? null : 'help' }); return; }
      if (state.help || state.setup) return;
      if (key === 't') { e.preventDefault(); themeClick(); return; }
      if (key === 'e') { e.preventDefault(); toggleExplain(); return; }
      if (e.key === '/') {
        const f = root.querySelector('[data-filter]');
        e.preventDefault();
        if (f) f.focus(); else openPalette();
        return;
      }
      if (key === 'j' || key === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const d = key === 'j' || e.key === 'ArrowDown' ? 1 : -1;
        if (state.drawerQ) {
          const list = drawerList(); const i = list.findIndex(x => x.id === state.drawerQ); const n = list[i + d];
          if (n) { e.preventDefault(); set({ drawerQ: n.id, qSel: state.tab === 'questions' ? i + d : state.qSel }); }
        } else if (state.tab === 'questions' && visibleQs.length && (key === 'j' || key === 'k')) {
          e.preventDefault();
          set({ qSel: Math.max(0, Math.min(visibleQs.length - 1, state.qSel + d)) });
        }
        return;
      }
      if (e.key === 'Enter' && state.tab === 'questions' && !state.drawerQ && visibleQs[state.qSel] && !(e.target.closest && e.target.closest('button, a'))) {
        e.preventDefault(); openQuestion(visibleQs[state.qSel].id);
      }
    };

    // ---------- Root render ----------
    function render() {
      // Keep focus (and caret) across re-renders. Every click re-renders the
      // whole app, which used to drop keyboard focus back to <body> after any
      // button press -- keyboard users had to tab from the top again.
      // Inputs are matched by id; anything else by its label + position.
      const focusKey = captureFocus();
      handlers = [];
      const l = L();
      if (state.deck && INS) { root.innerHTML = deckHtml(); window.scrollTo(0, 0); return; }
      if (state.report && INS) { root.innerHTML = reportHtml(); window.scrollTo(0, 0); return; }

      const keyQs = QUESTIONS.filter(q => q.key && !q.about);
      let totalHits = 0;
      const kpis = ENGINES.map(e => { const h = keyQs.filter(q => isHit(status(q, e.id).k)).length; totalHits += h; return { name: e.name, pct: pct(h, keyQs.length) }; });
      const activeQs = allQ().filter(isActive);
      const ctx = {
        // Only engines that answered count (one never asked isn't "absent").
        kpis, nowPct: pct(totalHits, keyQs.length * Math.max(1, ENGINES.filter(e => keyQs.some(q => q.r && q.r[e.id][0] !== 'notrun')).length)),
        gapQs: activeQs.filter(isGap), fullGapCount: activeQs.filter(isFullGap).length
      };

      // No answers yet (website results or blocks don't count): the checklist,
      // not a dashboard of zeros that says "no open gaps".
      const isFreshOwn = mode === 'own' && !HAS_RUNS && Object.keys(D.demo.results || {}).length === 0;
      const views = {
        overview: isFreshOwn ? viewGettingStarted : viewOverview, questions: viewQuestions, radar: viewRadar, runs: viewRuns, sources: viewSources, website: viewWebsite, impact: viewImpact, library: viewLibrary,
        write: viewWrite
      };
      document.documentElement.lang = state.lang;
      document.documentElement.classList.toggle('explain', EXPLAIN.on);
      const fx = state.fx;
      state.fx = null;
      const curGroup = GROUP_OF[state.tab];
      const counts = navCounts(ctx);
      const navItem = id => '<button class="nav-item' + (state.tab === id ? ' on' : '') + '" data-x="tab.' + id + '"' + (state.tab === id ? ' aria-current="page"' : '') + ' ' + click(() => set({ tab: id, navOpen: false })) + '>' +
        ic(id) + '<span>' + esc(l.tabs[id]) + '</span>' +
        (counts[id] ? '<span class="nav-count' + (counts[id].warn ? ' warn' : '') + '" data-tt="' + esc(counts[id].tip) + '">' + counts[id].n + '</span>' : '') + '</button>';
      const nav = navItem('overview') + Object.keys(GROUPS).map(g => '<div class="nav-group">' + esc(l.groups[g]) + '</div>' + GROUPS[g].map(navItem).join('')).join('');
      // One compact control instead of three separate ones: clicking your own
      // brand's button when it's already active reopens the setup editor,
      // instead of a dedicated extra "Edit setup" link next to it.
      const modeSwitch = '<div class="lang" role="group" aria-label="Mode" data-x="mode">' +
        '<button class="' + (mode === 'demo' ? 'on' : '') + '" aria-pressed="' + (mode === 'demo') + '" ' + click(switchToDemo) + '>' + esc(l.modeDemo) + '</button>' +
        '<button class="' + (mode === 'own' ? 'on' : '') + '" aria-pressed="' + (mode === 'own') + '" ' + click(switchToOwn) + '>' + esc(own ? own.brand.short : l.modeOwn) + '</button></div>';
      const langSwitch = '<div class="lang" role="group" aria-label="Language" data-x="lang">' +
        '<button class="' + (state.lang === 'en' ? 'on' : '') + '" aria-pressed="' + (state.lang === 'en') + '" ' + click(() => set({ lang: 'en' })) + '>EN</button>' +
        '<button class="' + (state.lang === 'de' ? 'on' : '') + '" aria-pressed="' + (state.lang === 'de') + '" ' + click(() => set({ lang: 'de' })) + '>DE</button></div>';
      const themeLabel = isDark() ? l.ui.actLight : l.ui.actDark;
      const sidebar = '<aside class="side" id="sidenav" aria-label="' + esc(l.sections) + '">' +
        sideBrand(l) +
        '<button class="search-btn" data-x="search" ' + click(openPalette) + '>' + ic('search', 15) + '<span>' + esc(l.ui.search) + '</span><span class="kbd">' + MOD + 'K</span></button>' +
        '<nav class="nav">' + nav + '</nav>' +
        '<div class="side-foot">' + sideSetup() + companySwitch() + modeSwitch +
        '<button class="side-hint" ' + click(() => set({ help: true, fx: 'help' })) + '>' + ic('keyboard', 15) + '<span>' + esc(l.ui.shortcuts) + '</span><span class="kbd" style="margin-left:auto">?</span></button></div></aside>';
      const topbar = '<header class="topbar">' +
        '<button class="icon-btn menu-btn" data-x="menu" aria-label="' + esc(l.ui.menu) + '" aria-controls="sidenav" aria-expanded="' + (window.matchMedia('(max-width: 999px)').matches ? state.navOpen : !navHidden) + '" ' + click(toggleNav) + '>' + ic('menu', 18) + '</button>' +
        '<div class="crumbs">' + (curGroup ? '<span class="crumb-group">' + esc(l.groups[curGroup]) + '</span><span class="crumb-group">' + ic('chevron', 13) + '</span>' : '') + '<b data-x="tab.' + state.tab + '">' + esc(l.tabs[state.tab]) + '</b></div>' +
        '<div class="right">' + (navigator.onLine === false ? '<span class="offline-pill" data-tt="' + esc(l.ui.offlineTip) + '">' + esc(l.ui.offline) + '</span>' : '') + focusSwitch() + langSwitch +
        '<button class="icon-btn explain-btn' + (EXPLAIN.on ? ' on' : '') + '" aria-pressed="' + EXPLAIN.on + '" aria-label="' + esc(l.explainLabel) + '" data-x="explain" data-tt="' + esc(l.explainLabel + ' (E)') + '" ' + click(toggleExplain) + '>' + ic('help', 17) + '</button>' +
        '<button class="icon-btn theme-btn" data-x="theme" aria-label="' + esc(themeLabel) + '" data-tt="' + esc(themeLabel + ' (T)') + '" ' + click(themeClick) + '>' + ic(isDark() ? 'sun' : 'moon', 17) + '</button>' +
        '<button class="icon-btn" data-x="search" aria-label="' + esc(l.ui.search) + '" data-tt="' + esc(l.ui.search + ' (' + MOD + 'K)') + '" ' + click(openPalette) + '>' + ic('search', 17) + '</button></div></header>';
      root.innerHTML =
        '<a class="skip" href="#main">' + esc(state.lang === 'de' ? 'Zum Inhalt springen' : 'Skip to content') + '</a>' +
        '<div class="shell' + (state.navOpen ? ' nav-open' : '') + (navHidden ? ' nav-hidden' : '') + '">' + sidebar +
        '<div class="content">' + topbar +
        '<main id="main" tabindex="-1"><div' + (fx === 'page' ? ' class="page-in"' : '') + '>' + focusBar() + withH1(views[state.tab](ctx), l.tabs[state.tab]) + '</div></main></div></div>' +
        (state.navOpen ? '<div class="scrim nav-scrim" ' + click(() => set({ navOpen: false })) + '></div>' : '') +
        overlays(fx);

      // A freshly opened overlay takes focus; otherwise keep it where it was.
      if (fx === 'palette') { const i = document.getElementById('pal-input'); if (i) i.focus(); }
      else if (fx === 'drawer' || fx === 'help' || fx === 'setup') { const c = root.querySelector('[data-autofocus]'); if (c) c.focus(); }
      else restoreFocus(focusKey);
      const sel = root.querySelector('.pal-item.sel, .qrow.sel');
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
    }

    // Open the setup popup while steps are missing, once per browser session.
    let later = false;
    try { later = window.sessionStorage.getItem(SETUP_KEY) === '1'; } catch (e) { /* storage unavailable */ }
    // Not over the start page: before the first answers it shows the same checklist.
    const startPage = state.tab === 'overview' && !HAS_RUNS && Object.keys(D.demo.results || {}).length === 0;
    if (mode === 'own' && !later && !startPage && setupLeft() > 0) Object.assign(state, { setup: true, fx: 'setup' });
    window.__geoRender = render;
    if (!window.__geoNetBound) { window.__geoNetBound = true; ['online', 'offline'].forEach(t => window.addEventListener(t, () => window.__geoRender())); }
    render();
    if (AUTO_CHECK) { AUTO_CHECK = false; startCheck(); }
    else if (AUTO_SITE && RUN.status !== 'running') { AUTO_SITE = false; checkSite(); }
  }

  // ---------- Boot dispatch ----------
  if (mode === 'own' && !own && parkedList().length) unpark(parkedList()[0].id);
  if (mode === null || (mode === 'own' && !own)) { startOnboarding(); }
  else { boot(); }
})();
