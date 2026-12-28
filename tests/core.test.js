// Unit tests for app/core.js's pure domain logic (GEO scoring, mention
// parsing, keyword matching). Uses Node's built-in test runner — no
// dependencies, no build step, consistent with the project's "zero
// dependencies in the frontend" design decision (see README.md).
//
// Run: node --test tests/core.test.js

'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const CORE = require('../app/core.js');

describe('parseResult', () => {
  test('parses cited/mentioned/absent codes in claude/gpt/gemini order', () => {
    assert.deepEqual(CORE.parseResult('c2 m4 a'), {
      claude: ['cited', 2],
      gpt: ['mentioned', 4],
      gemini: ['absent', 0],
    });
  });

  test('all absent', () => {
    assert.deepEqual(CORE.parseResult('a a a'), {
      claude: ['absent', 0],
      gpt: ['absent', 0],
      gemini: ['absent', 0],
    });
  });

  test('all cited at different positions', () => {
    assert.deepEqual(CORE.parseResult('c1 c3 c10'), {
      claude: ['cited', 1],
      gpt: ['cited', 3],
      gemini: ['cited', 10],
    });
  });

  test('"n" means not run, distinct from "a" (checked, absent)', () => {
    assert.deepEqual(CORE.parseResult('c2 n n'), {
      claude: ['cited', 2],
      gpt: ['notrun', 0],
      gemini: ['notrun', 0],
    });
  });

  test('all not run (e.g. a question with no real data for any engine yet)', () => {
    assert.deepEqual(CORE.parseResult('n n n'), {
      claude: ['notrun', 0],
      gpt: ['notrun', 0],
      gemini: ['notrun', 0],
    });
  });
});

describe('pct', () => {
  test('rounds to nearest integer', () => {
    assert.equal(CORE.pct(1, 3), 33);
    assert.equal(CORE.pct(2, 3), 67);
  });

  test('returns 0 when denominator is 0 (no divide-by-zero)', () => {
    assert.equal(CORE.pct(5, 0), 0);
  });

  test('100% when a equals b', () => {
    assert.equal(CORE.pct(4, 4), 100);
  });
});

describe('overlaps', () => {
  test('true when any element is shared', () => {
    assert.equal(CORE.overlaps(['a', 'b'], ['b', 'c']), true);
  });

  test('false when no elements are shared', () => {
    assert.equal(CORE.overlaps(['a', 'b'], ['c', 'd']), false);
  });

  test('false for an empty array', () => {
    assert.equal(CORE.overlaps([], ['a']), false);
  });
});

describe('kwHit', () => {
  test('short keyword (<=3 chars) requires a word boundary', () => {
    assert.equal(CORE.kwHit(' ai in marketing ', 'ai'), true);
    assert.equal(CORE.kwHit(' said something ', 'ai'), false); // "ai" inside "said" must not match
  });

  test('long keyword matches as a plain substring', () => {
    assert.equal(CORE.kwHit(' vector database setup ', 'vector database'), true);
  });

  test('is case-sensitive on the input the caller already lowercased', () => {
    // kwHit itself does not lowercase — callers are expected to pass lowercased text.
    assert.equal(CORE.kwHit(' AI workshop ', 'ai'), false);
  });

  test('handles German umlauts in the word-boundary character class', () => {
    assert.equal(CORE.kwHit(' büro für ki ', 'ki'), true);
  });
});

describe('scoreDraft', () => {
  const rel = () => 1; // full topic relevance for every block in these tests

  test('empty draft scores 0', () => {
    const sc = CORE.scoreDraft([], rel);
    assert.equal(sc.score, 0);
    assert.deepEqual(sc.met, [false, false, false, false, false, false, false]);
  });

  test('opens with a statement, has every block type, 3-7 blocks -> full 100', () => {
    const blocks = [
      { type: 'statement' }, { type: 'figure' }, { type: 'case' },
      { type: 'quote' }, { type: 'faq' },
    ];
    const sc = CORE.scoreDraft(blocks, rel);
    assert.equal(sc.score, 100);
    assert.deepEqual(sc.met, [true, true, true, true, true, true, true]);
  });

  test('opening with a definition also satisfies the direct-answer criterion', () => {
    const sc = CORE.scoreDraft([{ type: 'definition' }, { type: 'figure' }, { type: 'case' }], rel);
    assert.equal(sc.met[0], true);
  });

  test('opening with a non-answer type fails the direct-answer criterion', () => {
    const sc = CORE.scoreDraft([{ type: 'quote' }, { type: 'figure' }, { type: 'case' }], rel);
    assert.equal(sc.met[0], false);
  });

  test('block count outside 3-7 fails the length criterion', () => {
    const two = CORE.scoreDraft([{ type: 'statement' }, { type: 'figure' }], rel);
    assert.equal(two.met[6], false);
    const eight = CORE.scoreDraft(Array(8).fill({ type: 'statement' }), rel);
    assert.equal(eight.met[6], false);
    const five = CORE.scoreDraft(Array(5).fill({ type: 'statement' }), rel);
    assert.equal(five.met[6], true);
  });

  test('low average relevance fails the topic-match criterion', () => {
    const lowRel = () => 0.3;
    const sc = CORE.scoreDraft([{ type: 'statement' }, { type: 'figure' }, { type: 'case' }], lowRel);
    assert.equal(sc.met[5], false);
    assert.equal(sc.avgRel, 0.3);
  });

  test('weights sum to 100', () => {
    // Documents the invariant the README's scoring table promises.
    const blocks = [{ type: 'statement' }, { type: 'figure' }, { type: 'case' }, { type: 'quote' }, { type: 'faq' }];
    const sc = CORE.scoreDraft(blocks, rel);
    assert.equal(sc.score, 20 + 20 + 15 + 15 + 10 + 10 + 10);
  });
});

describe('splitFaqText', () => {
  test('splits on the en-dash separator', () => {
    assert.deepEqual(CORE.splitFaqText('What is X? – X is a thing.'), {
      question: 'What is X?',
      answer: 'X is a thing.',
    });
  });

  test('text without the separator becomes the question with an empty answer', () => {
    assert.deepEqual(CORE.splitFaqText('No separator here'), {
      question: 'No separator here',
      answer: '',
    });
  });

  test('only splits on the first occurrence', () => {
    const r = CORE.splitFaqText('Q – A – with a dash in the answer too');
    assert.equal(r.question, 'Q');
    assert.equal(r.answer, 'A – with a dash in the answer too');
  });
});

describe('toFaqJsonLd', () => {
  test('returns null when there are no FAQ blocks', () => {
    assert.equal(CORE.toFaqJsonLd([{ type: 'statement', text: 'X is great.' }]), null);
  });

  test('builds valid FAQPage structure from FAQ blocks', () => {
    const jsonLd = CORE.toFaqJsonLd([
      { type: 'statement', text: 'Intro statement.' },
      { type: 'faq', text: 'What is X? – X is a thing.' },
    ]);
    assert.equal(jsonLd['@type'], 'FAQPage');
    assert.equal(jsonLd.mainEntity.length, 1);
    assert.equal(jsonLd.mainEntity[0]['@type'], 'Question');
    assert.equal(jsonLd.mainEntity[0].name, 'What is X?');
    assert.equal(jsonLd.mainEntity[0].acceptedAnswer.text, 'X is a thing.');
  });

  test('includes every FAQ block, ignoring non-FAQ blocks', () => {
    const jsonLd = CORE.toFaqJsonLd([
      { type: 'faq', text: 'Q1? – A1.' },
      { type: 'quote', text: 'Someone said something.' },
      { type: 'faq', text: 'Q2? – A2.' },
    ]);
    assert.equal(jsonLd.mainEntity.length, 2);
  });
});

