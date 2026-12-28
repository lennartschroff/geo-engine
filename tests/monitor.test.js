// Unit tests for app/monitor.js (in-browser monitoring). No network: the
// provider calls get a fake fetch. Run: node --test tests/monitor.test.js
'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../app/monitor.js');

describe('detectMention (same rules as mention_detection.py)', () => {
  test('rank among named providers, brand by any alias', () => {
    const r = M.detectMention('Try Peec or Otterly. GEO Engine is open source.', ['GEO Engine', 'lennartschroff/geo-engine'], ['Peec', 'Otterly']);
    assert.deepEqual(r, { mentioned: true, position: 3, providers: ['Peec', 'Otterly', '(brand)'] });
  });
  test('hyphens and case are ignored, but not inside longer words', () => {
    assert.equal(M.detectMention('tailspin-robotics leads', ['Tailspin Robotics'], []).mentioned, true);
    assert.equal(M.detectMention('Tailspinner is different', ['Tailspin'], []).mentioned, false);
  });
  test('umlauts are word characters', () => {
    assert.equal(M.detectMention('Mündlich', ['Mü'], []).mentioned, false);
  });
  test('not mentioned keeps the competitors it found', () => {
    assert.deepEqual(M.detectMention('Peec is good', ['Brand'], ['Peec']), { mentioned: false, position: null, providers: ['Peec'] });
  });
});

describe('shared cases (tests/fixtures/mention_cases.json, also run by pytest)', () => {
  const cases = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, 'fixtures', 'mention_cases.json'), 'utf8')).cases;
  for (const c of cases) {
    test(c.id, () => {
      const r = M.detectMention(c.text, c.aliases, c.competitors);
      assert.deepEqual({ mentioned: r.mentioned, position: r.position, providers_mentioned: r.providers }, { mentioned: c.mentioned, position: c.position, providers_mentioned: c.providers_mentioned }, c.why);
    });
  }
});

describe('domains', () => {
  test('normalized and deduplicated', () => {
    assert.deepEqual(M.normalizeDomains(['https://www.Example.com/a?x=1', 'http://example.com/', 'sub.example.com', 'not a url']),
      ['example.com', 'sub.example.com']);
  });
});

