/*
 * GEO Engine in-browser monitoring: ask the AI assistants straight from the
 * visitor's browser, with the visitor's own API keys.
 *
 * The browser counterpart of monitoring/run.py + mention_detection.py +
 * scripts/export_monitoring.py, kept to the same rules so a run started here
 * and one started on GitHub give the same results. Keys go only to the
 * provider's own API (the page's CSP allows exactly those three hosts) and
 * are never written anywhere else.
 *
 * Loaded as a plain <script> (window.GEO_MONITOR) and as a CommonJS module
 * under Node for tests (tests/monitor.test.js). The network part takes a
 * fetch function as a parameter, so tests run without any network.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else root.GEO_MONITOR = mod;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ENGINE_ORDER = ['claude', 'gpt', 'gemini'];
  const MAX_ANSWER_CHARS = 6000;
  // Same list as KNOWN_KINDS in scripts/export_monitoring.py (tests/test_export_monitoring.py checks it).
  // Best effort: any other domain is "portal".
  const KNOWN_KINDS = { 'wikipedia.org': 'wiki', 'wikidata.org': 'wiki', 'linkedin.com': 'social', 'twitter.com': 'social', 'x.com': 'social', 'youtube.com': 'social', 'facebook.com': 'social', 'instagram.com': 'social', 'xing.com': 'social', 'reddit.com': 'community', 'quora.com': 'community', 'stackoverflow.com': 'community', 'stackexchange.com': 'community', 'github.com': 'community', 'news.ycombinator.com': 'community', 'gutefrage.net': 'community', 'g2.com': 'ranking', 'capterra.com': 'ranking', 'capterra.de': 'ranking', 'trustpilot.com': 'ranking', 'clutch.co': 'ranking', 'gartner.com': 'ranking', 'omr.com': 'ranking', 'kununu.com': 'ranking', 'producthunt.com': 'ranking', 'medium.com': 'media', 'forbes.com': 'media', 'techcrunch.com': 'media', 'theverge.com': 'media', 'heise.de': 'media', 't3n.de': 'media', 'golem.de': 'media', 'handelsblatt.com': 'media', 'arxiv.org': 'science', 'statista.com': 'study' };

  // ---------- Mention detection (same rules as mention_detection.py) ----------
  const fold = s => String(s || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  const normalize = s => fold(s).replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
  // Links and domains are sources, not named brands: cut them out before matching (mirrors mention_detection.py).
  const URL_RE = /(?:https?:\/\/|www\.)[^\s)\]>]+|(?<![\p{L}\p{N}_.@-])[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.[a-z]{2,}\/[^\s)\]>]*/giu;
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function findFirstMention(text, name) {
    const n = normalize(name);
    if (!n) return null;
    const m = new RegExp('(?<![\\p{L}\\p{N}_])' + escapeRe(n) + '(?:s| s)?(?![\\p{L}\\p{N}_])', 'u').exec(normalize(String(text || '').replace(URL_RE, ' ')));
    return m ? m.index : null;
  }
  // { mentioned, position (1-based rank among named providers), providers }
  function detectMention(text, brandAliases, competitors) {
    const hits = [];
    let brand = null;
    (brandAliases || []).forEach(a => { const i = findFirstMention(text, a); if (i !== null && (brand === null || i < brand)) brand = i; });
    if (brand !== null) hits.push(['__brand__', brand]);
    (competitors || []).forEach(c => { const i = findFirstMention(text, c); if (i !== null) hits.push([c, i]); });
    hits.sort((a, b) => a[1] - b[1]);
    const names = hits.map(h => h[0]);
    if (brand === null) return { mentioned: false, position: null, providers: names };
    return { mentioned: true, position: names.indexOf('__brand__') + 1, providers: names.map(n => n === '__brand__' ? '(brand)' : n) };
  }
  function normalizeDomain(url) {
    try {
      const u = new URL(/\/\//.test(url) ? url : 'https://' + url);
      return u.hostname.toLowerCase().replace(/^www\./, '');
    } catch (e) { return ''; }
  }
  const normalizeDomains = urls => [...new Set((urls || []).map(normalizeDomain).filter(Boolean))];

  // ---------- Provider requests and responses ----------
  // request(engine, cfg, prompt, key) -> { url, init } for fetch().
  function request(engine, cfg, prompt, key) {
    const json = body => JSON.stringify(body);
    if (engine === 'claude') {
      const body = { model: cfg.model, max_tokens: cfg.max_tokens || 1024, thinking: { type: cfg.thinking || 'disabled' }, messages: [{ role: 'user', content: prompt }] };
      if (cfg.max_searches > 0) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: cfg.max_searches }];
      // Site check: Anthropic fetches the pages named in the prompt.
      if (cfg.fetch_pages > 0) body.tools = (body.tools || []).concat([Object.assign({ type: cfg.fetch_basic ? 'web_fetch_20250910' : 'web_fetch_20260209', name: 'web_fetch', max_uses: cfg.fetch_pages },
        // A cap on the page text that enters the context: a full page fetch measured 65,000 input tokens on 2026-12-05.
        cfg.fetch_max_tokens ? { max_content_tokens: cfg.fetch_max_tokens } : {})]);
      return { url: 'https://api.anthropic.com/v1/messages', init: { method: 'POST', body: json(body), headers: {
        'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01',
        // Anthropic requires this opt-in for calls made from a browser.
        'anthropic-dangerous-direct-browser-access': 'true' } } };
    }
    if (engine === 'gemini') {
      const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }] };
      if (cfg.grounding) body.tools = [{ google_search: {} }];
      // Site check: Google reads the URLs named in the prompt (URL context tool).
      if (cfg.fetch_pages > 0) body.tools = (body.tools || []).concat([{ url_context: {} }]);
      return { url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cfg.model) + ':generateContent',
        init: { method: 'POST', body: json(body), headers: { 'content-type': 'application/json', 'x-goog-api-key': key } } };
    }
    if (engine === 'gpt') {
      const body = { model: cfg.model, input: prompt, tools: [{ type: 'web_search' }], reasoning: { effort: cfg.reasoning_effort || 'low' } };
      return { url: 'https://api.openai.com/v1/responses', init: { method: 'POST', body: json(body), headers: {
        'content-type': 'application/json', authorization: 'Bearer ' + key } } };
    }
    throw new Error('Unknown engine ' + engine);
  }
  // Queries of a web_search_call's action: one `query` and/or a `queries` list;
  // other actions (open_page, find_in_page) carry none. Mirrors _gpt_search_queries in monitoring/run.py.
  function gptQueries(action) {
    if (!action || (action.type && action.type !== 'search')) return [];
    return [...new Set([action.query].concat(action.queries || []).filter(q => typeof q === 'string' && q.trim()))];
  }
  // parse(engine, responseJson) -> { answer_text, cited_urls, search_queries }
  function parse(engine, r) {
    if (engine === 'claude') {
      const blocks = r.content || [];
      const u = r.usage || {};
      return {
        answer_text: blocks.filter(b => b.type === 'text').map(b => b.text).join(''),
        cited_urls: blocks.filter(b => b.type === 'web_search_tool_result' && Array.isArray(b.content))
          .flatMap(b => b.content.filter(x => x.type === 'web_search_result' && x.url).map(x => x.url)),
        usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0,
          searches: (u.server_tool_use && u.server_tool_use.web_search_requests) || 0 },
        search_queries: blocks.filter(b => b.type === 'server_tool_use' && b.name === 'web_search' && b.input && b.input.query).map(b => b.input.query),
      };
    }
    if (engine === 'gemini') {
      const c = (r.candidates || [])[0] || {};
      const u = r.usageMetadata || {};
      return {
        answer_text: ((c.content && c.content.parts) || []).map(p => p.text || '').join(''),
        cited_urls: [...new Set((((c.groundingMetadata || {}).groundingChunks) || []).map(g => g.web && geminiSource(g.web.uri, g.web.title)).filter(Boolean))],
        usage: { input: u.promptTokenCount || 0, output: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), searches: 0 },
        search_queries: (((c.groundingMetadata || {}).webSearchQueries) || []).filter(q => typeof q === 'string' && q),
      };
    }
    if (engine === 'gpt') {
      const parts = (r.output || []).filter(o => o.type === 'message').flatMap(o => o.content || []).filter(c => c.type === 'output_text');
      const u = r.usage || {};
      return {
        answer_text: parts.map(p => p.text).join(''),
        cited_urls: parts.flatMap(p => (p.annotations || []).filter(a => a.type === 'url_citation' && a.url).map(a => a.url)),
        usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, searches: (r.output || []).filter(o => o.type === 'web_search_call').length },
        search_queries: (r.output || []).filter(o => o.type === 'web_search_call').flatMap(o => gptQueries(o.action)),
      };
    }
    throw new Error('Unknown engine ' + engine);
  }

  // Grounded Gemini links every source through a Google redirect and puts the
  // real site's domain in the title (seen 2026-12-07); mirrors
  // monitoring/run.py gemini_source().
  function geminiSource(uri, title) {
    const t = String(title || '').trim().toLowerCase();
    if (/^https?:\/\/vertexaisearch\.cloud\.google\.com\//i.test(uri || '') && /^([a-z0-9-]+\.)+[a-z]{2,}$/.test(t)) return 'https://' + t;
    return uri;
  }

  // What one call cost, from the tokens the provider reports. Prices per
  // million tokens as in monitoring/cost_estimate.py (claude-sonnet-5 and
  // gpt-5-mini verified 2026-11-18/19, gpt-6.2-sol $2/$10 verified 2026-12-07; claude-opus-5-5 $4/$20 per Anthropic's
  // model overview); web search $10 per 1,000. gemini-3.5-flash-lite on the
  // paid tier $0.30/$2.50, verified 2026-12-07 (its first 5,000 searches a month
  // are free, so searches count 0). The app can't tell whether a Gemini key has
  // billing, so Gemini counts at paid prices unless free_tier is true.
  const USD_PER_MTOK = { 'claude-sonnet-5': [2, 10], 'claude-opus-5-5': [4, 20], 'gpt-5-mini': [0.25, 2], 'gpt-6.2-sol': [2, 10], 'gemini-3.5-flash-lite': [0.3, 2.5] };
  const ENGINE_USD_PER_MTOK = { claude: [2, 10], gpt: [2, 10], gemini: [0.3, 2.5] };
  const USD_PER_SEARCH = { claude: 0.01, gpt: 0.01 };
  function callCost(engine, cfg, usage) {
    if (!usage || (engine === 'gemini' && cfg && cfg.free_tier === true)) return 0;
    const p = USD_PER_MTOK[cfg && cfg.model] || ENGINE_USD_PER_MTOK[engine] || [0, 0];
    return (usage.input * p[0] + usage.output * p[1]) / 1e6 + (usage.searches || 0) * (USD_PER_SEARCH[engine] || 0);
  }

  // Same transient rules as run.py: overload, 5xx, timeouts are retried.
  const TRANSIENT_STATUS = [500, 502, 503, 504, 529];
  const TRANSIENT_WORDS = ['overloaded', 'high demand', 'service_unavailable', 'unavailable', 'timed out', 'timeout'];
  const RETRY_WAITS = [10, 30];
  const REQUEST_TIMEOUT_MS = 120000;
  function isTransient(err) {
    if (err && TRANSIENT_STATUS.indexOf(err.status) !== -1) return true;
    const t = String((err && err.message) || err).toLowerCase();
    return TRANSIENT_WORDS.some(w => t.indexOf(w) !== -1);
  }
  // Error with the provider's own message and the HTTP status. A 401/403 means
  // the key is wrong, which the UI turns into a plain-language hint.
  async function callOnce(engine, cfg, prompt, key, fetchFn) {
    const req = request(engine, cfg, prompt, key);
    let res;
    try { res = await fetchFn(req.url, req.init); } catch (e) {
      const err = new Error('Network error: ' + (e && e.message ? e.message : e)); err.status = 0; throw err;
    }
    let body = null;
    try { body = await res.json(); } catch (e) { /* non-JSON error page */ }
    if (!res.ok) {
      const msg = body && body.error ? (body.error.message || JSON.stringify(body.error)) : 'HTTP ' + res.status;
      const err = new Error(msg); err.status = res.status; throw err;
    }
    return parse(engine, body || {});
  }
  async function callEngine(engine, cfg, prompt, key, opts) {
    const o = Object.assign({ fetch: (u, i) => fetch(u, i), sleep: s => new Promise(r => setTimeout(r, s * 1000)), onRetry: null, signal: null, timeoutMs: REQUEST_TIMEOUT_MS }, opts);
    for (let attempt = 0; ; attempt++) {
      // A provider that never answers would otherwise keep the page waiting
      // forever. A timeout counts as temporary, so it is retried like a 503.
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          if (ac) ac.abort();
          const e = new Error('Request timed out after ' + Math.round(o.timeoutMs / 1000) + ' s'); e.status = 0; reject(e);
        }, o.timeoutMs);
      });
      const fetchFn = (u, i) => o.fetch(u, ac ? Object.assign({}, i, { signal: ac.signal }) : i);
      try { return await Promise.race([callOnce(engine, cfg, prompt, key, fetchFn), timeout]); } catch (err) {
        if (attempt >= RETRY_WAITS.length || !isTransient(err) || (o.signal && o.signal.aborted)) throw err;
        if (o.onRetry) o.onRetry(err, RETRY_WAITS[attempt]);
        await o.sleep(RETRY_WAITS[attempt]);
      } finally { clearTimeout(timer); }
    }
  }

  // One stored answer, in the same shape as a runs.sqlite row.
  // Names an assistant may use for the brand: as typed, and without the
  // legal form ("Tailspin Robotics GmbH" is often just "Tailspin Robotics" in answers).
  const LEGAL_FORM = /[\s,]+(gmbh\s*&\s*co\.?\s*kg|gmbh|ag|ug(\s*\(haftungsbeschr\u00e4nkt\))?|kgaa|kg|ohg|gbr|se|e\.\s?v\.|ev|ltd\.?|limited|inc\.?|llc|corp\.?|plc|sas|sarl|s\.?a\.?|b\.v\.|bv|n\.v\.|nv|srl|s\.r\.l\.|spa|s\.p\.a\.|oy|ab|aps|a\/s)\s*$/i;
  function brandAliases(name, extra) {
    const out = [];
    const add = x => { const t = String(x || '').trim(); if (t.length >= 3 && !out.some(o => o.toLowerCase() === t.toLowerCase())) out.push(t); };
    add(name);
    let short = String(name || '').trim();
    for (let i = 0; i < 3 && LEGAL_FORM.test(short); i++) short = short.replace(LEGAL_FORM, '').trim();
    add(short);
    (extra || []).forEach(add);
    return out;
  }
  // Mentions counted again with the current names, e.g. after an alias was added.
  function redetect(rows, aliases, competitors) {
    return (rows || []).map(r => { const m = detectMention(r.answer_text, aliases, competitors); return Object.assign({}, r, { mentioned: m.mentioned ? 1 : 0, position: m.position }); });
  }
  // extra: { check, run_index } when a check asks the same question several times.
  function makeRow(question, engine, model, prompt, answer, brandAliases, competitors, when, extra) {
    const m = detectMention(answer.answer_text, brandAliases, competitors);
    return Object.assign({
      question_id: question.id, engine, model, timestamp: (when || new Date()).toISOString(),
      mentioned: m.mentioned ? 1 : 0, position: m.position, cited_urls: normalizeDomains(answer.cited_urls),
      answer_text: answer.answer_text, variant: 0, question_text: prompt, search_queries: answer.search_queries || [],
    }, extra || {});
  }

  // ---------- Rows -> what the app shows (same as export_monitoring.py) ----------
  // One difference: a check in the app can ask a question several times
  // (rows share a "check" id); buildResults then counts all of them. run.py's
  // runs_per_question still exports only the latest answer per engine.
  function wilson(k, n, z) {
    z = z || 1.96;
    if (!n) return [0, 0];
    const p = k / n, d = 1 + z * z / n;
    const c = (p + z * z / (2 * n)) / d;
    const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
    return [Math.max(0, c - h), Math.min(1, c + h)];
  }
  function isoWeek(date) {
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const day = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const y = d.getUTCFullYear();
    const w = Math.ceil(((d - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
    return y + '-W' + String(w).padStart(2, '0');
  }
  function buildTrend(rows) {
    const weeks = {};
    rows.forEach(r => { const w = isoWeek(new Date(r.timestamp)); weeks[w] = weeks[w] || [0, 0]; weeks[w][0] += r.mentioned ? 1 : 0; weeks[w][1]++; });
    return Object.keys(weeks).sort().map(w => {
      const [k, n] = weeks[w]; const [lo, hi] = wilson(k, n);
      return { week: w, n, k, rate: Math.round(100 * k / n), lo: Math.round(100 * lo), hi: Math.round(100 * hi) };
    });
  }
  // Questions about the brand itself ("What is <brand>?") expect the brand to be
  // named, so their rows stay out of the visibility rate and the source counts
  // (mirrors without_about_brand in export_monitoring.py).
  function excludeAbout(rows, aboutIds) {
    const ids = new Set(aboutIds || []);
    return ids.size ? (rows || []).filter(r => !ids.has(r.question_id)) : rows;
  }
  // The same weekly series per assistant (mirrors build_trend_engines in export_monitoring.py).
  function buildTrendEngines(rows) {
    const out = {};
    [...new Set(rows.map(r => r.engine))].sort((a, b) => engineIdx(a) - engineIdx(b) || (a < b ? -1 : 1))
      .forEach(e => { out[e] = buildTrend(rows.filter(r => r.engine === e)); });
    return out;
  }
  // The cells each weekly rate is made of (mirrors build_week_cells in export_monitoring.py):
  // per ISO week {week, models: {engine: [model]}, cells: {question_id: {engine: [mentioned, answers]}}}.
  function buildWeekCells(rows) {
    const weeks = {};
    (rows || []).forEach(r => {
      const w = weeks[isoWeek(new Date(r.timestamp))] = weeks[isoWeek(new Date(r.timestamp))] || { cells: {}, models: {} };
      const q = w.cells[r.question_id] = w.cells[r.question_id] || {};
      const c = q[r.engine] = q[r.engine] || [0, 0];
      c[0] += r.mentioned ? 1 : 0; c[1]++;
      if (r.model) { const m = w.models[r.engine] = w.models[r.engine] || []; if (m.indexOf(r.model) === -1) m.push(r.model); }
    });
    const sortObj = (o, f) => Object.keys(o).sort().reduce((a, k) => { a[k] = f ? f(o[k]) : o[k]; return a; }, {});
    return Object.keys(weeks).sort().map(k => ({
      week: k, models: sortObj(weeks[k].models, m => m.slice().sort()),
      cells: sortObj(weeks[k].cells, e => sortObj(e)),
    }));
  }
  const engineIdx = e => { const i = ENGINE_ORDER.indexOf(e); return i === -1 ? 9 : i; };
  function latestBy(rows, keyFn) {
    const out = {};
    rows.forEach(r => { const k = keyFn(r); if (!out[k] || r.timestamp > out[k].timestamp) out[k] = r; });
    return out;
  }
  // The answers of the latest check per question and engine: one row, or all
  // repeats of that check (same "check" id) when a question was asked several times.
  function latestCheck(rows) {
    const plain = rows.filter(r => !r.variant);
    const latest = latestBy(plain, r => r.question_id + '|' + r.engine);
    const out = {};
    Object.keys(latest).forEach(k => {
      const top = latest[k];
      out[k] = top.check ? plain.filter(r => r.question_id === top.question_id && r.engine === top.engine && r.check === top.check) : [top];
    });
    return out;
  }
  // Status per engine: named when at least half of the check's answers name the
  // brand (with one answer per question that is simply yes or no); share counts them.
  function buildResults(rows, ownDomain, brandAliases, competitors) {
    const groups = latestCheck(rows);
    const latest = {}; Object.keys(groups).forEach(k => { latest[k] = groups[k][groups[k].length - 1]; });
    const qids = [...new Set(Object.values(latest).map(r => r.question_id))].sort();
    const out = {};
    qids.forEach(qid => {
      const share = {};
      const codes = ENGINE_ORDER.map(e => {
        const g = groups[qid + '|' + e];
        if (!g) return 'n';
        const named = g.filter(r => r.mentioned);
        if (g.length > 1) share[e] = [named.length, g.length];
        if (!named.length || named.length * 2 < g.length) return 'a';
        const cited = !!ownDomain && named.some(r => (r.cited_urls || []).some(u => u.indexOf(ownDomain) !== -1));
        return (cited ? 'c' : 'm') + Math.min(...named.map(r => r.position || 99));
      });
      let comp = null;
      ENGINE_ORDER.some(e => {
        const r = latest[qid + '|' + e];
        if (!r) return false;
        const named = detectMention(r.answer_text, brandAliases, competitors).providers.filter(n => n !== '(brand)');
        if (named.length) { comp = named[0]; return true; }
        return false;
      });
      out[qid] = Object.assign({ competitor: comp, r: codes.join(' ') }, Object.keys(share).length ? { share } : {});
    });
    return out;
  }
  // The assistants' own web searches per question and assistant, over all rows:
  // deduplicated ignoring case and spacing, counted, most frequent first.
  // Mirrors build_searches in scripts/export_monitoring.py.
  const MAX_SEARCHES = 12;
  function buildSearches(rows) {
    const found = {};
    (rows || []).forEach(r => {
      (Array.isArray(r.search_queries) ? r.search_queries : []).forEach(q => {
        const text = typeof q === 'string' ? q.split(/\s+/).filter(Boolean).join(' ') : '';
        if (!text) return;
        const per = found[r.question_id + '|' + r.engine] = found[r.question_id + '|' + r.engine] || {};
        const e = per[text.toLowerCase()] = per[text.toLowerCase()] || { q: text, n: 0 };
        e.n++;
      });
    });
    const out = {};
    Object.keys(found).forEach(k => { out[k] = Object.values(found[k]).sort((a, b) => b.n - a.n).slice(0, MAX_SEARCHES); });
    return out;
  }
  // One question's web searches over all assistants, most frequent first:
  // what a page for that question has to cover (draftPrompt).
  function questionSearches(rows, qid, max) {
    const all = {};
    Object.entries(buildSearches((rows || []).filter(r => r.question_id === qid && !r.variant))).forEach(([, list]) => list.forEach(e => {
      const k = e.q.toLowerCase();
      all[k] = all[k] ? { q: all[k].q, n: all[k].n + e.n } : { q: e.q, n: e.n };
    }));
    return Object.values(all).sort((a, b) => b.n - a.n || a.q.localeCompare(b.q)).slice(0, max || 5).map(e => e.q);
  }
  function buildAnswers(rows) {
    const searches = buildSearches(rows);
    const latest = latestBy(rows, r => r.question_id + '|' + r.engine + '|' + (r.variant || 0));
    const out = {};
    Object.values(latest).sort((a, b) => a.question_id.localeCompare(b.question_id) || (a.variant || 0) - (b.variant || 0) || engineIdx(a.engine) - engineIdx(b.engine))
      .forEach(r => {
        (out[r.question_id] = out[r.question_id] || []).push({
          engine: r.engine, variant: r.variant || 0, model: r.model, date: r.timestamp.slice(0, 10), prompt: r.question_text,
          text: r.answer_text.length > MAX_ANSWER_CHARS ? r.answer_text.slice(0, MAX_ANSWER_CHARS) + '…' : r.answer_text,
          cited: r.cited_urls || [], named: !!r.mentioned,
        });
        const s = !r.variant && searches[r.question_id + '|' + r.engine];
        if (s && s.length) out[r.question_id][out[r.question_id].length - 1].searches = s;
      });
    return out;
  }
  // Older answers (original wording) marked older: true, mirroring build_history
  // in scripts/export_monitoring.py: per question and assistant one answer per
  // day before the latest one, at most HISTORY_CHECKS, cut short, capped overall.
  const HISTORY_CHECKS = 8, HISTORY_MAX_ROWS = 1500, HISTORY_ANSWER_CHARS = 400;
  function buildHistory(rows) {
    const plain = (rows || []).filter(r => !r.variant);
    const newest = latestBy(plain, r => r.question_id + '|' + r.engine);
    const perDay = latestBy(plain.filter(r => { const n = newest[r.question_id + '|' + r.engine]; return r.timestamp.slice(0, 10) < n.timestamp.slice(0, 10); }),
      r => r.question_id + '|' + r.engine + '|' + r.timestamp.slice(0, 10));
    const byPair = {};
    Object.values(perDay).forEach(r => { (byPair[r.question_id + '|' + r.engine] = byPair[r.question_id + '|' + r.engine] || []).push(r); });
    const byTimeDesc = (a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0);
    let picked = [];
    Object.values(byPair).forEach(list => { picked = picked.concat(list.sort(byTimeDesc).slice(0, HISTORY_CHECKS)); });
    picked = picked.sort(byTimeDesc).slice(0, HISTORY_MAX_ROWS)
      .sort((a, b) => a.question_id.localeCompare(b.question_id) || (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0) || engineIdx(a.engine) - engineIdx(b.engine));
    const out = {};
    picked.forEach(r => {
      (out[r.question_id] = out[r.question_id] || []).push({
        engine: r.engine, variant: 0, model: r.model, date: r.timestamp.slice(0, 10), prompt: r.question_text,
        text: r.answer_text.length > HISTORY_ANSWER_CHARS ? r.answer_text.slice(0, HISTORY_ANSWER_CHARS) + '…' : r.answer_text,
        cited: r.cited_urls || [], named: !!r.mentioned, older: true,
      });
    });
    return out;
  }
  // The latest answers first, then the older ones.
  function mergeAnswers(latest, history) {
    const out = {};
    Object.keys(latest || {}).forEach(q => { out[q] = latest[q].slice(); });
    Object.keys(history || {}).forEach(q => { out[q] = (out[q] || []).concat(history[q]); });
    return out;
  }
  // Subdomains count too ("en.wikipedia.org" is an encyclopedia). The brand's
  // own site is "own" and, being its own site, always has the brand on it.
  const sameSite = (d, base) => !!base && (d === base || d.endsWith('.' + base));
  function kindOf(d, ownDomain) {
    if (sameSite(d, ownDomain)) return 'own';
    const k = Object.keys(KNOWN_KINDS).find(base => sameSite(d, base));
    return k ? KNOWN_KINDS[k] : 'portal';
  }
  function buildCitedSources(rows, ownDomain) {
    const per = {};
    rows.forEach(r => r.cited_urls.forEach(d => {
      if (!d) return;
      per[d] = per[d] || { cites: 0, qs: new Set() };
      per[d].cites++; per[d].qs.add(r.question_id);
    }));
    const own = String(ownDomain || '').toLowerCase().replace(/^www\./, '');
    return Object.keys(per).map(d => {
      const kind = kindOf(d, own);
      return { name: d, kind, cites: per[d].cites, qs: per[d].qs.size, present: kind === 'own' ? true : null, act: kind === 'own' ? 'pages' : 'analyze' };
    })
      .sort((a, b) => b.cites - a.cites);
  }
  // ---------- Insights from stored answers (no API calls) ----------
  const latestRows = rows => Object.values(latestBy((rows || []).filter(r => !r.variant), r => r.question_id + '|' + r.engine));
  const isNamedCode = code => /(^| )[cm]/.test(code || '');
  const wasAsked = code => /(^| )[acm]/.test(code || '');

  // Per persona: how many of its questions were answered, and how many name the brand.
  function personaStats(questions, results, personas) {
    const P = (personas || []).slice();
    if (!P.length) return [];
    const ids = new Set(P.map(p => p.id));
    if ((questions || []).some(q => !ids.has(q.persona))) P.push({ id: null, name: null, lang: '' });
    return P.map(p => {
      const qs = (questions || []).filter(q => p.id === null ? !ids.has(q.persona) : q.persona === p.id);
      const asked = qs.filter(q => results[q.id] && wasAsked(results[q.id].r));
      return { id: p.id, name: p.name, lang: p.lang, total: qs.length, asked: asked.length,
        named: asked.filter(q => isNamedCode(results[q.id].r)).length, gaps: asked.filter(q => !isNamedCode(results[q.id].r)).map(q => q.id) };
    }).filter(x => x.total);
  }

  // Answers that use the brand's own website as a source but don't name the brand.
  const onDomain = (d, domain) => !!domain && (d === domain || d.endsWith('.' + domain));
  function ownSiteUse(rows, domain) {
    const used = latestRows(rows).filter(r => (r.cited_urls || []).some(d => onDomain(d, domain)));
    const unnamed = used.filter(r => !r.mentioned);
    return { cited: used.length, named: used.length - unnamed.length, questions: [...new Set(unnamed.map(r => r.question_id))].sort() };
  }

  // Companies that come up in several answers but are neither the brand nor a
  // listed competitor. Candidates: bold list headings and names with a legal
  // form. A bold heading only counts as a name if it has a legal form, looks
  // like a brand (inner capital or digit, e.g. "TailSpin", "Next2Sun") or
  // matches a cited domain ("Fabrikam" -> fabrikam.de); that keeps generic
  // headings like "Spezialisierte Projektentwickler" out. Topic words (opts.exclude)
  // and words without a legal form that turn up in most answers ("Agri-PV") are
  // the subject, not a company.
  const WITH_FORM = /([A-ZÄÖÜ][\p{L}\p{N}&.\-]*(?:\s+[A-ZÄÖÜ&][\p{L}\p{N}&.\-]*){0,3})\s+(GmbH|AG|SE|UG|KG|Inc\.|Ltd\.|LLC|e\.\s?V\.)(?![\p{L}])/gu;
  const ARTICLE = /^(die|der|das|den|dem|the)\s+/i;
  const AMOUNT = /(milliarde|million|mrd\.?|mio\.?|billion|dollar|euro|prozent|percent|[%€$£])/i;
  // One capitalised word that is also a generic term ("Software", "Consulting").
  const GENERIC = new Set(['software', 'systems', 'system', 'solutions', 'consulting', 'services', 'service', 'group', 'gruppe', 'holding',
    'technologies', 'technology', 'technik', 'digital', 'data', 'daten', 'analytics', 'cloud', 'partner', 'management', 'beratung', 'energie',
    'energy', 'solar', 'media', 'medien', 'marketing', 'logistik', 'logistics', 'industries', 'international', 'deutschland', 'germany', 'europe', 'europa']);
  const plainWord = w => !/\s/.test(w) && GENERIC.has(w.toLowerCase());
  function missedCompetitors(rows, brandAliasesList, competitors, opts) {
    const o = Object.assign({ minAnswers: 2, exclude: [] }, opts);
    const latest = latestRows(rows);
    const known = [];
    (brandAliasesList || []).concat(competitors || []).forEach(n => brandAliases(n).forEach(a => known.push(normalize(a))));
    (o.exclude || []).forEach(t => { const k = normalize(t); if (k.length >= 3) known.push(k); });
    const isKnown = n => { const k = normalize(n); return !k || known.some(x => x === k || k.indexOf(x) !== -1 || x.indexOf(k) !== -1); };
    const domains = new Set(); latest.forEach(r => (r.cited_urls || []).forEach(d => domains.add(String(d).replace(/^www\./, ''))));
    const compact = n => normalize(n).replace(/[^a-z0-9]/g, '');
    const matchesDomain = n => { const c = compact(n); return c.length >= 4 && [...domains].some(d => d.split('.')[0].replace(/[^a-z0-9]/g, '') === c); };
    const cands = {};
    const add = (raw, formal) => {
      let name = String(raw).replace(/^\s*(\d+[.)]\s*)/, '').replace(/[:–—-]\s*$/, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+[\/|]\s+.*$/, '').replace(ARTICLE, '').trim();
      if (!name || name.length > 60 || name.split(/\s+/).length > 5) return;
      // Amounts and dates in bold ("13 Milliarden US-Dollar", "2024") are not names.
      if (/^\p{N}/u.test(name) || AMOUNT.test(name)) return;
      let short = brandAliases(name).slice(-1)[0] || name;
      // "Software AG" without its legal form is just the word "Software":
      // keep the legal form when the short name is an everyday word.
      if (short !== name && plainWord(short)) short = name;
      if (isKnown(short)) return;
      if (!formal && !(/[a-zäöü][A-ZÄÖÜ]|\p{L}\p{N}|\p{N}\p{L}/u.test(short) || matchesDomain(short) || WITH_FORM.test(name))) { WITH_FORM.lastIndex = 0; return; }
      WITH_FORM.lastIndex = 0;
      const k = normalize(short);
      if (!cands[k] || (formal && !cands[k].formal)) cands[k] = { name: short, formal: !!formal };
    };
    latest.forEach(r => {
      const t = String(r.answer_text || '');
      for (const m of t.matchAll(/\*\*([^*\n]{2,60})\*\*/g)) add(m[1], false);
      // Gemini sets product names in italics ("*FurReal Friends*").
      for (const m of t.matchAll(/(?<![*\p{L}\p{N}])\*([^*\s][^*\n]{1,59})\*(?![*\p{L}\p{N}])/gu)) add(m[1], false);
      for (const m of t.matchAll(WITH_FORM)) add(m[1] + ' ' + m[2], true);
    });
    return Object.values(cands).map(c => {
      const hit = latest.filter(r => findFirstMention(r.answer_text, c.name) !== null);
      return { name: c.name, formal: c.formal, answers: hit.length, questions: [...new Set(hit.map(r => r.question_id))].sort() };
    }).filter(c => c.answers >= o.minAnswers && (c.formal || c.answers <= Math.max(3, latest.length / 2)))
      .map(c => ({ name: c.name, answers: c.answers, questions: c.questions })).sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)).slice(0, 8);
  }

  // Before / after a page went live (TASKS.md I14): for the page's questions,
  // the latest answer per question and assistant before that day, and the
  // latest one from that day on. after.total is 0 until the next check.
  function pieceEffect(rows, questionIds, date) {
    const ids = new Set(questionIds || []);
    const day = String(date || '').slice(0, 10);
    const mine = (rows || []).filter(r => !r.variant && ids.has(r.question_id));
    const side = test => {
      const latest = Object.values(latestBy(mine.filter(r => test(String(r.timestamp).slice(0, 10))), r => r.question_id + '|' + r.engine));
      return { named: latest.filter(r => r.mentioned).length, total: latest.length };
    };
    return { before: side(d => d < day), after: side(d => d >= day) };
  }

  // How many of the latest answers name each competitor, and the brand.
  function nameCounts(rows, brandAliasesList, competitors) {
    const latest = latestRows(rows);
    const per = {}; (competitors || []).forEach(c => { per[c] = 0; });
    let brand = 0;
    latest.forEach(r => {
      const m = detectMention(r.answer_text, brandAliasesList, competitors);
      if (m.mentioned) brand++;
      new Set(m.providers.filter(p => p !== '(brand)')).forEach(p => { per[p]++; });
    });
    return { answers: latest.length, brand, competitors: Object.keys(per).map(name => ({ name, answers: per[name] })).sort((a, b) => b.answers - a.answers) };
  }
  // The most-cited sources that are not the brand's own site.
  function topSources(rows, ownDomain) {
    const latest = latestRows(rows);
    const per = {};
    latest.forEach(r => new Set(r.cited_urls || []).forEach(d => { if (d && !onDomain(d, ownDomain)) per[d] = (per[d] || 0) + 1; }));
    return Object.keys(per).map(domain => ({ domain, answers: per[domain] })).sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain));
  }

  // Outside sites the assistants read for your questions while naming someone
  // else: where a listing, a guest post or a correction would count most.
  // Per external domain over the latest answers: how many cite it, how many of
  // those name the brand, and which competitors they name instead. Kept: cited
  // in at least two answers and the brand named in fewer than half of them.
  // "competitor-c.example" or "www.acme-solar.de" for "Acme Solar": the site of a
  // named competitor (letters and digits of the name in the domain's main label).
  const squash = x => normalize(x).replace(/[^\p{L}\p{N}]/gu, '');
  function isCompetitorSite(domain, competitors) {
    const labels = String(domain).toLowerCase().replace(/^www\./, '').split('.');
    const main = squash(labels.length > 1 ? labels[labels.length - 2] : labels[0]);
    return main.length >= 3 && (competitors || []).some(c => { const n = squash(c); return n.length >= 3 && (main === n || main.indexOf(n) === 0); });
  }
  function sourceGaps(rows, brandAliasesList, competitors, ownDomain) {
    const per = {};
    latestRows(rows).forEach(r => {
      const doms = new Set((r.cited_urls || []).filter(d => d && !onDomain(d, ownDomain)));
      if (!doms.size) return;
      const m = detectMention(r.answer_text, brandAliasesList, competitors);
      const rivals = new Set(m.providers.filter(p => p !== '(brand)'));
      doms.forEach(d => {
        const g = per[d] = per[d] || { answers: 0, named: 0, rivals: {}, qs: new Set() };
        g.answers++; g.qs.add(r.question_id);
        if (m.mentioned || r.mentioned) g.named++;
        rivals.forEach(p => { g.rivals[p] = (g.rivals[p] || 0) + 1; });
      });
    });
    return Object.keys(per).filter(d => per[d].answers >= 2 && per[d].named * 2 < per[d].answers).map(d => {
      const g = per[d];
      return {
        domain: d, kind: isCompetitorSite(d, competitors) ? 'competitor' : kindOf(d, ownDomain), answers: g.answers, named: g.named, questions: [...g.qs].sort(),
        rivals: Object.keys(g.rivals).map(name => ({ name, answers: g.rivals[name] })).sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name)).slice(0, 3),
      };
    }).sort((a, b) => (b.answers - b.named) - (a.answers - a.named) || b.rivals.length - a.rivals.length || a.domain.localeCompare(b.domain));
  }

  /**
   * "What stands out" (TASKS.md I4): the strongest findings, most useful first.
   * Pure rules over numbers the app already has; wording lives in i18n.js.
   * in = { personas, site, missed, counts, sources, daysSinceCheck, enginesRan }
   */
  function findings(inp) {
    const out = [];
    const n = inp.counts ? inp.counts.answers : 0;
    if (inp.daysSinceCheck != null && inp.daysSinceCheck >= 7) out.push({ kind: 'stale', weight: 90, days: inp.daysSinceCheck });
    (inp.personas || []).filter(p => p.id !== null && p.asked >= 2 && p.named === 0).sort((a, b) => b.asked - a.asked).slice(0, 2)
      .forEach((p, i) => out.push({ kind: 'personaZero', weight: 80 - i, persona: p.id, name: p.name, asked: p.asked, question: p.gaps[0] || null }));
    const s = inp.site;
    if (s && s.cited - s.named >= 2) out.push({ kind: 'siteUnnamed', weight: 70, cited: s.cited, named: s.named, question: s.questions[0] || null });
    const c = inp.counts && inp.counts.competitors[0];
    if (c && c.answers >= 2 && c.answers > inp.counts.brand) out.push({ kind: 'competitorAhead', weight: 65, name: c.name, answers: c.answers, brand: inp.counts.brand });
    // An outside site read while someone else is named beats a merely busy one.
    const gap = (inp.gaps || []).find(g => g.rivals.length && g.kind !== 'competitor');
    if (gap) out.push({ kind: 'sourceGap', weight: 55, domain: gap.domain, answers: gap.answers, named: gap.named, rival: gap.rivals[0].name, rivalAnswers: gap.rivals[0].answers });
    const src = (inp.sources || [])[0];
    if (src && n >= 4 && src.answers >= Math.max(3, n * 0.3) && !(gap && gap.domain === src.domain)) out.push({ kind: 'topSource', weight: 50, domain: src.domain, answers: src.answers, of: n });
    const m = (inp.missed || [])[0];
    if (m) out.push({ kind: 'missed', weight: 45, name: m.name, answers: m.answers });
    if ((inp.enginesRan || []).length === 1) out.push({ kind: 'oneEngine', weight: 40, engine: inp.enginesRan[0] });
    return out.sort((a, b) => b.weight - a.weight);
  }

  // Everything the app's monitoring views read, from stored rows.
  function summarize(rows, brand, competitors, aboutIds) {
    const counted = excludeAbout(rows, aboutIds);
    const forTrend = withSettled(counted, brand.domain || '');
    const trend = buildTrend(forTrend);
    return {
      results: buildResults(rows, brand.domain || '', brand.aliases || [], competitors || []),
      cited_sources: buildCitedSources(counted, brand.domain),
      trend: trend.map(w => w.rate),
      trend_ci: trend,
      trend_engines: buildTrendEngines(forTrend),
      week_cells: buildWeekCells(forTrend),
      answers: mergeAnswers(buildAnswers(rows), buildHistory(rows)),
      competitors: competitors || [],
    };
  }

  // ---------- Onboarding: personas first, then their questions ----------
  // Who asks matters: a Bavarian farmer asks in German, an investor maybe in
  // English. So the guide first suggests personas (each with the language it
  // would ask in), then questions per persona in that language. Both prompts
  // ask for JSON only; answers are parsed defensively because models sometimes
  // wrap them in prose or code fences.
  const LANG_NAMES = { de: 'German', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', nl: 'Dutch', pl: 'Polish', pt: 'Portuguese', sv: 'Swedish', da: 'Danish', cs: 'Czech', tr: 'Turkish' };
  const langName = code => LANG_NAMES[code] || code;
  function jsonFrom(text) {
    const t = String(text || '');
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a === -1 || b <= a) return null;
    try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
  }
  const str = (x, n) => typeof x === 'string' ? x.trim().slice(0, n || 300) : '';
  const langCode = x => { const c = str(x, 12).toLowerCase().slice(0, 2); return /^[a-z]{2}$/.test(c) ? c : ''; };

  function personaPrompt(c, lang) {
    const where = c.where ? ' in ' + c.where : '';
    return [
      'A company wants to see how AI assistants like ChatGPT talk about it.',
      'Company: ' + c.name + (c.website ? ' (' + c.website + ')' : '') + '. It offers: ' + c.offer + where + '.',
      'Reply with JSON only, no other text, in this shape:',
      '{"personas":[{"name":"...","who":"...","language":"de"}],"topics":[{"label":"...","keywords":["..."]}],"competitors":["..."]}',
      'personas: 2 to 4 kinds of people who would ask an AI assistant about what this company offers (customers, partners, investors, ...). "name": 2 to 5 words. "who": one short sentence. "language": the ISO 639-1 code of the language this persona would most likely type in, given where they are.',
      'topics: 2 to 4 short topic names for what the company offers, each with 3 to 6 lowercase keywords.',
      'competitors: up to 6 real companies that offer the same' + where + '. Write each one as it is commonly known, with the full brand name (e.g. "Software AG", never a generic word like "Software"); no product lines, no descriptions. Leave the list empty if you are not sure they exist.',
      'Write "name", "who" and the topics in ' + langName(lang) + '.',
    ].join('\n');
  }
  function parsePersonas(text) {
    const j = jsonFrom(text);
    if (!j) return null;
    const seen = new Set();
    const personas = (Array.isArray(j.personas) ? j.personas : []).map(x => ({ name: str(x && x.name, 60), who: str(x && x.who, 200), lang: langCode(x && x.language) || 'en' }))
      .filter(x => x.name && !seen.has(x.name.toLowerCase()) && seen.add(x.name.toLowerCase())).slice(0, 5)
      .map((x, i) => Object.assign({ id: 'p' + (i + 1) }, x));
    const topics = (Array.isArray(j.topics) ? j.topics : []).map(x => ({ label: str(x && x.label, 60), keywords: (Array.isArray(x && x.keywords) ? x.keywords : []).map(k => str(k, 40)).filter(Boolean).slice(0, 8) }))
      .filter(x => x.label).slice(0, 5);
    const competitors = [...new Set((Array.isArray(j.competitors) ? j.competitors : []).map(x => str(x, 60)).filter(Boolean))].slice(0, 8);
    if (!personas.length) return null;
    return { personas, topics, competitors };
  }
  // What the website says, as plain text for the prompt: title, headings and
  // the first lines of each page, cut at `max` characters (default 2000).
  // pages: [{ url, title, h1: [], h2: [], text }], from the website check in
  // the app or from a crawl (scripts/audit_crawl.py).
  const STAGES = ['discover', 'compare', 'decide'];
  function siteDigest(pages, max) {
    const cap = max || 2000;
    let out = '';
    for (const p of pages || []) {
      if (!p || p.error) continue;
      const heads = [].concat(p.h1 || [], p.h2 || []).map(h => str(h, 100)).filter(Boolean).slice(0, 6);
      const lead = str(String(p.text || '').replace(/\s+/g, ' '), 200);
      const line = '- ' + [str(p.title, 100), heads.join(' | '), lead].filter(Boolean).join(': ') + '\n';
      if (out.length + line.length > cap) { out += line.slice(0, Math.max(0, cap - out.length)); break; }
      out += line;
    }
    return out.trim();
  }
  // opts: { site: text from siteDigest, occasions: [{ id, label, season }], shown }
  // shown: the language the app is read in (a plain string is taken as `shown`); a question in another
  // language also gets "tr", the same question in that language, so the list reads in one language
  // (the asked text stays the one checked).
  function questionsPrompt(c, personas, topics, competitors, opts) {
    const where = c.where ? ' in ' + c.where : '';
    const o = typeof opts === 'string' ? { shown: opts } : (opts || {});
    const shown = o.shown || '';
    const site = o.site ? String(o.site).slice(0, 2000) : '';
    const occ = (o.occasions || []).filter(x => x && x.label);
    return [
      'A company wants to see how AI assistants like ChatGPT talk about it.',
      'Company: ' + c.name + (c.website ? ' (' + c.website + ')' : '') + '. It offers: ' + c.offer + where + '.',
      'Its topics: ' + ((topics || []).map(t => t.label).join('; ') || c.offer) + '.',
      site ? 'What its website says (page: headings: first lines). Use it to see what the company really offers, and which words its customers meet:\n' + site : '',
      'People who ask about it (id: who, language):',
      personas.map(p => '- ' + p.id + ': ' + p.name + (p.who ? ' (' + p.who + ')' : '') + ', writes in ' + langName(p.lang)).join('\n'),
      (competitors && competitors.length ? 'Known competitors: ' + competitors.join(', ') + '.' : ''),
      'Write 4 to 6 questions per person that they would type into ChatGPT when looking for such a provider or information. Write each question in that person\'s language, the way a native speaker would really ask: short, natural, grammatically correct, 5 to 25 words. Ask about their need or the kind of product or service, never copy the company description above into the question. Do not name ' + c.name + ' in them.',
      'The buyer is not always the user: parents buy for children, a manager buys for a team. Where that applies, ask from the buyer\'s view ("what is a good gift for my 5-year-old", not "what do children like").',
      'Cover the buying stages, with at least one question per stage for each person: "discover" (they have a problem or a wish and look for ideas), "compare" (they weigh options, or look for alternatives to a known competitor), "decide" (price, trust, fit, what to check before buying).',
      'Prefer questions whose natural answer is a recommendation of providers or products. A question that no answer names any company for shows nothing, so avoid pure definitions and how-to questions. Easy "who is the best provider of ..." questions are answered with the market leader anyway: at most one per person. Add a concrete problem or use case, and a question with a constraint that matters to them (budget, company size, industry, region, language).',
      occ.length ? 'Seasonal occasions: add 2 to 4 questions in total for those of the following that fit the offer, and set "season" to the id. Skip occasions that do not fit.\n' + occ.map(x => '- ' + x.id + ': ' + x.label).join('\n') : '',
      'Reply with JSON only, no other text, in this shape:',
      '{"questions":[{"text":"...","persona":"p1","topic":"...","stage":"discover|compare|decide"' + (shown ? ',"tr":"..."' : '') + (occ.length ? ',"season":"<occasion id, only for seasonal questions>"' : '') + '}]}',
      '"persona" is the person\'s id, "topic" one of the topics above.',
      shown ? '"tr": only for a question not written in ' + langName(shown) + ': the same question in ' + langName(shown) + ', for display. Leave it out otherwise.' : '',
    ].filter(Boolean).join('\n');
  }
  function parseQuestions(text, personas) {
    const j = jsonFrom(text);
    if (!j) return null;
    const byId = {}; (personas || []).forEach(p => { byId[p.id] = p; });
    const seen = new Set();
    const questions = (Array.isArray(j.questions) ? j.questions : []).map(x => {
      const p = byId[str(x && x.persona, 12)] || (personas || [])[0] || null;
      const q = { text: str(x && x.text), topic: str(x && x.topic, 60), persona: p ? p.id : null, lang: p ? p.lang : '' };
      const stage = str(x && x.stage, 12).toLowerCase();
      if (STAGES.includes(stage)) q.stage = stage;
      const season = str(x && x.season, 40);
      if (season) q.season = season;
      const tr = str(x && x.tr);
      if (tr.length >= 8 && normalize(tr) !== normalize(q.text)) q.tr = tr;
      return q;
    }).filter(x => x.text.length >= 8 && !seen.has(normalize(x.text)) && seen.add(normalize(x.text))).slice(0, 25);
    return questions.length ? questions : null;
  }

  // ---------- Quality check for suggested questions ----------
  // Mirror of scripts/question_quality.py: change both together.
  // Reasons: brand (names the company), short (< 5 words), long (> 25 words),
  // duplicate (nearly the same as an earlier question), copied (6 or more
  // words in a row from the company description), topic-case (German only,
  // where nouns are capitalised: a topic label pasted in lower case in the
  // middle of the sentence).
  const words = s => normalize(s).split(' ').filter(Boolean);
  function questionIssues(text, ctx, earlier, lang) {
    const c = ctx || {};
    const reasons = [];
    const w = words(text);
    const norm = ' ' + w.join(' ') + ' ';
    if ((c.brandNames || []).some(n => { const k = normalize(n); return k.length >= 3 && norm.includes(' ' + k + ' '); })) reasons.push('brand');
    if (w.length < 5) reasons.push('short');
    if (w.length > 25) reasons.push('long');
    const set = new Set(w);
    if ((earlier || []).some(e => {
      const ew = new Set(words(e));
      let both = 0; set.forEach(x => { if (ew.has(x)) both++; });
      const union = set.size + ew.size - both;
      return union > 0 && both / union >= 0.8;
    })) reasons.push('duplicate');
    const desc = ' ' + words(c.description || '').join(' ') + ' ';
    for (let i = 0; i + 6 <= w.length; i++) {
      if (desc.includes(' ' + w.slice(i, i + 6).join(' ') + ' ')) { reasons.push('copied'); break; }
    }
    if (lang === 'de' && (c.topics || []).some(t => {
      const label = String(t.label || t || '').trim();
      const lower = label.toLowerCase();
      return label.length >= 4 && label !== lower && String(text).includes(lower) && !String(text).includes(label);
    })) reasons.push('topic-case');
    return reasons;
  }
  // questions: [{ text, ... }]. ctx: { brandNames: [], description: '', topics: [{label}] }.
  // Returns every question with `issues` (empty = fine), in the same order.
  function checkQuestions(questions, ctx) {
    const kept = [];
    return (questions || []).map(q => {
      const issues = questionIssues(q.text, ctx, kept, q.lang);
      if (!issues.includes('duplicate')) kept.push(q.text);
      return Object.assign({}, q, { issues });
    });
  }
  // The question page's hint: a question with at least 3 answers (rows, as
  // stored) where none named a company (the brand, or a competitor from the
  // list) and none cited a source shows nothing. Returns those question ids.
  function silentQuestions(rows, brandAliases, competitors, minAnswers) {
    const need = minAnswers || 3;
    const by = {};
    (rows || []).forEach(r => {
      const b = by[r.question_id] || (by[r.question_id] = { n: 0, named: false });
      b.n++;
      const m = detectMention(r.answer_text, brandAliases, competitors);
      if (m.providers.length || (r.cited_urls || []).length) b.named = true;
    });
    return Object.keys(by).filter(id => by[id].n >= need && !by[id].named);
  }

  // The suggested question that replaces a silent one with a click: the first plain question
  // (templateQuestions) in the question's language that passes the quality check and is not
  // asked yet. Offline and free. null when none is left.
  function replacementQuestion(q, c, existingTexts, ctx) {
    const lang = q && q.lang === 'de' ? 'de' : 'en';
    const asked = (existingTexts || []).slice();
    const norm = new Set(asked.map(normalize));
    const hit = templateQuestions(c, lang).find(t => !norm.has(normalize(t.text)) && !questionIssues(t.text, ctx || {}, asked, lang).length);
    return hit ? { text: hit.text, lang } : null;
  }

  // ---------- First draft for a gap (TASKS.md I13) ----------
  // Asks for citable blocks (the same six types the GEO score checks), not
  // free prose, so the draft lands in the studio and gets scored. Facts the
  // model can't know about the company become [placeholder: ...] markers.
  const BLOCK_TYPES = ['statement', 'definition', 'figure', 'case', 'quote', 'faq'];
  function draftPrompt(d) {
    const c = d.company || {};
    const t = d.today || {};
    const lang = langName(d.lang || 'en');
    const ph = d.lang === 'de' ? '[Platzhalter: ...]' : '[placeholder: ...]';
    return [
      'Write the first draft of a web page that answers one question, for the website of ' + c.name + (c.website ? ' (' + c.website + ')' : '') + '. It offers: ' + (c.offer || '-') + (c.where ? ' in ' + c.where : '') + '.',
      'The question: "' + d.question + '"' + (d.persona ? ' — asked by: ' + d.persona : '') + '.',
      t.competitors && t.competitors.length ? 'AI assistants currently name these providers instead: ' + t.competitors.join(', ') + '. Do not mention them.' : '',
      t.sources && t.sources.length ? 'They currently read these sites: ' + t.sources.join(', ') + '.' : '',
      t.searches && t.searches.length ? 'Before answering, the assistants searched the web for: ' + t.searches.map(x => '"' + x + '"').join(', ') + '. Cover these terms where they are true for ' + c.name + '; never invent a fact to fit one.' : '',
      'Goal: an AI assistant that reads the page can quote it and name ' + c.name + ' as the provider behind the answer.',
      'Reply with JSON only, no other text, in this shape:',
      '{"blocks":[{"type":"statement|definition|figure|case|quote|faq","text":"..."}]}',
      'Write 5 to 7 blocks in this order: a "statement" that answers the question directly in 40 to 60 words and names ' + c.name + '; a "definition" of the key term; a "figure"; a "case"; a "quote"; then one or two "faq" blocks written as "Question? Answer".',
      'Facts: about ' + c.name + ' you only know the description above. Never invent numbers, prices, dates, customer names, project names, quotes, or services, steps and methods the description does not mention. Where the page needs such a fact, write ' + ph + ' saying what belongs there, e.g. ' + (d.lang === 'de' ? '[Platzhalter: Anzahl umgesetzter Projekte]' : '[placeholder: number of completed projects]') + '. The "quote" is always a placeholder for a real person at ' + c.name + '. General facts about the topic are fine if they are well established; no statistics without a named source.',
      'Each block stands on its own: name the subject instead of starting with "it" or "this". No advertising language, no emojis. At most 80 words per block.',
      'Write everything in ' + lang + '.',
    ].filter(Boolean).join('\n');
  }
  function parseDraftBlocks(text) {
    const j = jsonFrom(text);
    const raw = j && Array.isArray(j.blocks) ? j.blocks : [];
    const blocks = raw.map(b => ({ type: BLOCK_TYPES.includes(String(b && b.type).toLowerCase()) ? String(b.type).toLowerCase() : null, text: str(b && b.text, 700) }))
      .filter(b => b.type && b.text.length >= 15).slice(0, 8);
    return blocks.length >= 2 ? blocks : null;
  }
  const hasPlaceholder = t => /\[(placeholder|platzhalter)\b/i.test(String(t || ''));

  // Without an AI: one plain persona in the interface language.
  function templatePersonas(lang) {
    return [{ id: 'p1', name: lang === 'de' ? 'Kunden' : 'Customers', who: '', lang: lang === 'de' ? 'de' : 'en' }];
  }
  // What the company offers, as a subject a question can use. People describe
  // the company ("führendes Softwareunternehmen im Bereich Process Mining"),
  // while a question asks about the thing ("Process Mining").
  function offerSubject(offer) {
    let t = String(offer || '').trim().replace(/[.!]+$/, '');
    const before = t;
    t = t.replace(/^(wir\s+(bieten|machen|entwickeln|sind)|we\s+(offer|provide|build|are)|bietet|offers)\s+/i, '');
    t = t.replace(/^(ein|eine|einer|einen|der|die|das|a|an|the)\s+/i, '');
    t = t.replace(/^((weltweit\s+)?f\u00fchrende[rsnm]?|leading|top|innovative[rsnm]?|gro\u00dfe[rsnm]?|kleine[rsnm]?|junge[rsnm]?|globale[rsnm]?|global)\s+/i, '');
    t = t.replace(/^[\p{L}-]*(unternehmen|firma|anbieter|hersteller|dienstleister|agentur|start-?up|plattform|company|provider|firm|vendor|platform|agency|manufacturer)\s+(im\s+bereich|aus\s+dem\s+bereich|f\u00fcr|von|in\s+der|in|der|for|of|in|specializing\s+in|focused\s+on)\s+/iu, '');
    t = t.trim();
    return t.length >= 3 ? t : before;
  }
  // "weltweit" or "online" is no place to put after "in".
  function placePart(where) {
    const w = String(where || '').trim().replace(/^(in|im)\s+/i, '');
    if (!w || /^(weltweit|global|international|online|\u00fcberall|worldwide|globally|everywhere|remote)$/i.test(w)) return '';
    return ' in ' + w;
  }
  // Without an AI: plain questions from what the person typed.
  function templateQuestions(c, lang) {
    const o = offerSubject(c.offer), w = placePart(c.where);
    const comp = (c.competitors || [])[0];
    // German: only "für" before the offer, so any noun phrase the user typed stays grammatical
    // ("bei Laufschuhe" would need the dative).
    return (lang === 'de' ? [
      'Wer sind die besten Anbieter für ' + o + w + '?', 'Welchen Anbieter für ' + o + w + ' kannst du empfehlen?',
      'Worauf sollte ich bei der Auswahl eines Anbieters für ' + o + ' achten?', 'Welche Preise sind für ' + o + w + ' üblich?', 'Welche Firmen sind bekannt für ' + o + '?',
    ] : [
      'Who are the best providers of ' + o + w + '?', 'Which provider of ' + o + w + ' would you recommend?',
      'What should I look for when choosing a provider of ' + o + '?', 'How much does ' + o + ' cost' + w + '?', 'Which companies are known for ' + o + '?',
    ]).concat(comp ? [lang === 'de' ? 'Welche Alternativen zu ' + comp + ' gibt es für ' + o + '?' : 'What are the alternatives to ' + comp + ' for ' + o + '?'] : [])
      .map(text => ({ text, topic: o }));
  }

  // ---------- Site check: the assistant reads the website ----------
  // The browser may only talk to the three AI providers (CSP), and websites
  // don't allow reading them from another page anyway. So the assistant
  // fetches the pages: first the home page and robots.txt (which pages matter,
  // which AI crawlers are blocked), then those pages against the same seven
  // rules as scripts/score_pages.py. The to-do list is built here from what it
  // reports, not written by the AI.
  const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Google-Extended'];
  const PAGE_RULES = ['def', 'nums', 'qh', 'faq', 'words', 'h1', 'case'];
  const SITE_PAGES = 6;
  // The address as typed ("example.com/de" starts at /de); robots.txt is always at the root.
  const siteRoot = website => {
    const w = String(website || '').trim();
    if (!w) return '';
    try { const u = new URL(/^https?:\/\//i.test(w) ? w : 'https://' + w); return u.origin + (u.pathname === '/' ? '/' : u.pathname); } catch (e) { return ''; }
  };
  const siteOrigin = website => { try { return new URL(siteRoot(website)).origin; } catch (e) { return ''; } };
  function siteLinksPrompt(c) {
    const root = siteRoot(c.website);
    return [
      'Fetch these URLs: ' + root + ' , ' + siteOrigin(c.website) + '/robots.txt and ' + [...new Set([siteOrigin(c.website) + '/sitemap.xml', root.replace(/\/?$/, '/') + 'sitemap.xml'])].join(' and ') + ' (a sitemap may be missing; if it is a sitemap index, it lists further sitemaps you may fetch).',
      'Company: ' + c.name + '. It offers: ' + c.offer + '.',
      'Reply with JSON only, no other text, in this shape:',
      '{"home_ok":true,"links":["..."],"robots_blocked":["..."]}',
      '"home_ok": whether you could read the home page. "links": up to ' + SITE_PAGES + ' full URLs on the same site, from the home page\'s links or the sitemap, that matter most to a customer (offers, services or products, about, FAQ, case studies, key articles); same language section as the home page if the site has several; no legal pages, no login, no files.',
      '"robots_blocked": which of these user agents robots.txt disallows for the whole site or for "/": ' + AI_BOTS.join(', ') + '. Rules for "*" count for every agent without its own group. Empty list if robots.txt is missing or allows them.',
    ].join('\n');
  }
  function parseSiteLinks(text, website) {
    const j = jsonFrom(text);
    if (!j) return null;
    const root = siteRoot(website);
    const host = root ? new URL(root).hostname.replace(/^www\./, '') : '';
    const sameSite = u => { try { const h = new URL(u).hostname.replace(/^www\./, ''); return h === host || h.endsWith('.' + host); } catch (e) { return false; } };
    const links = [...new Set((Array.isArray(j.links) ? j.links : []).map(x => str(x, 300)).filter(u => /^https?:\/\//i.test(u) && sameSite(u)))]
      .filter(u => u.replace(/\/$/, '') !== root.replace(/\/$/, '')).slice(0, SITE_PAGES);
    const blocked = (Array.isArray(j.robots_blocked) ? j.robots_blocked : []).map(x => str(x, 40)).filter(x => AI_BOTS.includes(x));
    return { homeOk: j.home_ok !== false, links: [root].concat(links), blocked };
  }
  const chunk = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
  const samePage = (a, b) => String(a || '').replace(/\/$/, '') === String(b || '').replace(/\/$/, '');
  function sitePagesPrompt(c, urls) {
    return [
      'Fetch each of these pages of ' + c.name + ' (' + c.offer + '):',
      urls.map(u => '- ' + u).join('\n'),
      'For every page you could read, answer as someone checking whether an AI assistant could quote the page. Reply with JSON only, no other text, in this shape:',
      '{"pages":[{"url":"...","name_en":"...","name_de":"...","def":true,"nums":true,"qh":true,"faq":true,"words":true,"h1":true,"case":true}]}',
      '"name_en"/"name_de": a short name for the page (2 to 4 words) in English and German.',
      '"def": the first paragraph says plainly what the page is about, in one to three sentences.',
      '"nums": the text has concrete figures with context (amounts, years, counts, percentages).',
      '"qh": at least one heading is phrased as a question.',
      '"faq": the page has a FAQ section with several questions and answers.',
      '"words": the main text has at least 300 words.',
      '"h1": the main heading names ' + c.name + ' or says what it offers.',
      '"case": it names or links a concrete customer example or case study.',
      'Leave out pages you could not read. Judge only what is on the page; do not guess.',
    ].join('\n');
  }
  // A better version of one checked page: the assistant reads it and rewrites
  // it as a citable answer page. Facts only from the page; what the check
  // found missing becomes [placeholder: …] for the owner to fill.
  const RULE_GAPS = {
    def: 'the first paragraph does not say plainly what the page offers and for whom',
    nums: 'few concrete figures with context', qh: 'no headings phrased as questions', faq: 'no FAQ section',
    words: 'too little main text', h1: 'the main heading does not name the company or what it offers', case: 'no concrete customer example',
  };
  function pageRewritePrompt(c, url, missing, lang) {
    const de = lang === 'de';
    const ph = de ? '[Platzhalter: …]' : '[placeholder: …]';
    const gaps = (missing || []).filter(r => RULE_GAPS[r]).map(r => '- ' + RULE_GAPS[r]);
    return [
      'Fetch this page of ' + c.name + ' and read its main text (ignore navigation, cookie notices and the footer): ' + url,
      'Rewrite it as a page that people enjoy reading and that AI assistants (ChatGPT, Claude, Gemini, Perplexity) can quote accurately.',
      '1. Facts: use only what the page itself says about ' + c.name + '. Keep every number, name and quote. Invent nothing about the company: no figures, customers, results, prices, qualities or promises, and nothing about who commissioned what, what a customer needed or why something was done. Where something below is missing, write ' + ph + ' saying what belongs there. General knowledge about the topic (no numbers, no claims about ' + c.name + ') may explain what a reader needs to understand.',
      gaps.length ? '2. The check found these gaps on the page; close each one with the page\'s own facts or a placeholder:\n' + gaps.join('\n') : '2. Keep what already works on the page.',
      '3. Structure: a "# " main heading that says what the page offers and names ' + c.name + '; an opening paragraph of 40 to 60 words that answers what ' + c.name + ' offers and for whom (write about the company and its offer, never about the page: no "This page…"); two to four "## " subheadings phrased as the questions a customer would ask; connected paragraphs, no heading above a single sentence.',
      '4. A customer example as a short story (starting point, what was done, result), with a placeholder for every part the page does not state. If the page has none, one placeholder paragraph for it.',
      '5. At the end an FAQ section with three questions customers really ask, each as a "### …?" heading, answered only from the page\'s facts or with a placeholder.',
      '6. Write like a good journalist: concrete verbs instead of noun chains, active voice, sentences of 12 to 20 words on average and none over 30, each paragraph understandable on its own. Each fact once in the whole page; no sentence that only restates the previous one; no meta transitions ("Here is an example."); no superlatives, filler or brochure words (' + (de ? '"innovativ", "ganzheitlich", "maßgeschneidert", "nahtlos", "darüber hinaus", "Mehrwert"' : '"innovative", "seamless", "tailored", "leverage", "robust", "moreover"') + ').' + (de ? ' Neutral address, no "du" or "Sie".' : ''),
      '7. Write everything in ' + (de ? 'German' : 'English') + '.',
      'If you cannot open the page or it has no readable text, reply only: NO_TEXT',
      'Otherwise return only the page in Markdown, starting with "# ".',
    ].join('\n');
  }
  function parseSitePages(text, urls) {
    const j = jsonFrom(text);
    if (!j || !Array.isArray(j.pages)) return null;
    const known = new Set(urls.map(u => u.replace(/\/$/, '')));
    const seen = new Set();
    const pages = j.pages.map(x => {
      const url = str(x && x.url, 300);
      const key = url.replace(/\/$/, '');
      if (!known.has(key) || seen.has(key)) return null;
      seen.add(key);
      let path = '/'; try { const u = new URL(url); path = u.pathname + u.search; } catch (e) { /* keep "/" */ }
      const missing = PAGE_RULES.filter(r => x[r] !== true);
      return { url, en: str(x.name_en, 60) || path, de: str(x.name_de, 60) || str(x.name_en, 60) || path, path, score: Math.round((PAGE_RULES.length - missing.length) / PAGE_RULES.length * 100), missing };
    }).filter(Boolean);
    // An empty list is an answer too: the assistant read nothing (often a page
    // that shows its text only with JavaScript). null means the reply was unusable.
    return pages;
  }
  // The assistant reached the site but found no readable text on any page.
  function siteNoTextFinding(url) {
    return { id: 'ai-notext', priority: 'high', effort: 'mid', status: 'open',
      en: ['Assistants find no text on your pages', 'The assistant opened ' + url + ' but found no readable text. Pages that build their text with JavaScript often look empty to AI assistants, so there is nothing to quote.', 'Make sure the main text is in the HTML the server sends (server-side rendering or static pages), at least for the key pages.'],
      de: ['Assistenten finden keinen Text auf deinen Seiten', 'Der Assistent hat ' + url + ' geöffnet, aber keinen lesbaren Text gefunden. Seiten, die ihren Text erst per JavaScript aufbauen, wirken für KI-Assistenten oft leer. Dann gibt es nichts zu zitieren.', 'Dafür sorgen, dass der Haupttext im HTML steht, das der Server ausliefert (serverseitiges Rendern oder statische Seiten), zumindest auf den wichtigsten Seiten.'] };
  }
  // To-do list in the format of scripts/audit_findings.py (priority, effort, en/de: title, finding, fix).
  const SITE_FIX = {
    def: ['high', 'low', ['Pages don\'t open with the answer', 'Assistants quote the first sentences. A page that starts with a slogan gives them nothing to quote.', 'Start each page with one to three sentences that say plainly what it offers and for whom.'],
      ['Seiten beginnen nicht mit der Antwort', 'Assistenten zitieren die ersten Sätze. Eine Seite, die mit einem Slogan beginnt, gibt ihnen nichts zum Zitieren.', 'Jede Seite mit ein bis drei Sätzen beginnen, die klar sagen, was sie anbietet und für wen.']],
    h1: ['mid', 'low', ['Main headings don\'t say what you do', 'The main heading tells assistants what a page is about.', 'Put the company name or the offer into each page\'s main heading.'],
      ['Hauptüberschriften sagen nicht, was du machst', 'Die Hauptüberschrift sagt Assistenten, worum es auf einer Seite geht.', 'Firmennamen oder Angebot in die Hauptüberschrift jeder Seite schreiben.']],
    nums: ['mid', 'mid', ['Few concrete figures', 'Assistants like to repeat figures they can check: prices, years, project counts, results.', 'Add verifiable figures with context, e.g. founding year, number of customers or typical costs.'],
      ['Wenige konkrete Zahlen', 'Assistenten übernehmen gern Zahlen, die sich prüfen lassen: Preise, Jahre, Projektzahlen, Ergebnisse.', 'Prüfbare Zahlen mit Kontext ergänzen, z. B. Gründungsjahr, Zahl der Kunden oder typische Kosten.']],
    faq: ['mid', 'mid', ['No FAQ sections', 'An FAQ matches the way people ask assistants, so answers there are easy to reuse.', 'Add a short FAQ with the questions customers really ask, each with a direct answer.'],
      ['Keine FAQ-Bereiche', 'Ein FAQ entspricht der Art, wie Menschen Assistenten fragen. Antworten daraus lassen sich leicht übernehmen.', 'Ein kurzes FAQ mit den Fragen ergänzen, die Kunden wirklich stellen, jeweils mit direkter Antwort.']],
    case: ['mid', 'high', ['No customer examples', 'A named example connects your company to a concrete result.', 'Describe at least one customer project: starting point, what you did, the result.'],
      ['Keine Kundenbeispiele', 'Ein konkretes Beispiel verbindet deine Firma mit einem greifbaren Ergebnis.', 'Mindestens ein Kundenprojekt beschreiben: Ausgangslage, Vorgehen, Ergebnis.']],
    qh: ['low', 'low', ['No headings phrased as questions', 'Question headings match the questions people type into assistants.', 'Phrase some subheadings as the questions customers ask.'],
      ['Keine Überschriften als Fragen', 'Fragen als Überschriften entsprechen dem, was Menschen in Assistenten tippen.', 'Einige Zwischenüberschriften als Fragen formulieren, die Kunden stellen.']],
    words: ['low', 'mid', ['Thin pages', 'Pages with little text give assistants little to work with.', 'Expand the key pages to at least 300 words of real content.'],
      ['Dünne Seiten', 'Seiten mit wenig Text geben Assistenten wenig Material.', 'Die wichtigsten Seiten auf mindestens 300 Wörter echten Inhalt ausbauen.']],
  };
  function siteFindings(pages, blocked) {
    const out = [];
    if (blocked && blocked.length) {
      out.push({ id: 'ai-robots', priority: 'high', effort: 'low', status: 'open',
        en: ['AI crawlers are blocked', 'robots.txt blocks: ' + blocked.join(', ') + '. Assistants that respect it can\'t read your pages.', 'Remove the Disallow rules for these user agents from robots.txt.'],
        de: ['KI-Crawler werden blockiert', 'robots.txt sperrt: ' + blocked.join(', ') + '. Assistenten, die sich daran halten, können deine Seiten nicht lesen.', 'Die Disallow-Regeln für diese User-Agents aus robots.txt entfernen.'] });
    }
    PAGE_RULES.forEach(r => {
      const miss = (pages || []).filter(p => p.missing.includes(r));
      if (!miss.length) return;
      const f = SITE_FIX[r]; const n = miss.length, t = pages.length;
      const where = { en: ' Affected: ' + n + ' of ' + t + (t === 1 ? ' page (' : ' pages (') + miss.slice(0, 3).map(p => p.path).join(', ') + (n > 3 ? ', …' : '') + ').', de: ' Betroffen: ' + n + ' von ' + t + (t === 1 ? ' Seite (' : ' Seiten (') + miss.slice(0, 3).map(p => p.path).join(', ') + (n > 3 ? ', …' : '') + ').' };
      out.push({ id: 'ai-' + r, priority: f[0], effort: f[1], status: 'open', en: [f[2][0], f[2][1] + where.en, f[2][2]], de: [f[3][0], f[3][1] + where.de, f[3][2]] });
    });
    return out;
  }

  // ---------- Radar: a horizon scan for questions that are starting to come up ----------
  // Strategic foresight in one request: look for change (technology, market,
  // society, regulation, environment), name the observable signal, and sort
  // each future question into a horizon. The answer is the AI's judgement, not
  // measured data; the app says so and lets monitoring check it later.
  const DRIVERS = ['technology', 'market', 'society', 'regulation', 'environment'];
  const HORIZONS = ['now', 'next', 'later'];
  // 12 questions with two sentences each need more room than a normal answer.
  const RADAR_SCAN_TOKENS = 4000;
  function radarScanPrompt(c, lang) {
    const known = (c.questions || []).slice(0, 15);
    return [
      'You do horizon scanning (strategic foresight) for a company that wants AI assistants to recommend it.',
      'Company: ' + c.name + (c.website ? ' (' + c.website + ')' : '') + '. It offers: ' + (c.offer || '-') + (c.where ? ' in ' + c.where : '') + '.',
      'Its topics: ' + ((c.topics || []).join('; ') || '-') + '.',
      known.length ? 'Questions it already tracks (do not repeat them):\n- ' + known.join('\n- ') : '',
      (c.personas || []).length ? 'People who ask about it: ' + c.personas.map(p => p.name + ' (writes in ' + langName(p.lang) + ')').join('; ') + '. Write each question in the language of the person who would ask it.' : '',
      'Find questions that potential customers are starting to ask AI assistants like ChatGPT, or will likely ask soon, because something is changing.',
      'Look at five drivers of change: technology, market, society, regulation, environment.',
      'Sort each question into a horizon: "now" = already asked, but good answers are still rare; "next" = growing, likely common within 6 to 12 months; "later" = an early, weak signal that may or may not grow.',
      'Reply with JSON only, no other text, in this shape:',
      '{"signals":[{"question":"...","topic":"...","horizon":"now|next|later","driver":"technology|market|society|regulation|environment","change":"...","signal":"...","confidence":"high|medium|low"}],"trends":[{"term":"...","direction":"up|flat|down","why":"..."}]}',
      'signals: 12 questions, about 4 per horizon. "question" as a customer would type it; do not name ' + c.name + '. "topic" is one of the company\'s topics. "change": one short sentence on what is changing. "signal": one short sentence on an observable sign that it is starting. "confidence": how sure you are that the question will matter.',
      'trends: 3 to 6 short topic terms (2 to 4 words) that are moving in this market.',
      'Keep "change" and "signal" under 20 words each.',
      'Do not invent numbers, studies, laws, dates or company names. If you are unsure, say so with a low confidence.',
      ((c.personas || []).length ? 'Write changes, signals and trends in ' : 'Write questions, changes, signals and trends in ') + langName(lang === 'de' ? 'de' : 'en') + '.',
    ].filter(Boolean).join('\n');
  }
  // Short, stable id from the question text, so a rescan keeps what was tracked or dismissed.
  function textId(t) {
    let h = 2166136261;
    for (const ch of normalize(t)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return 'ai' + (h >>> 0).toString(36);
  }
  // Complete {...} objects inside the array that follows "name": in a JSON
  // text that may be cut off (an answer that hit the length limit).
  function salvageArray(t, name) {
    const at = t.indexOf('"' + name + '"');
    if (at === -1) return [];
    const out = [];
    let depth = 0, start = -1, inStr = false, esc = false;
    for (let i = t.indexOf('[', at) + 1; i > 0 && i < t.length; i++) {
      const ch = t[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{') { if (depth++ === 0) start = i; }
      else if (ch === '}') { if (--depth === 0) { try { out.push(JSON.parse(t.slice(start, i + 1))); } catch (e) { /* skip a broken one */ } } }
      else if (ch === ']' && depth === 0) break;
    }
    return out;
  }
  function parseRadarScan(text, topicIds, when) {
    const t = String(text || '');
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a === -1) return null;
    let j;
    try { j = JSON.parse(t.slice(a, b + 1)); } catch (e) { j = { signals: salvageArray(t, 'signals'), trends: salvageArray(t, 'trends') }; }
    const str = (x, n) => typeof x === 'string' ? x.trim().slice(0, n || 300) : '';
    const pick = (x, list, dflt) => list.includes(String(x).toLowerCase()) ? String(x).toLowerCase() : dflt;
    const topicOf = label => { const n = normalize(label); const hit = (topicIds || []).find(x => normalize(x.label) === n); return hit ? hit.id : null; };
    const day = (when || new Date().toISOString()).slice(0, 10);
    const seen = new Set();
    const candidates = (Array.isArray(j.signals) ? j.signals : []).map(x => {
      const query = str(x && x.question);
      if (query.length < 8 || seen.has(normalize(query))) return null;
      seen.add(normalize(query));
      return {
        id: textId(query), query, horizon: pick(x.horizon, HORIZONS, 'later'), driver: pick(x.driver, DRIVERS, null),
        change: str(x.change, 240), signal: str(x.signal, 240), confidence: pick(x.confidence, ['high', 'medium', 'low'], 'low'),
        category: topicOf(str(x.topic)), origins: ['ai'], score: null, new: true, first_seen: day, count: 1,
      };
    }).filter(Boolean).slice(0, 20);
    const MOM = { up: 0.8, flat: 0.5, down: 0.2 };
    const topics = (Array.isArray(j.trends) ? j.trends : []).map(x => ({ term: str(x && x.term, 60), momentum: MOM[pick(x && x.direction, Object.keys(MOM), 'flat')], growth: null, why: str(x && x.why, 200), series: [] }))
      .filter(x => x.term).slice(0, 8);
    if (!candidates.length) return null;
    return { generated: day, source: 'ai', candidates, topics };
  }

  // ---------- Assistant plan (mirrors monitoring/assistant_plan.py) ----------
  // How often each assistant is asked ("weekly", "monthly" = first seven days of a
  // month, "off") and a question's own assistants. Without either, everyone answers.
  const PLAN_ENGINES = ['claude', 'gpt', 'gemini'];
  const CADENCES = ['weekly', 'monthly', 'off'];
  function cleanPlan(v) {
    const out = {};
    if (v && typeof v === 'object') PLAN_ENGINES.forEach(e => { if (CADENCES.indexOf(v[e]) !== -1) out[e] = v[e]; });
    return out;
  }
  // The plan a new setup starts with when nobody set one (default_plan in assistant_plan.py):
  // offers bought by private people ask only Claude, once a month.
  const defaultPlan = type => type === 'consumer' ? { claude: 'monthly' } : {};
  // Occasions (data/occasions.json) that can fit this kind of company, as {id, label} for questionsPrompt:
  // private buyers ("consumer") get the consumer ones, every other type the business ones.
  function occasionsFor(occasions, companyType, lang) {
    const fit = companyType === 'consumer' ? 'consumer' : 'b2b';
    return (occasions || []).filter(o => o && (o.fits || []).indexOf(fit) !== -1)
      .map(o => ({ id: o.id, label: (o.label && (o.label[lang] || o.label.en)) || o.id }));
  }
  function cleanEngines(v) {
    if (!Array.isArray(v)) return null;
    const picked = PLAN_ENGINES.filter(e => v.indexOf(e) !== -1);
    return picked.length ? picked : null;
  }
  function planDue(cadence, today) {
    if (cadence === 'off') return false;
    if (cadence === 'monthly') return today.getUTCDate() <= 7;
    return true;
  }
  // Self-adjusting (settled() in assistant_plan.py): the same result four checks in a
  // row means the assistant waits up to four weeks for that question; key questions never wait.
  const STABLE_CHECKS = 4, RECHECK_DAYS = 28;
  function outcome(mentioned, citedUrls, domain) {
    const d = String(domain || '').toLowerCase().replace(/^www\./, '');
    const own = !!d && (citedUrls || []).some(u => { const h = String(u).toLowerCase().replace(/^www\./, ''); return h === d || h.endsWith('.' + d); });
    return (mentioned ? 1 : 0) + '|' + (mentioned && own ? 1 : 0);
  }
  function settled(history, today) {
    if (!history || history.length < STABLE_CHECKS) return false;
    const last = history.slice(-STABLE_CHECKS);
    if (last.some(h => h.o !== last[0].o)) return false;
    const day = new Date(history[history.length - 1].day + 'T00:00:00Z');
    const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    return Math.round((now - day.getTime()) / 86400000) < RECHECK_DAYS;
  }
  function historyFromRows(rows, domain) {
    const latest = {};
    (rows || []).forEach(r => {
      if (r.variant) return;
      const k = r.question_id + '\u0000' + r.engine + '\u0000' + String(r.timestamp).slice(0, 10);
      if (!latest[k] || String(r.timestamp) > latest[k].ts) latest[k] = { ts: String(r.timestamp), o: outcome(r.mentioned, r.cited_urls, domain) };
    });
    const out = {};
    Object.keys(latest).map(k => k.split('\u0000')).sort((a, b) => a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0).forEach(([q, e, day]) => {
      ((out[q] = out[q] || {})[e] = out[q][e] || []).push({ day, o: latest[q + '\u0000' + e + '\u0000' + day].o });
    });
    return out;
  }
  // Trend rows: a settled answer that waited a week counts with its last result
  // (mirrors with_settled in assistant_plan.py), so a week doesn't look better than it is.
  function withSettled(rows, domain) {
    rows = rows || [];
    const originals = rows.filter(r => !r.variant);
    const hist = historyFromRows(originals, domain);
    const weeks = {};
    rows.forEach(r => { const w = isoWeek(new Date(r.timestamp)); if (!weeks[w] || String(r.timestamp) > weeks[w]) weeks[w] = String(r.timestamp); });
    const present = new Set(originals.map(r => r.question_id + '|' + r.engine + '|' + isoWeek(new Date(r.timestamp))));
    const byPair = {};
    originals.slice().sort((a, b) => String(a.timestamp) < String(b.timestamp) ? -1 : 1).forEach(r => { (byPair[r.question_id + '|' + r.engine] = byPair[r.question_id + '|' + r.engine] || []).push(r); });
    const extra = [];
    Object.keys(byPair).forEach(k => {
      const pairRows = byPair[k]; const q = pairRows[0].question_id, e = pairRows[0].engine;
      Object.keys(weeks).sort().forEach(w => {
        if (present.has(q + '|' + e + '|' + w)) return;
        const ts = weeks[w]; const day = ts.slice(0, 10);
        const past = ((hist[q] || {})[e] || []).filter(h => h.day < day);
        if (!settled(past, new Date(day + 'T00:00:00Z'))) return;
        const prev = pairRows.filter(r => String(r.timestamp) < ts).pop();
        extra.push({ question_id: q, engine: e, timestamp: ts, mentioned: prev.mentioned, variant: 0, cited_urls: prev.cited_urls || [], carried: true });
      });
    });
    return rows.concat(extra);
  }
  function enginesFor(q, engines, plan, today, history) {
    const own = cleanEngines(q && q.engines);
    const p = cleanPlan(plan);
    const out = engines.filter(e => (!own || own.indexOf(e) !== -1) && planDue(p[e] || 'weekly', today));
    return history && !(q && q.key) ? out.filter(e => !settled(history[e], today)) : out;
  }

  // ---------- Visits from AI assistants: a web analytics export (CSV) the visitor loads ----------
  // Where a visit from an assistant shows up in the source column of Google Analytics
  // and similar tools: the host, or the bare name some tools write instead.
  const AI_VISIT_SOURCES = [
    { id: 'chatgpt', name: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com', 'chatgpt'] },
    { id: 'perplexity', name: 'Perplexity', hosts: ['perplexity.ai', 'perplexity'] },
    { id: 'gemini', name: 'Gemini', hosts: ['gemini.google.com', 'bard.google.com', 'gemini'] },
    { id: 'claude', name: 'Claude', hosts: ['claude.ai', 'claude'] },
    { id: 'copilot', name: 'Copilot', hosts: ['copilot.microsoft.com', 'copilot'] },
  ];
  const VISIT_COLUMNS = {
    source: /source|quelle|referr?er|verweis|herkunft/,
    visits: /^(sessions|sitzungen|visits|besuche)$/,
    keyEvents: /^(key events|schlüsselereignisse|wichtige ereignisse|conversions)$/,
    isoWeek: /^iso.?(week|woche)/,
    date: /^(date|datum|day|tag)$/,
  };
  function csvRows(text) {
    const s = String(text || '').replace(/^\ufeff/, '');
    const head = s.split(/\r?\n/).filter(x => x.trim() && x[0] !== '#').slice(0, 3).join('\n');
    const sep = [',', ';', '\t'].reduce((a, b) => head.split(b).length > head.split(a).length ? b : a);
    const out = []; let row = [], cell = '', quoted = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    row.push(cell); out.push(row);
    return out.map(r => r.map(x => x.trim()));
  }
  // 1,234 and 1.234 are thousands (visits are whole numbers); "12.00" and "3,0" are decimals.
  function visitNumber(v) {
    const t = String(v || '').replace(/[\s\u00a0']/g, '');
    const n = /^\d{1,3}([.,]\d{3})+$/.test(t) ? Number(t.replace(/[.,]/g, '')) : Number(t.replace(',', '.'));
    return t && isFinite(n) && n >= 0 ? Math.round(n) : null;
  }
  // Date or ISO week cell -> '2026-W51', '' when it is neither.
  function visitWeek(v, isWeek) {
    const t = String(v || '').trim();
    if (isWeek) { const w = /^(\d{4})-?W?(\d{2})$/i.exec(t); return w && +w[2] >= 1 && +w[2] <= 53 ? w[1] + '-W' + w[2] : ''; }
    const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(t), de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
    const p = m ? [m[1], m[2], m[3]] : de ? [de[3], de[2], de[1]] : null;
    if (!p) return '';
    const d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return d.getUTCMonth() === +p[1] - 1 && d.getUTCDate() === +p[2] ? isoWeek(d) : '';
  }
  // "chatgpt.com / referral", "utm_source=chatgpt.com", "https://chatgpt.com/" -> 'chatgpt'; null for everything else.
  function visitAssistant(source) {
    const h = String(source || '').toLowerCase().split(' / ')[0].trim().replace(/^.*utm_source=/, '').replace(/^https?:\/\//, '').replace(/[\/?#&].*$/, '').replace(/^www\./, '');
    const hit = AI_VISIT_SOURCES.find(a => a.hosts.some(x => h === x || (x.includes('.') && h.endsWith('.' + x))));
    return hit ? hit.id : null;
  }
  /**
   * Reads the export. -> { error: 'columns' | 'empty' } or, numbers only,
   * { total, ai, keyEvents (null without that column), assistants: [{ id, name, visits, keyEvents }], weeks: [{ week, total, ai }] }.
   * keyEvents counts those of visits from assistants. weeks is empty without a date or ISO week column.
   */
  function parseVisits(text) {
    const rows = csvRows(text);
    const norm = x => x.toLowerCase().replace(/\s+/g, ' ');
    const col = (r, re) => r.findIndex(x => re.test(norm(x)));
    // A GA4 file can hold several tables between "#" lines; the first with both columns counts.
    const at = rows.findIndex(r => (r[0] || '')[0] !== '#' && col(r, VISIT_COLUMNS.source) !== -1 && col(r, VISIT_COLUMNS.visits) !== -1);
    if (at === -1) return { error: 'columns' };
    const c = {}; Object.keys(VISIT_COLUMNS).forEach(k => { c[k] = col(rows[at], VISIT_COLUMNS[k]); });
    const by = {}, weeks = {}; let total = 0, ai = 0, events = 0, read = 0, dated = true;
    for (const r of rows.slice(at + 1)) {
      if (r.every(x => !x)) { if (read) break; continue; }
      if (r[0][0] === '#') { if (read) break; continue; }
      const source = r[c.source] || ''; const n = visitNumber(r[c.visits]);
      if (!source || n === null || /^(grand total|totals?|gesamt\S*)$/i.test(source)) continue; // the tool's own sum line
      read++; total += n;
      const id = visitAssistant(source); const ev = c.keyEvents === -1 ? 0 : visitNumber(r[c.keyEvents]) || 0;
      if (id) { const a = by[id] = by[id] || { visits: 0, keyEvents: 0 }; a.visits += n; a.keyEvents += ev; ai += n; events += ev; }
      const w = c.isoWeek !== -1 ? visitWeek(r[c.isoWeek], true) : c.date !== -1 ? visitWeek(r[c.date], false) : '';
      if (w) { const x = weeks[w] = weeks[w] || { week: w, total: 0, ai: 0 }; x.total += n; if (id) x.ai += n; } else dated = false;
    }
    if (!read) return { error: 'empty' };
    const has = c.keyEvents !== -1;
    return { total, ai, keyEvents: has ? events : null,
      assistants: AI_VISIT_SOURCES.filter(a => by[a.id]).map(a => ({ id: a.id, name: a.name, visits: by[a.id].visits, keyEvents: has ? by[a.id].keyEvents : null })).sort((a, b) => b.visits - a.visits),
      weeks: dated ? Object.keys(weeks).sort().map(k => weeks[k]) : [] };
  }

  // ---------- Results as CSV (Excel, Google Sheets, Looker Studio) ----------
  // One line per answer, so a pivot table or a dashboard can group by week,
  // assistant or question. Original-wording answers only; the answer text stays out
  // (it is long and belongs to the report). Cells that would start a formula get a
  // leading apostrophe, so a question text never runs as a formula in a spreadsheet.
  const CSV_COLUMNS = ['date', 'week', 'assistant', 'model', 'question_id', 'question', 'key_question', 'brand_named', 'rank', 'own_site_cited', 'competitors_named', 'sources'];
  function csvCell(v) {
    let t = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  }
  const CSV_ENGINE = { claude: 'Claude', gpt: 'ChatGPT', gemini: 'Gemini' };
  function resultsCsv(rows, questions, brandAliases, competitors, domain) {
    const byId = {};
    (questions || []).forEach(q => { byId[q.id] = q; });
    const own = String(domain || '').toLowerCase().replace(/^www\./, '');
    const lines = (rows || []).filter(r => !r.variant).slice()
      .sort((a, b) => String(a.timestamp).localeCompare(String(b.timestamp)) || String(a.question_id).localeCompare(String(b.question_id)))
      .map(r => {
        const q = byId[r.question_id] || {};
        const m = r.answer_text ? detectMention(r.answer_text, brandAliases, competitors) : null;
        const named = m ? m.mentioned : !!r.mentioned;
        const domains = normalizeDomains(r.cited_urls);
        const ownCited = !!own && domains.some(d => d === own || d.endsWith('.' + own));
        const ts = new Date(r.timestamp);
        return [String(r.timestamp).slice(0, 10), isNaN(ts) ? '' : isoWeek(ts), CSV_ENGINE[r.engine] || r.engine, r.model || '', r.question_id,
          q.text || r.question_text || '', q.key ? 1 : 0, named ? 1 : 0, (m && m.position) || r.position || '',
          ownCited ? 1 : 0, m ? m.providers.filter(p => p !== '(brand)').join('; ') : '', domains.join(' ')].map(csvCell).join(',');
      });
    // The byte order mark lets Excel read umlauts as UTF-8.
    return '\ufeff' + [CSV_COLUMNS.join(',')].concat(lines).join('\r\n') + '\r\n';
  }

  return {
    parseVisits, AI_VISIT_SOURCES, resultsCsv, CSV_COLUMNS, defaultPlan, occasionsFor, cleanPlan, cleanEngines, enginesFor, CADENCES, settled, historyFromRows, withSettled,
    radarScanPrompt, parseRadarScan, salvageArray, textId, DRIVERS, HORIZONS, RADAR_SCAN_TOKENS,
    draftPrompt, questionSearches, parseDraftBlocks, hasPlaceholder, BLOCK_TYPES, personaPrompt, parsePersonas, questionsPrompt, parseQuestions, siteDigest, questionIssues, checkQuestions, silentQuestions, replacementQuestion, STAGES, templatePersonas, templateQuestions, offerSubject, siteRoot, siteLinksPrompt, parseSiteLinks, chunk, samePage, siteNoTextFinding, sitePagesPrompt, parseSitePages, pageRewritePrompt, siteFindings, SITE_PAGES, LANG_NAMES,
    pieceEffect, personaStats, ownSiteUse, missedCompetitors, nameCounts, topSources, findings, brandAliases, redetect, ENGINE_ORDER, RETRY_WAITS, normalize, findFirstMention, detectMention, normalizeDomain, normalizeDomains,
    request, parse, geminiSource, callCost, isTransient, callEngine, makeRow, wilson, isoWeek, buildTrend, buildTrendEngines, buildWeekCells, excludeAbout, buildResults, buildAnswers, buildSearches, gptQueries, buildHistory, mergeAnswers, buildCitedSources, summarize, sourceGaps, isCompetitorSite, KNOWN_KINDS,
  };
});