describe('toMarkdown', () => {
  test('renders a title as an H1 when given', () => {
    const md = CORE.toMarkdown([{ type: 'statement', text: 'Hello.' }], 'My Title');
    assert.match(md, /^# My Title\n/);
  });

  test('omits the title line when none is given', () => {
    const md = CORE.toMarkdown([{ type: 'statement', text: 'Hello.' }]);
    assert.ok(!md.startsWith('#'));
  });

  test('renders a quote as a blockquote', () => {
    const md = CORE.toMarkdown([{ type: 'quote', text: 'A wise quote.' }]);
    assert.match(md, /^> A wise quote\.$/m);
  });

  test('renders an FAQ block as a heading plus answer paragraph', () => {
    const md = CORE.toMarkdown([{ type: 'faq', text: 'What is X? – X is a thing.' }]);
    assert.match(md, /^### What is X\?$/m);
    assert.match(md, /^X is a thing\.$/m);
  });

  test('plain block types render as a bare paragraph', () => {
    const md = CORE.toMarkdown([{ type: 'statement', text: 'A plain statement.' }]);
    assert.match(md, /^A plain statement\.$/m);
  });
});

describe('slugify', () => {
  test('lowercases and hyphenates', () => {
    assert.equal(CORE.slugify('Heat Pumps'), 'heat-pumps');
  });

  test('strips accents', () => {
    assert.equal(CORE.slugify('Café Müller'), 'cafe-muller');
  });

  test('falls back to "topic" for an empty/unusable label', () => {
    assert.equal(CORE.slugify('!!!'), 'topic');
    assert.equal(CORE.slugify(''), 'topic');
  });

  test('truncates very long labels', () => {
    const slug = CORE.slugify('a'.repeat(100));
    assert.ok(slug.length <= 24);
  });
});

describe('generateForCategory / generateQuestions (parity with scripts/generate_questions.py)', () => {
  const CAT = { id: 'hp', label_en: 'Heat pumps', label_de: 'Wärmepumpen', keywords: ['heat pumps', 'air source'] };

  test('generates the requested count, each tagged with the category id', () => {
    const out = CORE.generateForCategory(CAT, 4, 0);
    assert.equal(out.length, 4);
    assert.ok(out.every(q => q.categories[0] === 'hp'));
  });

  test('is deterministic', () => {
    assert.deepEqual(CORE.generateForCategory(CAT, 6, 0), CORE.generateForCategory(CAT, 6, 0));
  });

  test('generateQuestions assigns sequential ids and marks the first keyCount as key/weekly', () => {
    const qs = CORE.generateQuestions([CAT], { perCategory: 4, keyCount: 2 });
    assert.equal(qs.length, 4);
    assert.deepEqual(qs.map(q => q.id), ['q1', 'q2', 'q3', 'q4']);
    assert.deepEqual(qs.map(q => q.key), [true, true, false, false]);
    assert.deepEqual(qs.map(q => q.schedule), ['weekly', 'weekly', 'manual', 'manual']);
  });

  test('keyCount larger than the generated total is clamped, not an error', () => {
    const qs = CORE.generateQuestions([CAT], { perCategory: 2, keyCount: 999 });
    assert.ok(qs.every(q => q.key === true));
  });
});

describe('tokenize', () => {
  test('lowercases and strips punctuation', () => {
    assert.deepEqual(CORE.tokenize('What is RAG?'), ['what', 'is', 'rag']);
  });

  test('strips accents/diacritics', () => {
    assert.deepEqual(CORE.tokenize('café'), ['cafe']);
  });

  test('drops single-character tokens', () => {
    assert.deepEqual(CORE.tokenize('a b is OK'), ['is', 'ok']);
  });

  test('handles German umlauts', () => {
    assert.deepEqual(CORE.tokenize('Für Künstliche Intelligenz'), ['fur', 'kunstliche', 'intelligenz']);
  });
});

describe('bm25Score / rankByRelevance', () => {
  test('a document containing the query terms outscores one that does not', () => {
    const docs = [
      { id: 'match', text: 'Retrieval-augmented generation combines a language model with search.' },
      { id: 'nomatch', text: 'Our team ran a marathon last weekend for charity.' },
    ];
    const ranked = CORE.rankByRelevance('How do I build a retrieval augmented generation pipeline?', docs);
    assert.equal(ranked[0].id, 'match');
    assert.equal(ranked[0].relevance, 1);
    assert.equal(ranked[1].relevance, 0);
  });

  test('relevance is normalized to [0, 1] relative to the best match in the set', () => {
    const docs = [
      { id: 'a', text: 'red teaming exercise for an LLM agent' },
      { id: 'b', text: 'red teaming exercise for an LLM agent, extended with more context about agents' },
    ];
    const ranked = CORE.rankByRelevance('LLM red teaming exercise', docs);
    ranked.forEach(r => { assert.ok(r.relevance >= 0 && r.relevance <= 1); });
    assert.equal(Math.max(...ranked.map(r => r.relevance)), 1);
  });

  test('a term that appears in every document contributes little (low IDF)', () => {
    // "the" appears everywhere, so it shouldn't be what drives the ranking --
    // the distinctive shared word "rag" should decide it instead.
    const docs = [
      { id: 'rag', text: 'the the the the RAG pipeline the the the' },
      { id: 'other', text: 'the the the the the the the the the' },
    ];
    const ranked = CORE.rankByRelevance('the RAG pipeline', docs);
    assert.equal(ranked[0].id, 'rag');
  });

  test('no overlap at all with any document gives everything 0 relevance', () => {
    const docs = [{ id: 'x', text: 'completely unrelated content about gardening' }];
    const ranked = CORE.rankByRelevance('retrieval augmented generation', docs);
    assert.equal(ranked[0].relevance, 0);
  });

  test('is deterministic: same query and corpus always rank the same way', () => {
    const docs = [{ id: 'a', text: 'alpha beta gamma' }, { id: 'b', text: 'beta gamma delta' }];
    const r1 = CORE.rankByRelevance('beta gamma', docs);
    const r2 = CORE.rankByRelevance('beta gamma', docs);
    assert.deepEqual(r1.map(r => r.id), r2.map(r => r.id));
    assert.deepEqual(r1.map(r => r.relevance), r2.map(r => r.relevance));
  });

  test('empty query gives every document 0 relevance, not an error', () => {
    const docs = [{ id: 'a', text: 'some content' }];
    const ranked = CORE.rankByRelevance('', docs);
    assert.equal(ranked[0].relevance, 0);
  });

  test('empty corpus returns an empty ranking, not an error', () => {
    assert.deepEqual(CORE.rankByRelevance('anything', []), []);
  });
});

describe('toHtml', () => {
  test('is a complete, parseable HTML document with the title set', () => {
    const html = CORE.toHtml([{ type: 'statement', text: 'Hello.' }], 'My Title');
    assert.match(html, /<!doctype html>/);
    assert.match(html, /<title>My Title<\/title>/);
    assert.match(html, /<h1>My Title<\/h1>/);
  });

  test('embeds FAQPage JSON-LD when the draft has FAQ blocks', () => {
    const html = CORE.toHtml([{ type: 'faq', text: 'What is X? – X is a thing.' }], 'T');
    assert.match(html, /application\/ld\+json/);
    assert.match(html, /"@type":"FAQPage"/);
  });

  test('omits the JSON-LD script entirely when there are no FAQ blocks', () => {
    const html = CORE.toHtml([{ type: 'statement', text: 'Hello.' }], 'T');
    assert.ok(!html.includes('application/ld+json'));
  });

  test('escapes HTML-significant characters in block text', () => {
    const html = CORE.toHtml([{ type: 'statement', text: '<script>alert(1)</script>' }], 'T');
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;'));
  });

  test('renders a quote as a blockquote element', () => {
    const html = CORE.toHtml([{ type: 'quote', text: 'A wise quote.' }], 'T');
    assert.match(html, /<blockquote><p>A wise quote\.<\/p><\/blockquote>/);
  });
});

describe('findMentions / highlightMentions (D1)', () => {
  test('matches case-insensitively and across hyphen/space, whole words only', () => {
    const spans = CORE.findMentions('Contoso-AI vs contoso ai; ContosoAI no', ['Contoso AI'], []);
    assert.equal(spans.length, 2);
  });
  test('longest match wins on overlap (alias "Contoso" inside "Contoso AI")', () => {
    const spans = CORE.findMentions('Try Contoso AI.', ['Contoso', 'Contoso AI'], []);
    assert.deepEqual(spans.map(s => s[3]), ['Contoso AI']);
  });
  test('escapes HTML and marks brand vs competitor', () => {
    const html = CORE.highlightMentions('<b>Acme</b> & Contoso', ['Contoso'], ['Acme']);
    assert.equal(html, '&lt;b&gt;<mark class="m-comp">Acme</mark>&lt;/b&gt; &amp; <mark class="m-brand">Contoso</mark>');
  });
  test('regex metacharacters in names are literal', () => {
    assert.equal(CORE.findMentions('We use C++ (and C+).', [], ['C++']).length, 1);
  });
});

describe('shareOfVoice (D2)', () => {
  const qs = [{ id: 'q1', tags: ['a'] }, { id: 'q2', tags: ['a', 'b'] }];
  const answers = { q1: [{ text: 'Contoso and Acme' }, { text: 'Acme, Acme, Beta' }], q2: [{ text: 'Contoso Contoso' }] };
  test('counts each name once per answer and computes the brand share', () => {
    const [a, b] = CORE.shareOfVoice(answers, qs, ['a', 'b'], ['Contoso'], ['Acme', 'Beta']);
    assert.equal(a.answers, 3);
    assert.equal(a.brand, 2);
    assert.equal(a.total, 5); // Contoso 2 + Acme 2 + Beta 1
    assert.equal(a.share, 40);
    assert.equal(a.top[0].name, 'Acme');
    assert.equal(b.share, 100);
  });
  test('null share when nothing is mentioned', () => {
    const [c] = CORE.shareOfVoice({ q1: [{ text: 'nothing' }] }, qs, ['a'], ['Contoso'], ['Acme']);
    assert.equal(c.share, null);
  });
});

describe('intervalsOverlap (D3)', () => {
  test('overlapping and disjoint ranges', () => {
    assert.equal(CORE.intervalsOverlap({ lo: 10, hi: 30 }, { lo: 25, hi: 40 }), true);
    assert.equal(CORE.intervalsOverlap({ lo: 10, hi: 20 }, { lo: 25, hi: 40 }), false);
    assert.equal(CORE.intervalsOverlap(null, { lo: 1, hi: 2 }), false);
  });
});

describe('extractBlockCandidates (Library import)', () => {
  const cats = [{ id: 'rag', keywords: ['rag', 'retrieval-augmented generation'] }, { id: 'agents', keywords: ['ki-agent', 'ai agent'] }];
  const types = text => CORE.extractBlockCandidates(text, cats).map(c => c.type);

  test('finds each block type in English text, verbatim', () => {
    const text = [
      'Retrieval-augmented generation is a method that grounds a language model in your own documents.',
      'We have delivered 140 AI projects, and 92% of clients extend their contract.',
      'For a logistics client we reduced support handling time by 38 percent within six months.',
      '"The pilot paid for itself before the second quarter was over", says the CFO of the company.',
      'What does a RAG pilot cost?',
      'A typical pilot takes six to eight weeks and depends on the data sources.',
    ].join('\n\n');
    const c = CORE.extractBlockCandidates(text, cats);
    assert.deepEqual(c.map(x => x.type), ['definition', 'figure', 'case', 'quote', 'faq']);
    assert.ok(c.every(x => text.replace(/\n\n/g, ' ').includes(x.text.split(' – ')[0])));
    assert.deepEqual(c[0].categories, ['rag']);
    assert.equal(c[4].text, 'What does a RAG pilot cost? – A typical pilot takes six to eight weeks and depends on the data sources.');
  });

  test('topic keywords match across hyphens', () => {
    const c = CORE.extractBlockCandidates('Retrieval-augmented generation is a method that grounds a model in your own documents.',
      [{ id: 'rag', keywords: ['retrieval augmented generation'] }, { id: 'agents', keywords: ['ki-agent'] }]);
    assert.deepEqual(c[0].categories, ['rag']);
    assert.deepEqual(CORE.extractBlockCandidates('Ein KI Agent ist ein System, das ein Sprachmodell mit Werkzeugen verbindet.',
      [{ id: 'agents', keywords: ['ki-agent'] }])[0].categories, ['agents']);
  });

  test('German text', () => {
    assert.deepEqual(types('Ein KI-Agent ist ein System, das ein Sprachmodell mit Werkzeugen verbindet.\n\n' +
      'Für eine Kundin senkte das Projekt die Bearbeitungszeit um 40 Prozent im ersten Quartal.'), ['definition', 'case']);
  });

  test('a year alone is not a figure; short fragments are ignored', () => {
    assert.deepEqual(types('Founded in 2011 in Berlin.\n\nWe have worked with banks and insurers since 2011 across Europe.'), ['statement']);
  });

  test('deduplicates and respects the limit', () => {
    const para = 'We have delivered 140 AI projects for clients in twelve countries so far.';
    assert.equal(CORE.extractBlockCandidates([para, para, para].join('\n\n'), cats).length, 1);
    const many = Array.from({ length: 60 }, (_, i) => 'Our team ran ' + (100 + i) + ' workshops with clients in many different industries.').join('\n\n');
    assert.equal(CORE.extractBlockCandidates(many, cats, 25).length, 25);
  });

  test('textFromMarkdown strips syntax but keeps text', () => {
    assert.equal(CORE.textFromMarkdown('# Title\n\n- **Bold** [link](https://x.y) `code`').trim(), 'Title\n\nBold link code');
  });
});

describe('Write: compose, polish prompt, fact check (answer-first articles)', () => {
  const items = [
    { type: 'statement', text: 'Contoso AI is an AI engineering firm in Austin that builds RAG systems.' },
    { type: 'figure', text: 'Contoso pipelines reach production within four to six weeks, with 3 to 8 knowledge sources.' },
    { type: 'case', text: 'In 2024, Contoso analyzed 40,000 support tickets for an insurer within four days.' },
    { type: 'quote', text: '“The pilot paid for itself before the second quarter was over”, says the CFO.' },
    { type: 'faq', text: 'When is RAG worth it? – When the underlying knowledge changes often.' },
  ];
  const names = ['Contoso AI', 'Contoso'];
  const md = CORE.composeArticle(items, 'How do I build a RAG pipeline?', 'en');

  test('compose: question as title, answer first, sections, FAQ, all text verbatim', () => {
    assert.ok(md.startsWith('# How do I build a RAG pipeline?\n\nContoso AI is an AI engineering firm'));
    ['## In figures', '## Example from practice', '> “The pilot', '## Frequently asked questions', '### When is RAG worth it?']
      .forEach(x => assert.ok(md.includes(x), x));
    items.filter(i => i.type !== 'faq').forEach(i => assert.ok(md.includes(i.text)));
    assert.equal(CORE.checkFacts(md, md, names).ok, true);
  });

  test('compose in German uses German headings', () => {
    assert.ok(CORE.composeArticle(items, 'Frage?', 'de').includes('## Häufige Fragen'));
  });

  test('prompt carries the rules and the article', () => {
    const p = CORE.buildPolishPrompt(md, 'en', new Date('2026-12-05T12:00:00Z'));
    assert.ok(p.includes('FACTS ARE FIXED') && p.includes('no heading above a single sentence') && p.endsWith(md));
    assert.ok(p.includes('*Updated: December 2026*') && !p.includes('{DATE}'));
    assert.equal(CORE.cleanPolished('Here you go:\n```markdown\n# T\n\nText\n```'), '# T\n\nText\n');
    assert.equal(CORE.cleanPolished('Sure!\n# T\nx'), '# T\nx\n');
    assert.deepEqual(CORE.faqFromMarkdown('## FAQ\n\n**Why?**\n\nBecause.\n'), [{ question: 'Why?', answer: 'Because.' }]);
    assert.ok(CORE.buildPolishPrompt(md, 'de', new Date('2026-12-05T12:00:00Z')).includes('*Stand: Dezember 2026*'));
  });

  test('faithful rewrite passes: reformatted numbers and number words are the same fact', () => {
    const rw = 'Contoso AI builds RAG systems in Austin. Pipelines go live in 4 to 6 weeks using 3 to 8 sources. ' +
      'In 2024 Contoso analyzed 40.000 tickets in four days. "The pilot paid for itself before the second quarter was over", says the CFO.';
    assert.deepEqual(CORE.checkFacts(md, rw, names), { missing: [], added: [], ok: true });
  });

  test('changed number, invented name and altered quote are flagged', () => {
    const rw = 'Contoso AI, backed by NVIDIA, builds RAG systems in Austin. 4 to 6 weeks, 3 to 8 sources. ' +
      'In 2024 Contoso analyzed 45,000 tickets in four days. "The pilot paid for itself quickly", says the CFO.';
    const r = CORE.checkFacts(md, rw, names);
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing.map(m => m.kind + ':' + m.value), ['number:40000', 'quote:The pilot paid for itself before the second quarter was over']);
    assert.deepEqual(r.added.map(m => m.kind + ':' + m.value), ['number:45000', 'name:NVIDIA']);
  });

  test('an allowed number (the current year) is not flagged as new', () => {
    const src = 'Contoso has 3 offices.';
    // Small counts as words and trade acronyms are not invented facts; digits still are.
    assert.equal(CORE.checkFacts('Contoso has 7 checklists.', 'Contoso has 7 checklists for AI, covering three areas.', []).ok, true);
    assert.equal(CORE.checkFacts('Contoso has 7 checklists.', 'Contoso has 7 checklists and 3 offices.', []).ok, false);
    assert.equal(CORE.checkFacts('Contoso has 7 checklists.', 'Contoso has 7 checklists and 9 offices.', []).ok, false);
    assert.equal(CORE.checkFacts('Contoso has 7 checklists.', 'Contoso has 7 checklists. A pipeline takes four steps and returns JSON.', []).ok, true);
    assert.equal(CORE.checkFacts(src, 'As of 2026, Contoso has 3 offices.', [], ['2026']).ok, true);
    assert.equal(CORE.checkFacts(src, 'Since 2019, Contoso has 3 offices.', [], ['2026']).ok, false);
  });

  test('two quotes close together are two quotes, not one', () => {
    const q = CORE.extractFacts('“First quote has five words” – A, X\n\n> “Second quote also has words” – B').quotes;
    assert.deepEqual(q, ['First quote has five words', 'Second quote also has words']);
  });

  test('a dropped block is caught by coverage even without numbers', () => {
    const rw = 'Contoso AI is an engineering firm in Austin building RAG systems.';
    const cov = CORE.blockCoverage(items, rw);
    assert.equal(cov[0].dropped, false);
    assert.equal(cov[4].dropped, true); // the FAQ answer vanished
  });

  test('citability checks', () => {
    const byId = a => Object.fromEntries(CORE.citabilityChecks(a).map(c => [c.id, c]));
    const good = byId(md);
    assert.equal(good.selfContained.ok, true);
    assert.equal(good.headings.ok, true);
    assert.equal(good.dated.ok, true);
    const bad = byId('# T\n\nShort.\n\nIt is great and this is a very long sentence that keeps going and going without any end in sight because nobody edited it at all for the reader, and then it adds even more clauses, commas and side remarks before it finally stops.');
    assert.equal(bad.answerFirst.ok, false);
    assert.equal(bad.selfContained.ok, false);
    assert.equal(bad.sentenceLength.ok, false);
    assert.equal(bad.dated.ok, false);
  });

  test('mdToHtml renders the article shapes and escapes HTML', () => {
    assert.equal(CORE.mdToHtml('# T\n\n## H\n\nA <b> **bold**\n\n> Q'),
      '<h1>T</h1>\n<h2>H</h2>\n<p>A &lt;b&gt; <strong>bold</strong></p>\n<blockquote><p>Q</p></blockquote>');
  });
});

describe('article HTML export', () => {
  const md = '# Why RAG?\n\nAnswer first.\n\n## Frequently asked questions\n\n### What does it cost?\n\nA pilot takes six weeks.\n\n### Not a question\n\nText.';
  test('faqFromMarkdown takes ### questions with their answer paragraph', () => {
    assert.deepEqual(CORE.faqFromMarkdown(md), [{ question: 'What does it cost?', answer: 'A pilot takes six weeks.' }]);
  });
  test('articleToHtml: title, lang, JSON-LD from the visible FAQ, script-safe', () => {
    const html = CORE.articleToHtml(md.replace('six weeks', 'six weeks </script>'), 'de');
    assert.ok(html.includes('<html lang="de">') && html.includes('<title>Why RAG?</title>'));
    assert.ok(html.includes('"@type":"FAQPage"') && html.includes('\\u003c/script>'));
    assert.equal((html.match(/<\/script>/g) || []).length, 1);
  });
  test('no FAQ, no JSON-LD', () => {
    assert.ok(!CORE.articleToHtml('# T\n\nText.', 'en').includes('ld+json'));
  });
});

describe('radarList', () => {
  const C = [
    { id: 'a', query: 'Alpha?', score: 60, new: true, parts: { open: 80 }, origins: ['hackernews'] },
    { id: 'b', query: 'Beta?', score: 75, new: true, parts: { open: 50 }, origins: ['engine'] },
    { id: 'c', query: 'Gamma?', score: 90, new: true, parts: { open: 90 }, origins: ['engine', 'stackexchange'] },
    { id: 't', query: 'Tracked?', score: 70, new: false, parts: { open: 40 }, origins: ['engine'] },
  ];
  test('new candidates best first; tracked listed apart', () => {
    const r = CORE.radarList(C);
    assert.deepEqual(r.list.map(c => c.id), ['c', 'b', 'a']);
    assert.deepEqual(r.tracked.map(c => c.id), ['t']);
  });
  test('filters and counts', () => {
    const r = CORE.radarList(C, { filter: 'open' });
    assert.deepEqual(r.list.map(c => c.id), ['c', 'a']);
    assert.deepEqual(r.counts, { all: 3, open: 2, community: 2, engine: 2, now: 0, next: 0, later: 3 });
    assert.deepEqual(CORE.radarList(C, { filter: 'community' }).list.map(c => c.id), ['c', 'a']);
  });
  test('dismissed ones are hidden unless asked for, and not counted', () => {
    const r = CORE.radarList(C, { hidden: { c: true } });
    assert.deepEqual(r.list.map(c => c.id), ['b', 'a']);
    assert.equal(r.hidden, 1);
    assert.equal(r.counts.all, 2);
    assert.equal(CORE.radarList(C, { hidden: { c: true }, showHidden: true }).list.length, 3);
  });
  test('empty or missing input', () => {
    assert.deepEqual(CORE.radarList(undefined).list, []);
  });
});

describe('radarHorizon', () => {
  test('a stated horizon wins', () => assert.equal(CORE.radarHorizon({ horizon: 'next', parts: { demand: 90 } }), 'next'));
  test('measured: demand makes it now, momentum makes it next, else later', () => {
    assert.equal(CORE.radarHorizon({ parts: { demand: 72, momentum: 88 } }), 'now');
    assert.equal(CORE.radarHorizon({ parts: { demand: 30, momentum: 74 } }), 'next');
    assert.equal(CORE.radarHorizon({ parts: { demand: 40, momentum: 45 } }), 'later');
    assert.equal(CORE.radarHorizon({}), 'later');
  });
  test('list sorts by horizon, then score, then confidence', () => {
    const C = [
      { id: 'l', query: 'L', horizon: 'later', score: 99 },
      { id: 'n2', query: 'N2', horizon: 'now', confidence: 'low' },
      { id: 'n1', query: 'N1', horizon: 'now', confidence: 'high' },
      { id: 'x', query: 'X', horizon: 'next', score: 50 },
    ];
    assert.deepEqual(CORE.radarList(C).list.map(c => c.id), ['n1', 'n2', 'x', 'l']);
    assert.deepEqual(CORE.radarList(C, { filter: 'now' }).list.map(c => c.id), ['n1', 'n2']);
  });
});

describe('radarTrend', () => {
  test('up, flat, down, none', () => {
    assert.equal(CORE.radarTrend(0.8), 'up');
    assert.equal(CORE.radarTrend(0.5), 'flat');
    assert.equal(CORE.radarTrend(0.3), 'down');
    assert.equal(CORE.radarTrend(null), 'none');
  });
});

describe('mdToHtml links', () => {
  test('http(s) links become links, other targets stay text', () => {
    assert.equal(CORE.mdToHtml('See [the guide](https://example.org/a).'), '<p>See <a href="https://example.org/a">the guide</a>.</p>');
    assert.equal(CORE.mdToHtml('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
  });
});

describe('claim check', () => {
  const article = '# T\n\nContoso builds tests. A telecom provider hired Contoso to evaluate its bot.\n\n[placeholder: result]';
  test('the prompt carries material, article and company', () => {
    const p = CORE.buildClaimPrompt('Contoso builds tests.', article, 'Contoso');
    assert.match(p, /=== MATERIAL ===\nContoso builds tests\./);
    assert.match(p, /=== ARTICLE ===\n# T/);
    assert.match(p, /about Contoso/);
  });
  test('a page as material is fetched by the assistant, not sent along', () => {
    const p = CORE.buildClaimPrompt('', article, 'Contoso', 'https://contoso.example/about');
    assert.match(p, /^Fetch this page .*https:\/\/contoso\.example\/about/);
    assert.match(p, /=== MATERIAL ===\n\(the page above\)/);
    assert.match(p, /NO_PAGE/);
  });
  test('keeps only sentences that are really in the article, once', () => {
    const reply = 'Sure: {"claims":[{"sentence":"A telecom provider hired Contoso to evaluate its bot.","why":"not in the material"},' +
      '{"sentence":"A telecom provider hired Contoso to evaluate its bot.","why":"dup"},{"sentence":"Contoso is the market leader in testing.","why":"made up"},{"sentence":"short","why":"x"}]}';
    assert.deepEqual(CORE.parseClaims(reply, article), [{ sentence: 'A telecom provider hired Contoso to evaluate its bot.', why: 'not in the material' }]);
    assert.deepEqual(CORE.parseClaims('{"claims":[]}', article), []);
    assert.equal(CORE.parseClaims('no json', article), null);
  });
});

describe('readZipText', () => {
  // A zip as GitHub hands out artifacts: one deflated, one stored entry.
  const { execFileSync } = require('node:child_process');
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-zip-'));
  const zipPath = path.join(dir, 'results.zip');
  execFileSync('python3', ['-c', [
    'import zipfile, sys',
    'z = zipfile.ZipFile(sys.argv[1], "w")',
    'z.writestr("runs.sqlite", b"x" * 100, compress_type=zipfile.ZIP_STORED)',
    'z.writestr("monitoring/monitoring_export.json", \'{"results": {"q1": {"r": "c1"}}, "note": "Grüße"}\' * 1, compress_type=zipfile.ZIP_DEFLATED)',
    'z.close()'].join('\n'), zipPath]);
  test('finds and inflates the entry by its name', async () => {
    const text = await CORE.readZipText(fs.readFileSync(zipPath), 'monitoring_export.json');
    assert.equal(JSON.parse(text).note, 'Grüße');
    assert.equal(await CORE.readZipText(fs.readFileSync(zipPath), 'missing.json'), null);
  });
  test('rejects what is not a zip', async () => {
    await assert.rejects(CORE.readZipText(Buffer.from('{"results":{}}'), 'x.json'), /not a zip/);
  });
});

describe('styleIssues', () => {
  test('filler phrases as whole words, per language', () => {
    const de = CORE.styleIssues('# T\n\nIn der heutigen schnelllebigen Welt ist das ganzheitlich. Darüber hinaus gut.', 'de').map(x => x.text);
    assert.deepEqual(de, ['in der heutigen', 'schnelllebigen', 'ganzheitlich', 'darüber hinaus']);
    assert.deepEqual(CORE.styleIssues('We leverage robust tools. The landscaped garden.', 'en').map(x => x.text), ['leverage', 'robust']);
  });
  test('three sentences opening the same way', () => {
    assert.deepEqual(CORE.styleIssues('Contoso baut. Contoso baut Tests. Contoso baut mehr.', 'de'), [{ kind: 'opener', text: 'contoso baut …' }]);
    assert.deepEqual(CORE.styleIssues('# How do I?\n\n## How do you a?\n\nText one.\n\n## How do you b?\n\nText two.', 'en'), []);
  });
  test('the step 3 checks include it when the language is known', () => {
    assert.equal(CORE.citabilityChecks('# T\n\nx', 'de').pop().id, 'plain');
    assert.equal(CORE.citabilityChecks('# T\n\nx').length, 5);
  });
});

describe('dated article', () => {
  test('the date line under the title counts as dated and is not the opening', () => {
    const md = '# Q?\n\n*Stand: Dezember 2026*\n\nContoso answers this question directly in one paragraph that has enough words to count as a real opening for the reader here.\n\n## A?\n\nText.\n\n## B?\n\nText.';
    const c = Object.fromEntries(CORE.citabilityChecks(md, 'de').map(x => [x.id, x.ok]));
    assert.equal(c.answerFirst, true); assert.equal(c.dated, true);
  });
});

describe('engineChanges', () => {
  const w = (week, rate, lo, hi) => ({ week, rate, lo, hi });
  test('compares the last two weeks per assistant and flags clear changes', () => {
    const out = CORE.engineChanges({
      gemini: [w('2026-W48', 20, 10, 30), w('2026-W49', 22, 12, 32)],
      claude: [w('2026-W48', 10, 5, 15), w('2026-W49', 60, 50, 70)],
      gpt: [w('2026-W49', 40, 30, 50)],
    }, ['claude', 'gpt', 'gemini']);
    assert.deepEqual(out.map(c => [c.engine, c.clear]), [['claude', true], ['gemini', false]]);
  });
  test('no data gives an empty list', () => { assert.deepEqual(CORE.engineChanges(undefined), []); });
});

describe('methodFacts', () => {
  test('per assistant: models, dates, counts, answers without sources', () => {
    const rows = CORE.methodFacts({
      q1: [
        { engine: 'claude', model: 'claude-sonnet-5', date: '2026-12-01', cited: ['https://a.example'] },
        { engine: 'claude', model: 'claude-sonnet-4', date: '2026-11-03', cited: [] },
        { engine: 'gemini', model: 'gemini-3.5-flash-lite', date: '2026-12-02', cited: ['https://b.example'] },
      ],
      q2: [{ engine: 'claude', model: 'claude-sonnet-5', date: '2026-12-05' }],
    }, ['claude', 'gpt', 'gemini']);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { engine: 'claude', models: ['claude-sonnet-4', 'claude-sonnet-5'], first: '2026-11-03', last: '2026-12-05', answers: 3, withSources: 1, noSources: true });
    assert.equal(rows[1].engine, 'gemini');
    assert.equal(rows[1].noSources, false);
  });
  test('answers without model give no rows', () => {
    assert.deepEqual(CORE.methodFacts({ q1: [{ engine: 'claude', date: '2026-12-01' }] }, []), []);
    assert.deepEqual(CORE.methodFacts(undefined, []), []);
  });
});

describe('files for assistants', () => {
  test('Organization JSON-LD uses known facts and marks the rest as placeholders', () => {
    const html = CORE.buildOrgJsonLd({ name: 'Acme GmbH', url: 'acme.example/', description: 'Acme repairs roofs in Ulm.', where: 'Ulm', topics: ['Roofs'] }, 'en');
    const json = JSON.parse(html.replace(/^<script[^>]*>\n/, '').replace(/\n<\/script>$/, ''));
    assert.equal(json['@type'], 'Organization');
    assert.equal(json.url, 'https://acme.example');
    assert.equal(json.address.addressLocality, 'Ulm');
    assert.deepEqual(json.knowsAbout, ['Roofs']);
    assert.match(json.logo, /^\[placeholder: logo URL/);
    assert.match(json.sameAs[0], /^\[placeholder/);
  });
  test('Organization JSON-LD invents nothing when nothing is known', () => {
    const html = CORE.buildOrgJsonLd({}, 'de');
    const json = JSON.parse(html.replace(/^<script[^>]*>\n/, '').replace(/\n<\/script>$/, ''));
    ['name', 'url', 'logo', 'description'].forEach(k => assert.match(json[k], /^\[Platzhalter: /));
    assert.equal(json.description, '[Platzhalter: ein Satz: was die Firma macht und für wen]');
    assert.equal(json.address, undefined);
    assert.ok(!html.includes('</script>\n') && html.endsWith('</script>'));
  });
  test('a closing script tag in a value cannot end the JSON-LD early', () => {
    const html = CORE.buildOrgJsonLd({ name: 'x</script><b>' }, 'en');
    assert.equal(html.match(/<\/script>/g).length, 1);
  });
  test('llms.txt: title, summary, products and pages without duplicates', () => {
    const txt = CORE.buildLlmsTxt({ name: 'Acme', url: 'acme.example', description: 'Roofs in Ulm.',
      products: [{ title: 'Roof repair', url: 'acme.example/repair' }],
      pages: [{ title: 'Repair', url: 'https://acme.example/repair' }, { title: 'About [us]', url: 'acme.example/about', note: 'who we are' }] }, 'en');
    assert.equal(txt.split('\n')[0], '# Acme');
    assert.equal(txt.split('\n')[2], '> Roofs in Ulm.');
    assert.match(txt, /## Products and topics\n\n- \[Roof repair\]\(https:\/\/acme\.example\/repair\)/);
    assert.equal((txt.match(/acme\.example\/repair/g) || []).length, 1);
    assert.match(txt, /- \[About us\]\(https:\/\/acme\.example\/about\): who we are/);
    const withSlash = CORE.buildLlmsTxt({ name: 'Acme', pages: [{ title: 'Blog', url: 'acme.example/en/' }] }, 'en');
    assert.match(withSlash, /\(https:\/\/acme\.example\/en\/\)/);
  });
  test('llms.txt without pages leaves a placeholder line', () => {
    const txt = CORE.buildLlmsTxt({ name: 'Acme', url: 'acme.example' }, 'de');
    assert.match(txt, /## Wichtige Seiten\n\n- \[Platzhalter: Seitentitel, URL\]/);
    assert.match(txt, /> \[Platzhalter: /);
  });
});

describe('proof mode: split', () => {
  const qs = Array.from({ length: 15 }, (_, i) => ({ id: 'q' + (i + 1), tags: [['a', 'b', 'c'][i % 3]] }));
  const rates = {}; qs.forEach((q, i) => { rates[q.id] = (i % 5) / 4; });

  test('is deterministic for a seed and differs between seeds', () => {
    assert.deepEqual(CORE.splitGroups(qs, { rates, seed: 's1' }), CORE.splitGroups(qs.slice().reverse(), { rates, seed: 's1' }));
    assert.notDeepEqual(CORE.splitGroups(qs, { rates, seed: 's1' }), CORE.splitGroups(qs, { rates, seed: 's2' }));
  });
  test('is balanced in size, baseline and topic', () => {
    const g = CORE.splitGroups(qs, { rates, seed: 'x' });
    const w = qs.filter(q => g[q.id] === 'work'), h = qs.filter(q => g[q.id] === 'hold');
    assert.equal(w.length + h.length, 15);
    assert.ok(Math.abs(w.length - h.length) <= 1);
    const avg = xs => xs.reduce((a, q) => a + rates[q.id], 0) / xs.length;
    assert.ok(Math.abs(avg(w) - avg(h)) < 0.15);
    ['a', 'b', 'c'].forEach(t => assert.ok(Math.abs(w.filter(q => q.tags[0] === t).length - h.filter(q => q.tags[0] === t).length) <= 2));
  });
  test('baselineRates counts only rows before the start', () => {
    const r = CORE.baselineRates([
      { question_id: 'q1', timestamp: '2026-01-01T00:00:00Z', mentioned: 1 },
      { question_id: 'q1', timestamp: '2026-01-02T00:00:00Z', mentioned: 0 },
      { question_id: 'q1', timestamp: '2026-02-01T00:00:00Z', mentioned: 1 }], '2026-01-10');
    assert.equal(r.q1, 0.5);
  });
});

describe('proof mode: permutation test', () => {
  test('is exact for small groups and repeatable', () => {
    const a = [0.5, 0.4, 0.6], b = [0, 0.1, 0];
    const t = CORE.permutationTest(a, b);
    assert.ok(t.exact);
    assert.equal(t.tests, 20);
    assert.equal(t.p, 1 / 20);
    assert.deepEqual(CORE.permutationTest(a, b), t);
  });
  test('uses 2000 seeded shuffles for large groups and repeats', () => {
    const a = Array.from({ length: 14 }, (_, i) => 0.3 + i / 100), b = Array.from({ length: 14 }, (_, i) => i / 100);
    const t = CORE.permutationTest(a, b, { seed: 7 });
    assert.ok(!t.exact);
    assert.equal(t.tests, 2000);
    assert.ok(t.p < 0.01);
    assert.deepEqual(CORE.permutationTest(a, b, { seed: 7 }), t);
  });
  test('no difference gives a high p', () => {
    assert.ok(CORE.permutationTest([0.1, 0.2, 0.3], [0.1, 0.2, 0.3]).p > 0.5);
  });
});

describe('proof mode: compare', () => {
  const START = '2026-12-14';
  const groups = {}; ['q1', 'q2', 'q3', 'q4'].forEach(q => { groups[q] = 'work'; }); ['q5', 'q6', 'q7', 'q8'].forEach(q => { groups[q] = 'hold'; });
  // rate(question, date) -> rows for three assistants
  const rows = rate => {
    const out = [];
    Object.keys(groups).forEach(id => ['2026-12-07', '2026-12-21', '2026-12-28'].forEach(d => {
      const hits = rate(id, d);
      ['claude', 'gpt', 'gemini'].forEach((e, i) => out.push({ question_id: id, engine: e, timestamp: d + 'T06:00:00Z', mentioned: i < hits ? 1 : 0 }));
    }));
    return out;
  };
  test('work up, hold flat: likely', () => {
    const r = CORE.proofCompare(groups, rows((id, d) => d > START && groups[id] === 'work' ? 2 : 0), START);
    assert.equal(r.verdict, 'likely');
    assert.ok(r.p < 0.1);
    assert.ok(r.difference > 0.5);
    assert.deepEqual(r.series.weeks, ['2026-12-07', '2026-12-21', '2026-12-28']);
    assert.deepEqual(r.series.work, [0, 67, 67]);
    assert.deepEqual(r.series.hold, [0, 0, 0]);
  });
  test('both up: outside', () => {
    const r = CORE.proofCompare(groups, rows((id, d) => d > START ? 2 : 0), START);
    assert.equal(r.verdict, 'outside');
  });
  test('too few weeks: unclear', () => {
    const r = CORE.proofCompare(groups, rows((id, d) => d > START && groups[id] === 'work' ? 2 : 0).filter(x => x.timestamp < '2026-12-20'), START);
    assert.equal(r.verdict, 'unclear');
    assert.equal(r.reason, 'weeks');
  });
  test('too few questions per group: unclear', () => {
    const small = { q1: 'work', q2: 'work', q5: 'hold', q6: 'hold' };
    const r = CORE.proofCompare(small, rows((id, d) => d > START && small[id] === 'work' ? 2 : 0), START);
    assert.equal(r.verdict, 'unclear');
    assert.equal(r.reason, 'questions');
  });
  test('nothing moves: unclear', () => {
    assert.equal(CORE.proofCompare(groups, rows(() => 1), START).verdict, 'unclear');
  });
  test('result is repeatable', () => {
    const rs = rows((id, d) => d > START && groups[id] === 'work' ? 2 : 0);
    assert.deepEqual(CORE.proofCompare(groups, rs, START), CORE.proofCompare(groups, rs, START));
  });
});

// ---------- Seasonal questions (mirrors tests/test_seasons.py) ----------
const OCC_FILE = require('../data/occasions.json');
const seasonQ = (season, id) => ({ id: id || 'q1', text: 'T', season });

test('easter: three known years (and a fourth)', () => {
  const iso = y => CORE.easter(y).toISOString().slice(0, 10);
  assert.equal(iso(2024), '2024-03-31');
  assert.equal(iso(2025), '2025-04-20');
  assert.equal(iso(2026), '2026-04-05');
  assert.equal(iso(2027), '2027-03-28');
});

test('inSeason: a window inside the year, inclusive at both ends', () => {
  const q = seasonQ({ occasion: 'christmas', from: '10-15', to: '12-24' });
  assert.equal(CORE.inSeason(q, '2026-10-15', OCC_FILE), true);
  assert.equal(CORE.inSeason(q, '2026-12-24', OCC_FILE), true);
  assert.equal(CORE.inSeason(q, '2026-10-14', OCC_FILE), false);
  assert.equal(CORE.inSeason(q, '2026-12-25', OCC_FILE), false);
});

test('inSeason: a window across the year end', () => {
  const q = seasonQ({ occasion: 'back_to_work', from: '12-27', to: '01-31' });
  for (const d of ['2026-12-27', '2026-12-31', '2027-01-01', '2027-01-31']) assert.equal(CORE.inSeason(q, d, OCC_FILE), true, d);
  for (const d of ['2026-12-26', '2027-02-01', '2026-07-01']) assert.equal(CORE.inSeason(q, d, OCC_FILE), false, d);
});

test('inSeason: Easter window is computed per year; no season means all year', () => {
  const q = seasonQ({ occasion: 'easter' });
  assert.equal(CORE.inSeason(q, '2026-04-05', OCC_FILE), true);
  assert.equal(CORE.inSeason(q, '2026-04-06', OCC_FILE), false);
  assert.equal(CORE.inSeason(q, '2025-04-20', OCC_FILE), true);
  assert.equal(CORE.inSeason(q, '2025-04-21', OCC_FILE), false);
  assert.equal(CORE.inSeason({ id: 'x' }, '2026-05-20', OCC_FILE), true);
  assert.equal(CORE.inSeason(seasonQ({ occasion: 'black_friday' }), '2026-11-20', OCC_FILE), true);
});

test('filterInSeason leaves out a question outside its window', () => {
  const qs = [{ id: 'a' }, seasonQ({ occasion: 'christmas', from: '10-15', to: '12-24' }, 'b')];
  assert.deepEqual(CORE.filterInSeason(qs, '2026-03-01', OCC_FILE).map(q => q.id), ['a']);
  assert.deepEqual(CORE.filterInSeason(qs, '2026-11-01', OCC_FILE).map(q => q.id), ['a', 'b']);
});

test('seasonNextStart, seasonSpan and seasonChanges', () => {
  const s = { occasion: 'christmas', from: '10-15', to: '12-24' };
  assert.equal(CORE.seasonNextStart(s, '2026-05-01', OCC_FILE), '2026-10-15');
  assert.equal(CORE.seasonNextStart(s, '2026-12-30', OCC_FILE), '2027-10-15');
  assert.deepEqual(CORE.seasonSpan(s, '2026-11-01', OCC_FILE), { from: '2026-10-15', to: '2026-12-24', open: true });
  assert.deepEqual(CORE.seasonSpan({ occasion: 'back_to_work' }, '2027-01-10', OCC_FILE), { from: '2026-12-27', to: '2027-01-31', open: true });
  const qs = [seasonQ(s, 'a'), { id: 'b' }];
  assert.deepEqual(CORE.seasonChanges(qs, '2026-10-19', OCC_FILE).started.map(q => q.id), ['a']);
  assert.deepEqual(CORE.seasonChanges(qs, '2026-12-28', OCC_FILE).paused.map(q => q.id), ['a']);
  assert.equal(CORE.seasonChanges(qs, '2026-11-20', OCC_FILE).started.length, 0);
});

describe('comparable weeks', () => {
  const wk = (week, cells, models) => ({ week, models: models || { claude: ['m1'], gpt: ['g1'] }, cells });
  const full = (qs, k) => Object.fromEntries(qs.map(q => [q, { claude: [k, 2], gpt: [k, 2] }]));
  const wilson = (k, n) => [Math.max(0, k / n - 0.1), Math.min(1, k / n + 0.1)];
  const base = [wk('2026-W48', full(['q1', 'q2'], 1)), wk('2026-W49', full(['q1', 'q2'], 1))];

  test('isoWeekMonday', () => {
    assert.equal(CORE.isoWeekMonday('2026-W49'), '2026-11-30');
    assert.equal(CORE.isoWeekMonday('2026-W01'), '2025-12-29');
    assert.equal(CORE.isoWeekMonday('x'), null);
  });
  test('no change gives no note', () => {
    const ch = CORE.weekChanges(base, {});
    assert.equal(ch.length, 1);
    assert.equal(ch[0].changed, false);
    assert.equal(CORE.latestChange(ch), null);
  });
  test('an added and a removed question', () => {
    const w = base.concat([wk('2026-W50', full(['q1', 'q3'], 1))]);
    const c = CORE.weekChanges(w, {})[1];
    assert.deepEqual(c.addedQuestions, ['q3']);
    assert.deepEqual(c.removedQuestions, ['q2']);
    assert.deepEqual(CORE.latestChange(CORE.weekChanges(w, {})), { index: 2, week: '2026-W50', questions: 2, engines: 0, models: 0 });
  });
  test('a missing and a new assistant', () => {
    const only = Object.fromEntries(['q1', 'q2'].map(q => [q, { claude: [1, 2] }]));
    const c = CORE.weekChanges(base.concat([wk('2026-W50', only, { claude: ['m1'] })]), {})[1];
    assert.deepEqual(c.missingEngines, ['gpt']);
    assert.equal(c.changed, true);
    const back = CORE.weekChanges([wk('2026-W49', only, { claude: ['m1'] }), base[1]], {})[0];
    assert.deepEqual(back.addedEngines, ['gpt']);
  });
  test('a switched model, but not a missing model name (carried week)', () => {
    const sw = CORE.weekChanges(base.concat([wk('2026-W50', full(['q1', 'q2'], 1), { claude: ['m2'], gpt: ['g1'] })]), {})[1];
    assert.deepEqual(sw.modelChanges, [{ engine: 'claude', from: ['m1'], to: ['m2'] }]);
    const carried = CORE.weekChanges(base.concat([wk('2026-W50', full(['q1', 'q2'], 1), {})]), {})[1];
    assert.equal(carried.changed, false);
  });
  test('carried answers count as present, so a week with only carried cells is no change', () => {
    // A carried cell is a cell without a model; the week still holds both questions.
    const w = base.concat([wk('2026-W50', full(['q1', 'q2'], 1), { gpt: ['g1'] })]);
    assert.equal(CORE.weekChanges(w, {})[1].changed, false);
  });
  test('a seasonal question outside its season is not removed or added', () => {
    const opts = { questions: [{ id: 'q2', season: { occasion: 'christmas' } }], occasions: JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../data/occasions.json'), 'utf8')) };
    // W42 (2026-10-12..18) is partly before 15 Oct, W43 fully in season; q2 only in W43.
    const w = [wk('2026-W41', full(['q1'], 1)), wk('2026-W43', full(['q1', 'q2'], 1)), wk('2026-W44', full(['q1', 'q2'], 1)), wk('2027-W01', full(['q1'], 1))];
    const ch = CORE.weekChanges(w, opts);
    assert.deepEqual(ch.map(c => c.changed), [false, false, false]);
    // Without the season the same data does change.
    assert.deepEqual(CORE.weekChanges(w, {}).map(c => c.changed), [true, false, true]);
  });
  test('trend on the overlapping questions and assistants only', () => {
    const w = [
      wk('2026-W48', { q1: { claude: [1, 2] }, q2: { claude: [0, 2] } }, { claude: ['m'] }),
      wk('2026-W49', { q1: { claude: [2, 2], gpt: [2, 2] }, q2: { claude: [1, 2], gpt: [0, 2] }, q3: { claude: [2, 2] } }, { claude: ['m'], gpt: ['g'] }),
    ];
    const t = CORE.comparableTrend(w, {}, wilson);
    assert.deepEqual(t.questions, ['q1', 'q2']);
    assert.deepEqual(t.engines, ['claude']);
    assert.deepEqual(t.series.map(x => [x.k, x.n, x.rate]), [[1, 4, 25], [3, 4, 75]]);
    // Everything: W49 would count 7 of 12 answers.
  });
  test('the overlap leaves a seasonal question out of the weeks it is closed', () => {
    const opts = { questions: [{ id: 'q2', season: { from: '10-15', to: '12-24' } }], occasions: [] };
    const w = [wk('2026-W30', full(['q1'], 1)), wk('2026-W45', full(['q1', 'q2'], 2))];
    const t = CORE.comparableTrend(w, opts, wilson);
    assert.deepEqual(t.questions, ['q1', 'q2']);
    assert.deepEqual(t.series.map(x => [x.k, x.n]), [[2, 4], [8, 8]]);
  });
  test('no overlap gives null', () => {
    const w = [wk('2026-W48', { q1: { claude: [1, 2] } }), wk('2026-W49', { q2: { claude: [1, 2] } })];
    assert.equal(CORE.comparableTrend(w, {}, wilson), null);
  });
});

describe('compareAudits (website check before / after)', () => {
  const cases = require('./fixtures/audit_compare_cases.json');
  for (const c of cases) {
    test(c.name, () => assert.deepEqual(CORE.compareAudits(c.before, c.after), c.expected));
  }
  test('tolerance is a named constant and can be overridden', () => {
    assert.equal(CORE.AUDIT_TOLERANCE, 3);
    const a = { pages: [{ path: '/a', en: 'a', de: 'a', score: 50, missing: [] }], findings: [] };
    const b = { pages: [{ path: '/a', en: 'a', de: 'a', score: 60, missing: [] }], findings: [] };
    assert.equal(CORE.compareAudits(a, b).overall.verdict, 'better');
    assert.equal(CORE.compareAudits(a, b, 10).overall.verdict, 'same');
  });
  test('missing audits count as empty', () => {
    assert.equal(CORE.compareAudits(null, null).overall.after, 0);
  });
});