describe('provider requests and responses', () => {
  test('Claude: browser opt-in header, web search tool, text and search results parsed', () => {
    const { url, init } = M.request('claude', { model: 'claude-sonnet-5', max_searches: 1 }, 'Q?', 'k');
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(init.headers['x-api-key'], 'k');
    assert.equal(JSON.parse(init.body).tools[0].max_uses, 1);
    const out = M.parse('claude', { content: [
      { type: 'server_tool_use', name: 'web_search', input: { query: 'brand tracking tools' } },
      { type: 'server_tool_use', name: 'web_fetch', input: { url: 'https://x.org' } },
      { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.com/x' }] },
      { type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }],
      usage: { input_tokens: 1000, cache_read_input_tokens: 500, output_tokens: 200, server_tool_use: { web_search_requests: 2 } } });
    assert.deepEqual(out, { answer_text: 'Hello world', cited_urls: ['https://a.com/x'], usage: { input: 1500, output: 200, searches: 2 }, search_queries: ['brand tracking tools'] });
  });
  test('Claude web fetch: basic tool and a content cap on request', () => {
    const tools = cfg => JSON.parse(M.request('claude', Object.assign({ model: 'm', max_searches: 0 }, cfg), 'Q', 'k').init.body).tools;
    assert.deepEqual(tools({ fetch_pages: 2 }), [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 2 }]);
    assert.deepEqual(tools({ fetch_pages: 1, fetch_basic: true, fetch_max_tokens: 8000 }), [{ type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 1, max_content_tokens: 8000 }]);
  });
  test('Claude without searches sends no tools', () => {
    assert.equal(JSON.parse(M.request('claude', { model: 'm', max_searches: 0 }, 'Q', 'k').init.body).tools, undefined);
    // Thinking stays off (billed as output) unless a call asks for it, as writing with Opus does.
    assert.deepEqual(JSON.parse(M.request('claude', { model: 'm' }, 'Q', 'k').init.body).thinking, { type: 'disabled' });
    assert.deepEqual(JSON.parse(M.request('claude', { model: 'm', thinking: 'adaptive' }, 'Q', 'k').init.body).thinking, { type: 'adaptive' });
  });
  test('Gemini: key in a header, never in the URL; grounding chunks become citations', () => {
    const { url, init } = M.request('gemini', { model: 'gemini-3.5-flash-lite', grounding: false }, 'Q?', 'secret');
    assert.ok(!url.includes('secret'));
    assert.equal(init.headers['x-goog-api-key'], 'secret');
    assert.equal(JSON.parse(init.body).tools, undefined);
    const out = M.parse('gemini', { candidates: [{ content: { parts: [{ text: 'A' }, { text: 'B' }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://b.org' } }], webSearchQueries: ['geo tools', 'geo vs seo'] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2 } });
    assert.deepEqual(out, { answer_text: 'AB', cited_urls: ['https://b.org'], usage: { input: 10, output: 7, searches: 0 }, search_queries: ['geo tools', 'geo vs seo'] });
  });
  test('ChatGPT: output_text parts and url citations', () => {
    const out = M.parse('gpt', { output: [{ type: 'web_search_call', action: { type: 'search', query: 'llm visibility', queries: ['llm visibility', 'geo audit'] } },
      { type: 'web_search_call', action: { type: 'open_page', url: 'https://x.org' } }, { type: 'message', content: [
      { type: 'output_text', text: 'Hi', annotations: [{ type: 'url_citation', url: 'https://c.net' }] }] }], usage: { input_tokens: 4, output_tokens: 3 } });
    assert.deepEqual(out, { answer_text: 'Hi', cited_urls: ['https://c.net'], usage: { input: 4, output: 3, searches: 2 }, search_queries: ['llm visibility', 'geo audit'] });
  });
  test('search queries are deduplicated and counted per question and assistant, on the latest original answer', () => {
    const row = (engine, when, q, variant) => ({ question_id: 'q1', engine, model: 'm', timestamp: when, mentioned: 0, cited_urls: [], answer_text: 'a', variant: variant || 0, search_queries: q });
    const rows = [row('claude', '2026-12-01T06:00:00Z', ['Geo tools', 'geo   audit']), row('claude', '2026-12-08T06:00:00Z', ['geo tools']),
      row('claude', '2026-12-08T06:00:00Z', ['rephrased only'], 1), row('gpt', '2026-12-08T06:00:00Z', []), { question_id: 'q1', engine: 'gemini', timestamp: '2026-12-08T06:00:00Z', answer_text: 'x', cited_urls: [] }];
    const a = M.buildAnswers(rows).q1;
    assert.deepEqual(a.find(x => x.engine === 'claude' && !x.variant).searches, [{ q: 'Geo tools', n: 2 }, { q: 'geo audit', n: 1 }, { q: 'rephrased only', n: 1 }]);
    assert.deepEqual(a.find(x => x.engine === 'claude' && x.variant).searches, undefined);
    assert.equal(a.find(x => x.engine === 'gpt').searches, undefined);
    assert.equal(a.find(x => x.engine === 'gemini').searches, undefined);
    assert.deepEqual(M.makeRow({ id: 'q1' }, 'claude', 'm', 'Q', { answer_text: 'x', cited_urls: [], search_queries: ['a'] }, ['Brand'], []).search_queries, ['a']);
    assert.deepEqual(M.makeRow({ id: 'q1' }, 'claude', 'm', 'Q', { answer_text: 'x', cited_urls: [] }, ['Brand'], []).search_queries, []);
  });
  test('call cost from reported tokens: model price, searches, Gemini paid unless marked free', () => {
    const u = { input: 1e6, output: 1e5, searches: 2 };
    assert.equal(M.callCost('claude', { model: 'claude-opus-5-5' }, u).toFixed(2), '6.02'); // 4 + 2 + 0.02
    assert.equal(M.callCost('claude', { model: 'claude-sonnet-5' }, u).toFixed(2), '3.02');
    assert.equal(M.callCost('gemini', { model: 'x', free_tier: true }, u), 0);
    assert.equal(M.callCost('gemini', { model: 'gemini-3.5-flash-lite' }, u).toFixed(2), '0.55'); // 0.3 + 0.25
    assert.equal(M.callCost('claude', { model: 'm' }, undefined), 0);
  });
});

describe('callEngine retries like run.py', () => {
  const ok = body => ({ ok: true, status: 200, json: async () => body });
  const fail = (status, message) => ({ ok: false, status, json: async () => ({ error: { message } }) });
  test('overload is retried, then succeeds', async () => {
    const replies = [fail(529, 'Overloaded'), fail(503, 'high demand'), ok({ content: [{ type: 'text', text: 'done' }] })];
    const waits = [];
    const out = await M.callEngine('claude', { model: 'm', max_searches: 0 }, 'Q', 'k', { fetch: async () => replies.shift(), sleep: async s => waits.push(s) });
    assert.equal(out.answer_text, 'done');
    assert.deepEqual(waits, M.RETRY_WAITS);
  });
  test('a wrong key fails at once with its status', async () => {
    await assert.rejects(M.callEngine('claude', { model: 'm', max_searches: 0 }, 'Q', 'k', { fetch: async () => fail(401, 'invalid x-api-key'), sleep: async () => { throw new Error('no wait'); } }),
      e => e.status === 401 && /invalid/.test(e.message));
  });
});

describe('summarize (same as export_monitoring.py)', () => {
  const brand = { domain: 'lennartschroff.github.io', aliases: ['GEO Engine'] };
  const t = '2026-11-23T10:00:00.000Z';
  const row = (q, e, text, urls, when) => M.makeRow({ id: q }, e, 'm', 'Q', { answer_text: text, cited_urls: urls }, brand.aliases, ['Peec'], new Date(when || t));
  test('status codes: cited, mentioned, absent, not run; competitor named first', () => {
    const rows = [
      row('q1', 'claude', 'Peec and GEO Engine.', ['https://lennartschroff.github.io/geo-engine/']),
      row('q1', 'gemini', 'GEO Engine.', []),
      row('q2', 'claude', 'Peec only.', ['https://peec.ai']),
    ];
    const s = M.summarize(rows, brand, ['Peec']);
    assert.deepEqual(s.results.q1, { competitor: 'Peec', r: 'c2 n m1' });
    assert.deepEqual(s.results.q2, { competitor: 'Peec', r: 'a n n' });
    assert.deepEqual(s.cited_sources.map(x => [x.name, x.cites]), [['lennartschroff.github.io', 1], ['peec.ai', 1]]);
    assert.equal(s.trend_ci[0].week, '2026-W48');
    assert.equal(s.trend_ci[0].rate, 67);
    assert.deepEqual(Object.keys(s.trend_engines), ['claude', 'gemini']);
    assert.equal(s.trend_engines.claude[0].rate, 50);
    assert.equal(s.trend_engines.gemini[0].rate, 100);
  });
  test('week_cells: questions, assistants and models per week, like build_week_cells', () => {
    const rows = [
      row('q1', 'claude', 'GEO Engine.', [], '2026-12-01T10:00:00Z'),
      row('q1', 'claude', 'Peec.', [], '2026-12-02T10:00:00Z'),
      row('q2', 'gpt', 'GEO Engine.', [], '2026-12-08T10:00:00Z'),
    ];
    const w = M.summarize(rows, brand, ['Peec']).week_cells;
    assert.deepEqual(w.map(x => x.week), ['2026-W49', '2026-W50']);
    assert.deepEqual(w[0].cells, { q1: { claude: [1, 2] } });
    assert.deepEqual(w[0].models, { claude: ['m'] });
    assert.deepEqual(w[1].cells, { q2: { gpt: [1, 1] } });
  });
  test('questions about the brand stay out of rate and sources, not out of results', () => {
    const rows = [
      row('q1', 'claude', 'Peec only.', ['https://peec.ai']),
      row('q9', 'claude', 'GEO Engine is a tool.', ['https://wiki.example']),
    ];
    const s = M.summarize(rows, brand, ['Peec'], ['q9']);
    assert.equal(s.trend_ci[0].n, 1);
    assert.equal(s.trend_ci[0].rate, 0);
    assert.equal(s.trend_engines.claude[0].n, 1);
    assert.deepEqual(s.cited_sources.map(x => x.name), ['peec.ai']);
    assert.equal(s.results.q9.r, 'm1 n n');
    assert.equal(M.summarize(rows, brand, ['Peec']).trend_ci[0].n, 2);
  });
  test('the newest answer per question and engine wins', () => {
    const rows = [row('q1', 'claude', 'GEO Engine', [], '2026-11-01T00:00:00Z'), row('q1', 'claude', 'nothing', [], '2026-11-20T00:00:00Z')];
    assert.equal(M.summarize(rows, brand, []).results.q1.r, 'a n n');
  });
  test('wilson interval matches the Python version', () => {
    const [lo, hi] = M.wilson(2, 30);
    assert.equal(Math.round(lo * 100), 2);
    assert.equal(Math.round(hi * 100), 21);
  });
});

describe('onboarding: personas and their questions', () => {
  test('personas: JSON inside prose and fences, language codes cleaned, duplicates and junk dropped', () => {
    const text = 'Sure!\n```json\n' + JSON.stringify({
      personas: [{ name: 'Landwirt in Bayern', who: 'Owns farmland.', language: 'DE' }, { name: 'landwirt in bayern', language: 'de' }, { name: '', language: 'en' }, { name: 'Investor', language: 'english' }],
      topics: [{ label: 'Agri-PV', keywords: ['agri-pv', ' solar '] }, { label: '' }],
      competitors: ['Next2Sun', 'Next2Sun', ''],
    }) + '\n```';
    assert.deepEqual(M.parsePersonas(text), {
      personas: [{ id: 'p1', name: 'Landwirt in Bayern', who: 'Owns farmland.', lang: 'de' }, { id: 'p2', name: 'Investor', who: '', lang: 'en' }],
      topics: [{ label: 'Agri-PV', keywords: ['agri-pv', 'solar'] }],
      competitors: ['Next2Sun'],
    });
    assert.equal(M.parsePersonas('{"personas":[]}'), null);
    assert.equal(M.parsePersonas('I cannot help with that.'), null);
  });
  test('questions: tied to a persona and its language, unknown persona falls back to the first', () => {
    const P = [{ id: 'p1', name: 'Landwirt', lang: 'de' }, { id: 'p2', name: 'Investor', lang: 'en' }];
    const text = JSON.stringify({ questions: [
      { text: 'Kann ich meine Ackerfläche für Agri-PV verpachten?', persona: 'p1', topic: 'Agri-PV' },
      { text: 'What returns do agrivoltaic projects offer?', persona: 'p2' },
      { text: 'Wer plant Agri-PV-Anlagen in Bayern?', persona: 'p9' },
      { text: 'short', persona: 'p1' },
      { text: 'kann ich meine ackerfläche für agri-pv verpachten', persona: 'p1' },
    ] });
    assert.deepEqual(M.parseQuestions(text, P), [
      { text: 'Kann ich meine Ackerfläche für Agri-PV verpachten?', topic: 'Agri-PV', persona: 'p1', lang: 'de' },
      { text: 'What returns do agrivoltaic projects offer?', topic: '', persona: 'p2', lang: 'en' },
      { text: 'Wer plant Agri-PV-Anlagen in Bayern?', topic: '', persona: 'p1', lang: 'de' },
    ]);
    assert.equal(M.parseQuestions('{"questions":[]}', P), null);
  });
  test('questions in another language than the app carry a translation for display only', () => {
    const P = [{ id: 'p1', name: 'Landwirt', lang: 'de' }, { id: 'p2', name: 'Investor', lang: 'en' }];
    const text = JSON.stringify({ questions: [
      { text: 'What returns do agrivoltaic projects offer?', persona: 'p2', tr: 'Welche Renditen bieten Agri-PV-Projekte?' },
      { text: 'Wer plant Agri-PV-Anlagen in Bayern?', persona: 'p1', tr: 'Wer plant Agri-PV-Anlagen in Bayern?' },
    ] });
    const q = M.parseQuestions(text, P);
    assert.equal(q[0].tr, 'Welche Renditen bieten Agri-PV-Projekte?');
    assert.equal(q[1].tr, undefined); // a "translation" that is the same text is dropped
    assert.match(M.questionsPrompt({ name: 'A', offer: 'b' }, P, [], [], 'de'), /"tr": only for a question not written in German/);
    assert.doesNotMatch(M.questionsPrompt({ name: 'A', offer: 'b' }, P, [], []), /"tr"/);
  });
  test('prompts: persona languages are spelled out, the company is never put into questions', () => {
    const c = { name: 'Acme', offer: 'agri-PV', where: 'Bavaria' };
    assert.match(M.personaPrompt(c, 'de'), /ISO 639-1/);
    assert.match(M.personaPrompt(c, 'de'), /in German\.$/);
    const q = M.questionsPrompt(c, [{ id: 'p1', name: 'Landwirt', who: 'Hat Flächen', lang: 'de' }, { id: 'p2', name: 'Investor', lang: 'en' }], [{ label: 'Agri-PV' }]);
    assert.match(q, /- p1: Landwirt \(Hat Flächen\), writes in German/);
    assert.match(q, /- p2: Investor, writes in English/);
    assert.match(q, /Do not name Acme/);
  });
  test('templates without an AI: one persona, plain questions in both languages', () => {
    assert.deepEqual(M.templatePersonas('de'), [{ id: 'p1', name: 'Kunden', who: '', lang: 'de' }]);
    const en = M.templateQuestions({ offer: 'tax advice', where: 'Munich' }, 'en');
    assert.equal(en[0].text, 'Who are the best providers of tax advice in Munich?');
    assert.ok(M.templateQuestions({ offer: 'Steuerberatung', where: '' }, 'de')[0].text.startsWith('Wer sind die besten Anbieter für Steuerberatung?'));
  });
});

describe('radar scan', () => {
  const company = { name: 'Acme', website: 'acme.example', offer: 'bike repair', where: 'Berlin', topics: ['Repair', 'E-bikes'], questions: ['Who fixes bikes fast?'] };
  test('prompt names the company, its topics, the drivers and the language', () => {
    const p = M.radarScanPrompt(company, 'de');
    assert.match(p, /Acme \(acme\.example\)/);
    assert.match(p, /Repair; E-bikes/);
    assert.match(p, /Who fixes bikes fast\?/);
    assert.match(p, /regulation/);
    assert.match(p, /in German/);
  });
  test('with personas, each question is written in its asker\'s language', () => {
    const p = M.radarScanPrompt(Object.assign({}, company, { personas: [{ name: 'Landwirt', lang: 'de' }, { name: 'Investor', lang: 'en' }] }), 'en');
    assert.match(p, /Landwirt \(writes in German\); Investor \(writes in English\)/);
    assert.match(p, /Write changes, signals and trends in English\./);
  });
  test('parses signals into radar candidates, defensively', () => {
    const txt = 'Here you go:\n```json\n' + JSON.stringify({
      signals: [
        { question: 'Can I get my e-bike battery repaired instead of replaced?', topic: 'e-bikes', horizon: 'NEXT', driver: 'regulation', change: 'Right-to-repair rules.', signal: 'Repair cafés list batteries.', confidence: 'medium' },
        { question: 'Can I get my e-bike battery repaired instead of replaced?', topic: 'E-bikes', horizon: 'now' },
        { question: 'short', horizon: 'now' },
        { question: 'Which bike shop does same-day repairs near me?', topic: 'Unknown', horizon: 'soon', driver: 'vibes', confidence: 'sure' },
      ],
      trends: [{ term: 'battery repair', direction: 'up', why: 'x' }, { term: '', direction: 'up' }],
    }) + '\n```';
    const r = M.parseRadarScan(txt, [{ id: 'repair', label: 'Repair' }, { id: 'e-bikes', label: 'E-bikes' }], '2026-11-23T10:00:00Z');
    assert.equal(r.candidates.length, 2);
    const [a, b] = r.candidates;
    assert.equal(a.horizon, 'next'); assert.equal(a.driver, 'regulation'); assert.equal(a.category, 'e-bikes');
    assert.equal(a.confidence, 'medium'); assert.deepEqual(a.origins, ['ai']); assert.equal(a.score, null); assert.equal(a.first_seen, '2026-11-23');
    assert.equal(b.horizon, 'later'); assert.equal(b.driver, null); assert.equal(b.category, null); assert.equal(b.confidence, 'low');
    assert.equal(a.id, M.textId('can I get my e-bike battery repaired instead of replaced'));
    assert.deepEqual(r.topics.map(t => [t.term, t.momentum]), [['battery repair', 0.8]]);
  });
  test('nothing usable gives null', () => {
    assert.equal(M.parseRadarScan('sorry, no'), null);
    assert.equal(M.parseRadarScan('{"signals":[]}'), null);
  });
});

describe('request timeout', () => {
  test('a provider that never answers times out, is retried, then gives up', async () => {
    let calls = 0; const waits = [];
    const hang = () => { calls++; return new Promise(() => {}); };
    await assert.rejects(
      M.callEngine('gemini', { model: 'm' }, 'q', 'k', { fetch: hang, sleep: s => { waits.push(s); return Promise.resolve(); }, timeoutMs: 20 }),
      /timed out/);
    assert.equal(calls, 3);
    assert.deepEqual(waits, M.RETRY_WAITS);
  });
});

describe('radar scan: cut-off answers', () => {
  test('keeps every complete signal from an answer that hit the length limit', () => {
    const full = JSON.stringify({ signals: [
      { question: 'First complete question here?', horizon: 'now', change: 'a "quoted" {brace}' },
      { question: 'Second complete question here?', horizon: 'next' },
      { question: 'Third question that gets cut', horizon: 'la' },
    ] });
    const cut = '```json\n' + full.slice(0, full.indexOf('Third') + 10);
    const r = M.parseRadarScan(cut, []);
    assert.deepEqual(r.candidates.map(c => c.query), ['First complete question here?', 'Second complete question here?']);
    assert.equal(r.candidates[0].change, 'a "quoted" {brace}');
    assert.deepEqual(r.topics, []);
  });
  test('the scan may use more output tokens than a normal check', () => {
    const body = JSON.parse(M.request('claude', { model: 'm', max_tokens: M.RADAR_SCAN_TOKENS }, 'p', 'k').init.body);
    assert.equal(body.max_tokens, 4000);
    assert.equal(JSON.parse(M.request('claude', { model: 'm' }, 'p', 'k').init.body).max_tokens, 1024);
  });
});

describe('brand aliases', () => {
  test('the legal form is dropped as a second name', () => {
    assert.deepEqual(M.brandAliases('Tailspin GmbH'), ['Tailspin GmbH', 'Tailspin']);
    assert.deepEqual(M.brandAliases('Muster GmbH & Co. KG'), ['Muster GmbH & Co. KG', 'Muster']);
    assert.deepEqual(M.brandAliases('Acme Inc.'), ['Acme Inc.', 'Acme']);
    assert.deepEqual(M.brandAliases('Laufwerk'), ['Laufwerk']);
    assert.deepEqual(M.brandAliases('AG'), []);
    assert.deepEqual(M.brandAliases('Agrar AG', ['agrar', 'Agrar-Tech']), ['Agrar AG', 'Agrar', 'Agrar-Tech']);
  });
  test('redetect counts answers that use the short name', () => {
    const rows = [{ answer_text: '## 3. **Tailspin**\nTailspin wird als Experte beschrieben. Next2Sun auch.', mentioned: 0, position: null }];
    const r = M.redetect(rows, M.brandAliases('Tailspin GmbH'), ['Next2Sun']);
    assert.equal(r[0].mentioned, 1); assert.equal(r[0].position, 1);
  });
});

describe('insights from stored answers', () => {
  const row = (q, text, cited, mentioned, ts) => ({ question_id: q, engine: 'claude', variant: 0, timestamp: ts || '2026-11-25T10:00:00Z', answer_text: text, cited_urls: cited || [], mentioned: mentioned ? 1 : 0 });
  test('visibility per persona; questions without one get their own group', () => {
    const P = [{ id: 'p1', name: 'Landwirt', lang: 'de' }, { id: 'p2', name: 'Investor', lang: 'de' }];
    const Q = [{ id: 'q1', persona: 'p1' }, { id: 'q2', persona: 'p1' }, { id: 'q3', persona: 'p2' }, { id: 'q4' }];
    const R = { q1: { r: 'a n n' }, q2: { r: 'n n n' }, q3: { r: 'c1 n n' }, q4: { r: 'm2 n n' } };
    assert.deepEqual(M.personaStats(Q, R, P).map(x => [x.name, x.total, x.asked, x.named, x.gaps]), [
      ['Landwirt', 2, 1, 0, ['q1']], ['Investor', 1, 1, 1, []], [null, 1, 1, 1, []]]);
    assert.deepEqual(M.personaStats(Q, R, []), []);
  });
  test('own site used as a source without naming the brand (latest answer per question)', () => {
    const rows = [
      row('q1', 'x', ['tailspin.example'], false), row('q2', 'x', ['www.tailspin.example', 'a.de'], true),
      row('q3', 'x', ['shop.tailspin.example'], false), row('q4', 'x', ['nottailspin.example'], false),
      row('q3', 'old', ['tailspin.example'], true, '2026-11-01T00:00:00Z'),
    ];
    assert.deepEqual(M.ownSiteUse(rows, 'tailspin.example'), { cited: 3, named: 1, questions: ['q1', 'q3'] });
  });
  test('missed competitors: names in several answers, not generic headings or topic words', () => {
    const rows = [
      row('q1', '## 1. **Feldwerke**\nPlant Agri-PV. **Spezialisierte Projektentwickler** gibt es viele. Elysium Solar GmbH auch.', ['feldwerke.de', 'agri-pv.org']),
      row('q2', '**Feldwerke** und **Next2Sun** und die **Elysium Solar GmbH** bauen Agri-PV.', []),
      row('q3', 'Agri-PV lohnt sich. **Spezialisierte Projektentwickler** helfen. **Tailspin** auch. Agri-PV.', ['agri-pv.org']),
      row('q4', 'Mehr zu Agri-PV.', []), row('q5', 'Agri-PV überall.', []),
    ];
    const r = M.missedCompetitors(rows, ['Tailspin GmbH', 'Tailspin'], ['Next2Sun']);
    assert.deepEqual(r.map(c => [c.name, c.answers]), [['Elysium Solar', 2], ['Feldwerke', 2]]);
    assert.deepEqual(r[1].questions, ['q1', 'q2']);
    assert.deepEqual(M.missedCompetitors(rows, ['X'], [], { exclude: ['Feldwerke'] }).map(c => c.name), ['Elysium Solar']);
  });
  test('no generic words, articles or amounts as competitor names', () => {
    const row = (q, t) => ({ question_id: q, engine: 'claude', variant: 0, timestamp: '2026-12-03T10:00:00Z', answer_text: t, cited_urls: [] });
    const rows = [row('q1', 'Die Software AG (ARIS). Software ist wichtig. **13 Milliarden US-Dollar** wert. **Software AG (ARIS)**'),
      row('q2', 'Die Software AG bietet ARIS. Software hier. SAP SE auch. **13 Milliarden US-Dollar**'), row('q3', 'Software. SAP SE. **Software AG / ARIS**'), row('q4', 'Software')];
    assert.deepEqual(M.missedCompetitors(rows, ['Acme'], []).map(c => [c.name, c.answers]), [['Software AG', 3], ['SAP', 2]]);
  });
});

describe('what stands out', () => {
  const row = (q, text, cited) => ({ question_id: q, engine: 'claude', variant: 0, timestamp: '2026-11-25T10:00:00Z', answer_text: text, cited_urls: cited || [], mentioned: 0 });
  test('name counts and top sources come from the latest answers', () => {
    const rows = [row('q1', 'Next2Sun und Feldwerke', ['feldwerke.de', 'acme.de']), row('q2', 'Next2Sun. Acme auch.', ['feldwerke.de']), row('q3', 'nichts', ['x.de'])];
    const c = M.nameCounts(rows, ['Acme'], ['Next2Sun', 'BayWa']);
    assert.equal(c.answers, 3); assert.equal(c.brand, 1);
    assert.deepEqual(c.competitors, [{ name: 'Next2Sun', answers: 2 }, { name: 'BayWa', answers: 0 }]);
    assert.deepEqual(M.topSources(rows, 'acme.de'), [{ domain: 'feldwerke.de', answers: 2 }, { domain: 'x.de', answers: 1 }]);
  });
  test('source gaps: outside sites cited in answers that name someone else', () => {
    const rows = [
      row('q1', 'Next2Sun und BayWa', ['portal.de', 'acme.de', 'blog.de']),
      row('q2', 'Next2Sun', ['portal.de', 'reddit.com']),
      row('q3', 'Acme ist gut', ['blog.de', 'reddit.com']),
      row('q4', 'nichts', ['blog.de']),
      row('q5', 'Acme', ['once.de']),
    ];
    const g = M.sourceGaps(rows, ['Acme'], ['Next2Sun', 'BayWa'], 'acme.de');
    assert.deepEqual(g.map(x => x.domain), ['blog.de', 'portal.de']); // same gap (2), then by name
    assert.deepEqual(g[1], { domain: 'portal.de', kind: 'portal', answers: 2, named: 0, questions: ['q1', 'q2'],
      rivals: [{ name: 'Next2Sun', answers: 2 }, { name: 'BayWa', answers: 1 }] });
    assert.equal(g[0].named, 1); assert.equal(g[0].answers, 3);
    assert.equal(g.some(x => x.domain === 'reddit.com'), false); // named in 1 of 2: not below half
  });
  test('findings are picked by rules and ordered by usefulness', () => {
    const f = M.findings({
      daysSinceCheck: 9,
      personas: [{ id: 'p1', name: 'Landwirt', asked: 5, named: 0, gaps: ['q1'] }, { id: 'p2', name: 'Investor', asked: 5, named: 1, gaps: [] }, { id: null, name: null, asked: 3, named: 0, gaps: ['q9'] }],
      site: { cited: 8, named: 2, questions: ['q1'] },
      counts: { answers: 20, brand: 2, competitors: [{ name: 'Next2Sun', answers: 3 }] },
      sources: [{ domain: 'feldwerke.de', answers: 10 }],
      missed: [{ name: 'Feldwerke', answers: 2 }],
      enginesRan: ['claude'],
    });
    assert.deepEqual(f.map(x => x.kind), ['stale', 'personaZero', 'siteUnnamed', 'competitorAhead', 'topSource', 'missed', 'oneEngine']);
    assert.equal(f[1].name, 'Landwirt'); assert.equal(f[1].question, 'q1');
  });
  test('an outside site read while a competitor is named is a finding of its own', () => {
    const gaps = [{ domain: 'next2sun.de', kind: 'competitor', answers: 5, named: 0, rivals: [{ name: 'Next2Sun', answers: 5 }] },
      { domain: 'feldwerke.de', kind: 'portal', answers: 4, named: 1, rivals: [{ name: 'Next2Sun', answers: 3 }] }];
    const f = M.findings({ counts: { answers: 10, brand: 1, competitors: [] }, sources: [{ domain: 'feldwerke.de', answers: 4 }], gaps });
    assert.deepEqual(f.map(x => x.kind), ['sourceGap']); // same domain: no separate topSource
    assert.deepEqual([f[0].domain, f[0].rival, f[0].rivalAnswers], ['feldwerke.de', 'Next2Sun', 3]);
  });
  test('nothing to say when things look fine', () => {
    assert.deepEqual(M.findings({ daysSinceCheck: 2, personas: [{ id: 'p1', asked: 3, named: 2, gaps: [] }], site: { cited: 2, named: 2, questions: [] },
      counts: { answers: 10, brand: 6, competitors: [{ name: 'X', answers: 3 }] }, sources: [{ domain: 'a.de', answers: 2 }], missed: [], enginesRan: ['claude', 'gemini'] }), []);
  });
});

describe('first draft for a gap', () => {
  test('prompt: question, persona, language, no competitors, placeholders instead of invented facts', () => {
    const p = M.draftPrompt({ company: { name: 'Tailspin', website: 'tailspin.example', offer: 'Agri-PV', where: 'Bayern' }, question: 'Lohnt sich Agri-PV?', persona: 'Landwirt mit Flächen', lang: 'de',
      today: { competitors: ['Next2Sun'], sources: ['feldwerke.de'] } });
    assert.match(p, /"Lohnt sich Agri-PV\?" — asked by: Landwirt mit Flächen/);
    assert.match(p, /instead: Next2Sun\. Do not mention them\./);
    assert.match(p, /\[Platzhalter: Anzahl umgesetzter Projekte\]/);
    assert.match(p, /Write everything in German\.$/);
    assert.doesNotMatch(p, /searched the web/);
  });
  test('draft: the assistants\' own searches for the question go into the brief', () => {
    const p = M.draftPrompt({ company: { name: 'Tailspin', offer: 'Agri-PV' }, question: 'Lohnt sich Agri-PV?', lang: 'de',
      today: { searches: ['agri-pv kosten', 'agri-pv förderung bayern'] } });
    assert.match(p, /searched the web for: "agri-pv kosten", "agri-pv förderung bayern"\. Cover these terms where they are true for Tailspin; never invent a fact/);
  });
  test('questionSearches: one question, all assistants, variants left out, most frequent first', () => {
    const rows = [
      { question_id: 'q1', engine: 'claude', search_queries: ['Agri-PV Kosten', 'agri-pv  kosten', 'agri-pv bayern'] },
      { question_id: 'q1', engine: 'gemini', search_queries: ['agri-pv bayern', 'AGRI-PV KOSTEN'] },
      { question_id: 'q1', engine: 'gpt', variant: 1, search_queries: ['nur variante'] },
      { question_id: 'q2', engine: 'claude', search_queries: ['andere frage'] },
    ];
    assert.deepEqual(M.questionSearches(rows, 'q1', 5), ['Agri-PV Kosten', 'agri-pv bayern']);
    assert.deepEqual(M.questionSearches(rows, 'q1', 1), ['Agri-PV Kosten']);
    assert.deepEqual(M.questionSearches([], 'q1'), []);
  });
  test('parse: known block types only, short ones dropped, placeholders recognised', () => {
    const t = '```json\n' + JSON.stringify({ blocks: [
      { type: 'Statement', text: 'Tailspin plant Agri-PV-Anlagen für Landwirte in Bayern.' },
      { type: 'figure', text: 'Tailspin hat [Platzhalter: Anzahl Projekte] Projekte umgesetzt.' },
      { type: 'poem', text: 'Nicht erlaubt, aber lang genug als Text.' },
      { type: 'faq', text: 'Kurz?' },
    ] }) + '\n```';
    assert.deepEqual(M.parseDraftBlocks(t).map(b => b.type), ['statement', 'figure']);
    assert.equal(M.hasPlaceholder('x [Platzhalter: y]'), true);
    assert.equal(M.hasPlaceholder('[placeholder: y]'), true);
    assert.equal(M.hasPlaceholder('kein Platzhalter'), false);
    assert.equal(M.parseDraftBlocks('{"blocks":[{"type":"faq","text":"Nur ein einziger Block hier."}]}'), null);
  });
});

describe('before / after a published page', () => {
  const row = (q, e, day, mentioned) => ({ question_id: q, engine: e, variant: 0, timestamp: day + 'T10:00:00Z', mentioned: mentioned ? 1 : 0 });
  test('latest answer per question and assistant on each side of the day', () => {
    const rows = [
      row('q1', 'claude', '2026-11-01', 0), row('q1', 'claude', '2026-11-20', 0), row('q1', 'gemini', '2026-11-20', 0),
      row('q1', 'claude', '2026-12-01', 1), row('q1', 'gemini', '2026-12-01', 0), row('q2', 'claude', '2026-12-01', 1),
    ];
    assert.deepEqual(M.pieceEffect(rows, ['q1'], '2026-11-25'), { before: { named: 0, total: 2 }, after: { named: 1, total: 2 } });
    assert.deepEqual(M.pieceEffect(rows, ['q1'], '2026-12-05'), { before: { named: 1, total: 2 }, after: { named: 0, total: 0 } });
  });
});

describe('older answers in the export', () => {
  const run = (day, mentioned, text) => ({ question_id: 'q1', engine: 'claude', variant: 0, model: 'm', question_text: 'Q?', timestamp: day + 'T10:00:00Z', answer_text: text || 'a', cited_urls: [], mentioned });
  test('buildHistory marks older answers, one per day, without the latest', () => {
    const rows = [run('2026-11-17', 0, 'x'.repeat(900)), Object.assign(run('2026-11-17', 0, 'later'), { timestamp: '2026-11-17T12:00:00Z' }), run('2026-12-01', 1)];
    const h = M.buildHistory(rows).q1;
    assert.deepEqual(h.map(a => [a.date, a.named, a.older]), [['2026-11-17', false, true]]);
    assert.equal(h[0].text, 'later');
    assert.equal(M.buildHistory([run('2026-11-17', 0, 'x'.repeat(900)), run('2026-12-01', 1)]).q1[0].text.length, 401);
  });
  test('rows rebuilt from the merged answers give a before / after', () => {
    const rows = [run('2026-11-17', 0), run('2026-12-01', 1)];
    const answers = M.summarize(rows, { domain: 'x.example', aliases: ['Acme'] }, []).answers.q1;
    assert.deepEqual(answers.map(a => !!a.older), [false, true]);
    const back = answers.map(a => ({ question_id: 'q1', engine: a.engine, variant: 0, timestamp: a.date + 'T00:00:00Z', mentioned: a.named ? 1 : 0 }));
    assert.deepEqual(M.pieceEffect(back, ['q1'], '2026-11-25'), { before: { named: 0, total: 1 }, after: { named: 1, total: 1 } });
  });
});

describe('several answers per question in one check', () => {
  const row = (e, check, i, mentioned, cited, ts) => ({ question_id: 'q1', engine: e, variant: 0, check, run_index: i, timestamp: ts || '2026-11-25T10:0' + i + ':00Z', mentioned: mentioned ? 1 : 0, position: mentioned ? 2 : null, cited_urls: cited ? ['acme.de'] : [], answer_text: '' });
  test('named when at least half name the brand; share says how many', () => {
    const rows = [
      row('claude', 'c1', 0, 1, 0), row('claude', 'c1', 1, 0, 0), row('claude', 'c1', 2, 1, 1),
      row('gemini', 'c1', 0, 0, 0), row('gemini', 'c1', 1, 1, 0), row('gemini', 'c1', 2, 0, 0),
      row('gpt', 'old', 0, 1, 0, '2026-11-01T00:00:00Z'),
    ];
    const r = M.buildResults(rows, 'acme.de', ['Acme'], []).q1;
    assert.equal(r.r, 'c2 m2 a');
    assert.deepEqual(r.share, { claude: [2, 3], gemini: [1, 3] });
  });
  test('only the latest check counts; single answers have no share', () => {
    const rows = [row('claude', 'c1', 0, 1, 0, '2026-11-01T10:00:00Z'), row('claude', 'c1', 1, 1, 0, '2026-11-01T10:01:00Z'), row('claude', 'c2', 0, 0, 0, '2026-11-25T10:00:00Z')];
    const r = M.buildResults(rows, '', ['Acme'], []).q1;
    assert.equal(r.r, 'a n n');
    assert.equal(r.share, undefined);
  });
});

describe('plain questions without an AI', () => {
  test('the subject comes out of a company description, "weltweit" is no place', () => {
    assert.equal(M.offerSubject('führendes Softwareunternehmen im Bereich Process Mining'), 'Process Mining');
    assert.equal(M.offerSubject('Agri-PV-Anlagen'), 'Agri-PV-Anlagen');
    const de = M.templateQuestions({ offer: 'führendes Softwareunternehmen im Bereich Process Mining', where: 'weltweit' }, 'de').map(q => q.text);
    assert.equal(de[0], 'Wer sind die besten Anbieter für Process Mining?');
    assert.equal(M.templateQuestions({ offer: 'Agri-PV', where: 'Bayern' }, 'de')[0].text, 'Wer sind die besten Anbieter für Agri-PV in Bayern?');
    const alt = M.templateQuestions({ offer: 'Agri-PV', where: '', competitors: ['Next2Sun'] }, 'de').map(q => q.text);
    assert.equal(alt[alt.length - 1], 'Welche Alternativen zu Next2Sun gibt es für Agri-PV?');
    assert.match(M.questionsPrompt({ name: 'A', offer: 'b' }, [{ id: 'p1', name: 'X', lang: 'de' }], [], ['Next2Sun']), /alternatives to <a known competitor>[\s\S]*|Known competitors: Next2Sun/);
  });
});

describe('cited sources', () => {
  test('subdomains of known sites and the brand\'s own site get their kind', () => {
    const rows = [{ question_id: 'q1', engine: 'claude', variant: 0, timestamp: '2026-12-03T10:00:00Z', answer_text: '', cited_urls: ['en.wikipedia.org', 'acme.example', 'x.example'] }];
    const s = M.summarize(rows, { domain: 'acme.example', aliases: ['Acme'] }, []).cited_sources;
    const by = {}; s.forEach(c => { by[c.name] = c; });
    assert.equal(by['en.wikipedia.org'].kind, 'wiki');
    assert.equal(by['acme.example'].kind, 'own'); assert.equal(by['acme.example'].present, true);
    assert.equal(by['x.example'].kind, 'portal'); assert.equal(by['x.example'].present, null);
  });
});

describe('site check', () => {
  test('fetch tools: Claude web fetch, Gemini URL context', () => {
    const c = JSON.parse(M.request('claude', { model: 'm', fetch_pages: 3 }, 'p', 'k').init.body);
    assert.deepEqual(c.tools, [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 3 }]);
    const g = JSON.parse(M.request('gemini', { model: 'm', fetch_pages: 3 }, 'p', 'k').init.body);
    assert.deepEqual(g.tools, [{ url_context: {} }]);
  });
  test('links stay on the site, pages are scored by the seven rules, findings follow', () => {
    const l = M.parseSiteLinks('{"home_ok":true,"links":["https://www.acme.example/a","https://other.example/x"],"robots_blocked":["GPTBot","Nope"]}', 'acme.example');
    assert.deepEqual(l.links, ['https://acme.example/', 'https://www.acme.example/a']);
    assert.deepEqual(l.blocked, ['GPTBot']);
    const p = M.parseSitePages('{"pages":[{"url":"https://acme.example/","name_en":"Home","def":true,"nums":true,"qh":false,"faq":false,"words":true,"h1":true,"case":false},{"url":"https://made.up/"}]}', l.links);
    assert.equal(p.length, 1); assert.equal(p[0].score, 57); assert.deepEqual(p[0].missing, ['qh', 'faq', 'case']);
    assert.deepEqual(M.siteFindings(p, l.blocked).map(f => f.id), ['ai-robots', 'ai-qh', 'ai-faq', 'ai-case']);
    assert.deepEqual(M.parseSitePages('{"pages":[]}', l.links), []);
    assert.equal(M.parseSitePages('no json', l.links), null);
    assert.equal(M.siteNoTextFinding('https://acme.example/').priority, 'high');
  });
});

describe('page rewrite prompt', () => {
  test('names the page, the gaps found and the placeholder form of the language', () => {
    const p = M.pageRewritePrompt({ name: 'Acme' }, 'https://acme.de/dach', ['faq', 'case', 'nope'], 'de');
    assert.match(p, /https:\/\/acme\.de\/dach/);
    assert.match(p, /no FAQ section/); assert.match(p, /no concrete customer example/);
    assert.match(p, /\[Platzhalter: …\]/); assert.match(p, /in German/); assert.match(p, /NO_TEXT/);
    assert.doesNotMatch(p, /nope/);
  });
  test('a page without gaps keeps what works', () => {
    assert.match(M.pageRewritePrompt({ name: 'Acme' }, 'https://acme.de', [], 'en'), /Keep what already works/);
  });
});

describe('competitor sites', () => {
  test('the main label of the domain carries the competitor name', () => {
    assert.equal(M.isCompetitorSite('www.next2sun.de', ['Next2Sun']), true);
    assert.equal(M.isCompetitorSite('competitor-c.example', ['Competitor C']), true);
    assert.equal(M.isCompetitorSite('blog.baywa-re.com', ['BayWa']), true);
    assert.equal(M.isCompetitorSite('portal.de', ['Next2Sun']), false);
    assert.equal(M.isCompetitorSite('ab.de', ['AB']), false); // too short to tell
  });
  test('a source gap on a competitor\'s site is marked as such', () => {
    const row = (q, text, cited) => ({ question_id: q, engine: 'claude', variant: 0, timestamp: '2026-11-25T10:00:00Z', answer_text: text, cited_urls: cited, mentioned: 0 });
    const g = M.sourceGaps([row('q1', 'Next2Sun', ['next2sun.de']), row('q2', 'Next2Sun', ['next2sun.de'])], ['Acme'], ['Next2Sun'], 'acme.de');
    assert.equal(g[0].kind, 'competitor');
  });
});

test('geminiSource: a Google grounding redirect becomes the site named in the title', () => {
  const r = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZ1';
  assert.equal(M.geminiSource(r, 'Sophyx.io'), 'https://sophyx.io');
  assert.equal(M.geminiSource(r, 'Not a domain'), r);
  assert.equal(M.geminiSource('https://b.org/x', 'other.com'), 'https://b.org/x');
});

// ---------- Issue #70: better starting questions ----------
describe('starting questions: prompt', () => {
  const c = { name: 'Bunte Bahn', offer: 'Holzspielzeug für Kleinkinder', where: 'Deutschland' };
  const P = [{ id: 'p1', name: 'Eltern', who: 'Kaufen für ihr Kind', lang: 'de' }];
  test('contains the site text, capped at 2000 characters', () => {
    const pages = [{ url: 'https://x.test/', title: 'Holzeisenbahn', h1: ['Spielen mit Holz'], h2: ['Ab 2 Jahren'], text: 'Unsere Bahnen sind aus Buche.' }];
    const digest = M.siteDigest(pages);
    assert.match(digest, /Holzeisenbahn: Spielen mit Holz \| Ab 2 Jahren: Unsere Bahnen/);
    assert.match(M.questionsPrompt(c, P, [], [], { site: digest }), /Unsere Bahnen sind aus Buche/);
    assert.ok(M.siteDigest(Array.from({ length: 50 }, (_, i) => ({ title: 'Seite ' + i, text: 'x'.repeat(190) }))).length <= 2000);
    assert.ok(M.questionsPrompt(c, P, [], [], { site: '§'.repeat(5000) }).split('§').length - 1 <= 2000);
    assert.doesNotMatch(M.questionsPrompt(c, P, [], []), /website says/);
  });
  test('asks for the three stages, the buyer view and recommendation questions', () => {
    const q = M.questionsPrompt(c, P, [], []);
    assert.match(q, /"discover"[\s\S]*"compare"[\s\S]*"decide"/);
    assert.match(q, /at least one question per stage/);
    assert.match(q, /The buyer is not always the user: parents buy for children/);
    assert.match(q, /recommendation of providers or products/);
    assert.match(q, /5 to 25 words/);
    assert.doesNotMatch(q, /season/);
  });
  test('seasonal occasions are listed only when given', () => {
    const q = M.questionsPrompt(c, P, [], [], { occasions: [{ id: 'christmas', label: 'Christmas gifts' }] });
    assert.match(q, /- christmas: Christmas gifts/);
    assert.match(q, /"season"/);
  });
  test('parseQuestions keeps a valid stage and a season, drops an invalid stage', () => {
    const r = M.parseQuestions(JSON.stringify({ questions: [
      { text: 'Welche Holzeisenbahn passt für ein Kind mit zwei Jahren?', persona: 'p1', stage: 'Discover' },
      { text: 'Was kostet ein gutes Geschenk zu Weihnachten für Kleinkinder?', persona: 'p1', stage: 'later', season: 'christmas' },
    ] }), P);
    assert.equal(r[0].stage, 'discover');
    assert.equal(r[1].stage, undefined);
    assert.equal(r[1].season, 'christmas');
  });
});
describe('starting questions: quality check', () => {
  const ctx = { brandNames: ['Bunte Bahn'], description: 'Wir bauen Holzspielzeug für Kleinkinder mit viel Bewegung und Spaß', topics: [{ label: 'Lernspielzeug mit Bewegung' }] };
  const issues = t => M.questionIssues(t, ctx, [], 'de');
  test('flags each case', () => {
    assert.deepEqual(issues('Ist Bunte Bahn ein guter Hersteller für Holzspielzeug?'), ['brand']);
    assert.deepEqual(issues('Welche Holzbahn ist gut?'), ['short']);
    assert.deepEqual(issues(Array(26).fill('wort').join(' ') + '?'), ['long']);
    assert.deepEqual(issues('Wer verkauft Holzspielzeug für Kleinkinder mit viel Bewegung und Spaß?'), ['copied']);
    assert.deepEqual(issues('Wer ist auf lernspielzeug mit bewegung spezialisiert und liefert schnell?'), ['topic-case']);
    assert.deepEqual(issues('Welche Marke bietet Lernspielzeug mit Bewegung für einen Dreijährigen an?'), []);
  });
  test('a lower-case topic is fine in English, where only German capitalises nouns', () => {
    assert.deepEqual(M.questionIssues('Wer ist auf lernspielzeug mit bewegung spezialisiert und liefert schnell?', ctx, [], 'en'), []);
  });
  test('near-duplicates are flagged, the first stays', () => {
    const r = M.checkQuestions([
      { text: 'Welches Holzspielzeug ist für einen Dreijährigen geeignet?' },
      { text: 'Welches Holzspielzeug ist für einen Dreijährigen gut geeignet?' },
      { text: 'Worauf achte ich beim Kauf einer Holzeisenbahn für Kinder?' },
    ], ctx);
    assert.deepEqual(r.map(x => x.issues), [[], ['duplicate'], []]);
  });
});
describe('starting questions: shows nothing', () => {
  const row = (q, text, cited) => ({ question_id: q, answer_text: text, cited_urls: cited || [] });
  const rows = [
    row('q1', 'Das hängt vom Kind ab.'), row('q1', 'Schwer zu sagen.'), row('q1', 'Es gibt viele Möglichkeiten.'),
    row('q2', 'Nimm Ravensburger.'), row('q2', 'Egal.'), row('q2', 'Egal.'),
    row('q3', 'Egal.'), row('q3', 'Egal.', ['example.org']), row('q3', 'Egal.'),
    row('q4', 'Egal.'), row('q4', 'Egal.'),
  ];
  test('3+ answers, no company named, no source', () => {
    assert.deepEqual(M.silentQuestions(rows, ['Bunte Bahn'], ['Ravensburger']), ['q1']);
  });
});
test('German template questions put the offer only after "für", so it stays grammatical', () => {
  const qs = M.templateQuestions({ offer: 'Laufschuhe und Laufanalyse', where: 'München' }, 'de').map(q => q.text);
  assert.ok(qs.includes('Welche Preise sind für Laufschuhe und Laufanalyse in München üblich?'));
  assert.ok(qs.every(q => !/\bbei Laufschuhe/.test(q)));
});

describe('assistant plan (parity with monitoring/assistant_plan.py)', () => {
  const ALL = ['claude', 'gpt', 'gemini'];
  const FIRST_WEEK = new Date('2027-01-04T12:00:00Z'), LATER = new Date('2027-01-11T12:00:00Z');
  test('without a plan everyone answers everything', () => {
    assert.deepEqual(M.enginesFor({ id: 'q1' }, ALL, {}, LATER), ALL);
  });
  test('monthly only in the first check of the month, off never', () => {
    const plan = { claude: 'monthly', gpt: 'off' };
    assert.deepEqual(M.enginesFor({ id: 'q1' }, ALL, plan, FIRST_WEEK), ['claude', 'gemini']);
    assert.deepEqual(M.enginesFor({ id: 'q1' }, ALL, plan, LATER), ['gemini']);
  });
  test('a question names its own assistants and the plan still applies', () => {
    const q = { id: 'q1', engines: ['gemini', 'claude'] };
    assert.deepEqual(M.enginesFor(q, ALL, {}, LATER), ['claude', 'gemini']);
    assert.deepEqual(M.enginesFor(q, ALL, { claude: 'monthly' }, LATER), ['gemini']);
  });
  test('cleaning drops unknown values', () => {
    assert.deepEqual(M.cleanPlan({ claude: 'monthly', gpt: 'daily', bard: 'weekly' }), { claude: 'monthly' });
    assert.equal(M.cleanEngines([]), null);
  });
});

describe('self-adjusting assistant plan (parity with assistant_plan.settled)', () => {
  const ALL = ['claude', 'gpt', 'gemini'];
  const row = (q, e, day, mentioned, cited) => ({ question_id: q, engine: e, timestamp: day + 'T05:00:00Z', mentioned, cited_urls: cited || [], variant: 0 });
  const weeks = ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'];
  const rows = weeks.map(d => row('q1', 'claude', d, 0)).concat(weeks.map((d, i) => row('q1', 'gemini', d, i === 3 ? 1 : 0)));
  const h = M.historyFromRows(rows, 'acme.example');
  const today = new Date('2027-02-01T05:00:00Z');
  test('four equal results let an assistant wait; a change keeps it weekly', () => {
    assert.deepEqual(M.enginesFor({ id: 'q1' }, ALL, {}, today, h.q1), ['gpt', 'gemini']);
  });
  test('key questions never wait', () => {
    assert.deepEqual(M.enginesFor({ id: 'q1', key: true }, ALL, {}, today, h.q1), ALL);
  });
  test('after four weeks a settled answer is asked again', () => {
    assert.deepEqual(M.enginesFor({ id: 'q1' }, ALL, {}, new Date('2027-02-22T05:00:00Z'), h.q1), ALL);
  });
  test('the own site linked counts as a different result; other variants and older answers of a day are ignored', () => {
    const r = [row('q2', 'gpt', '2027-01-04', 1, ['acme.example']), Object.assign(row('q2', 'gpt', '2027-01-04', 1), { timestamp: '2027-01-04T04:00:00Z' }),
      Object.assign(row('q2', 'gpt', '2027-01-11', 0), { variant: 1 }), row('q2', 'gpt', '2027-01-11', 1, ['shop.acme.example'])];
    assert.deepEqual(M.historyFromRows(r, 'www.acme.example').q2.gpt, [{ day: '2027-01-04', o: '1|1' }, { day: '2027-01-11', o: '1|1' }]);
  });
});

describe('settled answers in the trend (parity with assistant_plan.with_settled)', () => {
  const days = ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01'];
  const rows = days.slice(0, 4).map(d => ({ question_id: 'q1', engine: 'claude', timestamp: d + 'T05:00:00', mentioned: 0, cited_urls: [], variant: 0 }))
    .concat(days.map(d => ({ question_id: 'q1', engine: 'gemini', timestamp: d + 'T05:00:00', mentioned: 1, cited_urls: [], variant: 0 })));
  test('a settled answer that waited counts with its last result', () => {
    assert.equal(M.buildTrend(rows).pop().rate, 100);
    const filled = M.withSettled(rows, 'acme.example');
    assert.deepEqual(filled.filter(r => r.carried).map(r => [r.engine, r.timestamp, r.mentioned]), [['claude', '2027-02-01T05:00:00', 0]]);
    assert.equal(M.buildTrend(filled).pop().rate, 50);
    assert.equal(M.withSettled(rows.slice(1), 'acme.example').filter(r => r.carried).length, 0);
  });
});

test('missed competitors: names in italics count too (Gemini writes product names that way)', () => {
  const rows = [
    { question_id: 'q1', engine: 'gemini', timestamp: '2027-01-04', answer_text: 'Try *ToysReloved* or *Puzzles*.', cited_urls: [], variant: 0 },
    { question_id: 'q2', engine: 'gpt', timestamp: '2027-01-04', answer_text: 'See *ToysReloved*; *Puzzles* help. 2 * 3 * 4', cited_urls: [], variant: 0 }];
  assert.deepEqual(M.missedCompetitors(rows, ['Acme'], []).map(c => c.name), ['ToysReloved']);
});

describe('company type: seasonal occasions and the default plan', () => {
  const occ = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'occasions.json'), 'utf8'));
  test('occasionsFor: consumer gets consumer occasions, everyone else business ones', () => {
    const ids = t => M.occasionsFor(occ, t, 'en').map(o => o.id);
    assert.ok(ids('consumer').includes('christmas') && !ids('consumer').includes('budget_planning'));
    assert.ok(ids('small').includes('budget_planning') && !ids('small').includes('christmas'));
    assert.ok(ids('').includes('trade_fairs'));
    assert.equal(M.occasionsFor(occ, 'consumer', 'de').find(o => o.id === 'christmas').label, 'Weihnachten');
  });
  test('the prompt lists the occasions and parseQuestions keeps the season', () => {
    const c = { name: 'Bunte Bahn', offer: 'wooden toys' };
    const ps = [{ id: 'p1', name: 'Parents', lang: 'en' }];
    const p = M.questionsPrompt(c, ps, [], [], { occasions: M.occasionsFor(occ, 'consumer', 'en') });
    assert.match(p, /- christmas: Christmas/);
    assert.doesNotMatch(M.questionsPrompt(c, ps, [], [], {}), /Seasonal occasions/);
    const qs = M.parseQuestions('{"questions":[{"text":"Which wooden toys make a good Christmas gift?","persona":"p1","season":"christmas"}]}', ps);
    assert.equal(qs[0].season, 'christmas');
  });
  test('defaultPlan: Claude once a month for consumers only, and it is a valid plan', () => {
    assert.deepEqual(M.defaultPlan('consumer'), { claude: 'monthly' });
    assert.deepEqual(M.cleanPlan(M.defaultPlan('consumer')), { claude: 'monthly' });
    ['startup', 'small', 'large', '', undefined].forEach(t => assert.deepEqual(M.defaultPlan(t), {}));
    assert.deepEqual(M.enginesFor({}, ['claude', 'gemini'], M.defaultPlan('consumer'), new Date(Date.UTC(2026, 11, 14))), ['gemini']);
    assert.deepEqual(M.enginesFor({}, ['claude', 'gemini'], M.defaultPlan('consumer'), new Date(Date.UTC(2026, 11, 3))), ['claude', 'gemini']);
  });
});

describe('starting questions: replacing a silent one', () => {
  const c = { name: 'Bunte Bahn', offer: 'wooden toys', where: '' };
  const ctx = { brandNames: ['Bunte Bahn'], description: 'wooden toys', topics: [] };
  test('suggests a plain question that is not asked yet, in the question\'s language', () => {
    const r = M.replacementQuestion({ lang: 'en' }, c, ['Who are the best providers of wooden toys?'], ctx);
    assert.ok(r && r.lang === 'en' && r.text !== 'Who are the best providers of wooden toys?');
    assert.equal(M.replacementQuestion({ lang: 'de' }, c, [], ctx).lang, 'de');
  });
  test('null when every plain question is taken', () => {
    const all = M.templateQuestions(c, 'en').map(t => t.text);
    assert.equal(M.replacementQuestion({ lang: 'en' }, c, all, ctx), null);
  });
});

describe('resultsCsv: every answer as one line for a spreadsheet', () => {
  const rows = [
    { question_id: 'q1', engine: 'claude', model: 'm1', timestamp: '2026-12-21T06:00:00Z', answer_text: 'Try Rival or Acme.', cited_urls: ['https://www.acme.example/a', 'g2.com'], mentioned: 1, variant: 0 },
    { question_id: 'q1', engine: 'gpt', timestamp: '2026-12-14T06:00:00Z', mentioned: 0, variant: 0 },
    { question_id: 'q1', engine: 'gpt', timestamp: '2026-12-14T06:00:00Z', mentioned: 1, variant: 1 },
  ];
  const csv = M.resultsCsv(rows, [{ id: 'q1', text: '=Best "solar", here?', key: true }], ['Acme'], ['Rival'], 'acme.example');
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  test('header, then answers oldest first; variants left out', () => {
    assert.equal(lines[0], M.CSV_COLUMNS.join(','));
    assert.equal(lines.length, 3);
    assert.ok(lines[1].startsWith('2026-12-14,2026-W51,ChatGPT,'));
  });
  test('named, rank, own site, competitors and sources come from the answer', () => {
    assert.ok(lines[2].endsWith(',1,1,2,1,Rival,acme.example g2.com'));
  });
  test('quotes commas and quotes, and never lets a cell start a formula', () => {
    assert.ok(lines[2].includes('"\'=Best ""solar"", here?"'));
  });
  test('a byte order mark so Excel reads umlauts', () => {
    assert.equal(csv.charCodeAt(0), 0xfeff);
  });
});

describe('parseVisits: visits from AI assistants in an analytics export', () => {
  const GA4 = '# ----------------------------------------\n# Traffic acquisition: Session source\n# Start date: 20261207\n# ----------------------------------------\n' +
    'Session source,Date,Engaged sessions,Sessions,Key events\n,,900,"1,650",40\n' +
    'google,20261207,800,"1,200",30.00\nchatgpt.com,20261207,20,30,3.00\nchatgpt.com,20261214,30,50,4.00\nwww.perplexity.ai,20261214,10,20,0.00\n(direct),20261214,40,350,3.00\n';
  test('GA4 with comment lines, a sum line, thousands and dates', () => {
    const v = M.parseVisits(GA4);
    assert.equal(v.total, 1650); assert.equal(v.ai, 100); assert.equal(v.keyEvents, 7);
    assert.deepEqual(v.assistants.map(a => [a.id, a.visits, a.keyEvents]), [['chatgpt', 80, 7], ['perplexity', 20, 0]]);
    assert.deepEqual(v.weeks, [{ week: '2026-W50', total: 1230, ai: 30 }, { week: '2026-W51', total: 420, ai: 70 }]);
  });
  test('German headers, semicolons, no date and no key events', () => {
    const v = M.parseVisits('\ufeffSitzung – Quelle/Medium;Sitzungen mit Interaktionen;Sitzungen\r\nchatgpt.com / referral;3;5\r\ngemini.google.com / referral;1;2\r\ngoogle / organic;700;1.093\r\n');
    assert.equal(v.total, 1100); assert.equal(v.ai, 7); assert.equal(v.keyEvents, null); assert.deepEqual(v.weeks, []);
  });
  test('ISO week column and other spellings of the source', () => {
    const v = M.parseVisits('Referrer,ISO week of ISO year,Visits\nhttps://claude.ai/chat,202651,4\nutm_source=chatgpt.com,202651,6\nnotchatgpt.com,202651,9\n');
    assert.equal(v.ai, 10); assert.deepEqual(v.weeks, [{ week: '2026-W51', total: 19, ai: 10 }]);
  });
  test('only the first table counts; a file without assistants is a valid zero', () => {
    const v = M.parseVisits('Source,Sessions\nbing,10\n\n# next\nSource,Sessions\nchatgpt.com,99\n');
    assert.equal(v.total, 10); assert.equal(v.ai, 0); assert.deepEqual(v.assistants, []);
  });
  test('an unknown or empty file gives a clear error', () => {
    assert.deepEqual(M.parseVisits('name,price\na,1\n'), { error: 'columns' });
    assert.deepEqual(M.parseVisits(''), { error: 'columns' });
    assert.deepEqual(M.parseVisits('Source,Sessions\n'), { error: 'empty' });
  });
});
