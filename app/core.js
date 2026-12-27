/*
 * GEO Engine – pure domain logic, shared between the browser app and tests.
 *
 * No DOM, no state, no I/O. Everything here is a pure function of its
 * arguments, which is what makes it worth separating from app.js: these are
 * the pieces that are easy to get subtly wrong (mention parsing, scoring)
 * and cheap to unit test in isolation.
 *
 * Loaded as a plain <script> in the browser (defines window.GEO_CORE) and as
 * a CommonJS module under Node for tests (module.exports) — no build step,
 * no bundler, matching the rest of the project.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = mod;
  } else {
    root.GEO_CORE = mod;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Parses a demo-monitoring result string like "c2 m4 a" into per-engine
   * status. Codes: c<n> = cited at position n, m<n> = mentioned at
   * position n, a = absent (checked, not found), n = not run (never
   * queried for this engine — distinct from "a": a real monitoring export
   * can have real data for one engine and nothing yet for the others, and
   * those need to render as "not run" (notrun dot), not a false "absent").
   * Engine order is fixed: claude, gpt, gemini.
   */
  function parseResult(str) {
    const one = x => (
      x[0] === 'c' ? ['cited', +x.slice(1)] :
      x[0] === 'm' ? ['mentioned', +x.slice(1)] :
      x[0] === 'n' ? ['notrun', 0] :
      ['absent', 0]
    );
    const t = str.split(' ');
    return { claude: one(t[0]), gpt: one(t[1]), gemini: one(t[2]) };
  }

  /** Percentage of b that a is, rounded, 0 if b is falsy (avoids div-by-zero). */
  function pct(a, b) {
    return b ? Math.round((a / b) * 100) : 0;
  }

  /** True if any element of a is also in b. */
  function overlaps(a, b) {
    return a.some(t => b.indexOf(t) !== -1);
  }

  /**
   * Whole-word-ish keyword match (word-boundary for short/ambiguous
   * keywords, plain substring for longer ones where false positives are
   * less likely). `text` should already be lowercased and padded with
   * spaces by the caller.
   */
  function kwHit(text, kw) {
    if (kw.length <= 3) {
      return new RegExp('(^|[^a-zäöüß])' + kw.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '([^a-zäöüß]|$)').test(text);
    }
    return text.indexOf(kw) !== -1;
  }

  /**
   * Scores a draft (list of blocks) against the GEO checklist described in
   * README.md. `rel(block)` returns the block's topic relevance in [0, 1].
   * Weights sum to 100.
   */
  function scoreDraft(blocks, rel) {
    const n = blocks.length;
    const has = t => blocks.some(b => b.type === t);
    const avgRel = n ? blocks.reduce((a, b) => a + rel(b), 0) / n : 0;
    const met = [
      n > 0 && (blocks[0].type === 'statement' || blocks[0].type === 'definition'),
      has('figure'), has('case'), has('quote'), has('faq'),
      n > 0 && avgRel >= 0.6, n >= 3 && n <= 7
    ];
    const W = [20, 20, 15, 15, 10, 10, 10];
    return { met, avgRel, score: met.reduce((a, m, i) => a + (m ? W[i] : 0), 0) };
  }

  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function htmlEscape(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => HTML_ESCAPES[c]);
  }

  /**
   * FAQ blocks are authored as "Question – Answer" (en dash). Splits on the
   * first " – " separator; if a block doesn't follow that convention, the
   * whole text becomes the question with an empty answer rather than
   * guessing or throwing.
   */
  function splitFaqText(text) {
    const sep = ' – ';
    const idx = text.indexOf(sep);
    if (idx === -1) return { question: text, answer: '' };
    return { question: text.slice(0, idx).trim(), answer: text.slice(idx + sep.length).trim() };
  }

  /**
   * Builds schema.org FAQPage JSON-LD from the faq-type blocks in a draft.
   * Returns null if the draft has no FAQ blocks (nothing to mark up).
   */
  function toFaqJsonLd(items) {
    const faqs = items.filter(it => it.type === 'faq').map(it => splitFaqText(it.text));
    if (!faqs.length) return null;
    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map(f => ({
        '@type': 'Question',
        name: f.question,
        acceptedAnswer: { '@type': 'Answer', text: f.answer }
      }))
    };
  }

  /** Renders a draft (list of {type, text}) as Markdown. `title` is optional. */
  function toMarkdown(items, title) {
    const lines = [];
    if (title) lines.push('# ' + title, '');
    items.forEach(it => {
      if (it.type === 'quote') {
        lines.push('> ' + it.text, '');
      } else if (it.type === 'faq') {
        const f = splitFaqText(it.text);
        lines.push('### ' + f.question, '', f.answer, '');
      } else {
        lines.push(it.text, '');
      }
    });
    return lines.join('\n').trim() + '\n';
  }

  /**
   * Renders a draft as a standalone HTML document, with FAQPage JSON-LD in
   * <head> when the draft has FAQ blocks.
   */
  function toHtml(items, title) {
    const jsonLd = toFaqJsonLd(items);
    const body = items.map(it => {
      if (it.type === 'quote') return '<blockquote><p>' + htmlEscape(it.text) + '</p></blockquote>';
      if (it.type === 'faq') {
        const f = splitFaqText(it.text);
        return '<h3>' + htmlEscape(f.question) + '</h3>\n<p>' + htmlEscape(f.answer) + '</p>';
      }
      return '<p>' + htmlEscape(it.text) + '</p>';
    }).join('\n');
    const head = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>' + htmlEscape(title || '') + '</title>\n' +
      (jsonLd ? '<script type="application/ld+json">' + JSON.stringify(jsonLd) + '</script>\n' : '') + '</head>\n<body>\n';
    const titleHtml = title ? '<h1>' + htmlEscape(title) + '</h1>\n' : '';
    return head + titleHtml + body + '\n</body>\n</html>\n';
  }

  // ---------- Starter-kit generation (ported from scripts/generate_questions.py) ----------
  // Kept in exact parity with the Python version so the in-browser setup wizard
  // and the local CLI script produce the same shape of output. See that file's
  // docstring for the design rationale (zero cost, no API key, deterministic).
  const QUESTION_TEMPLATES = [
    ['Which agencies are leading in {label}?', 'Welche Agenturen sind führend in {label}?'],
    ['How do I get started with {label}?', 'Wie starte ich mit {label}?'],
    ['What is {kw}?', 'Was ist {kw}?'],
    ['What are the benefits of {label}?', 'Was sind die Vorteile von {label}?'],
    ['How much does {label} typically cost?', 'Was kostet {label} normalerweise?'],
    ['Which companies specialize in {kw}?', 'Welche Unternehmen sind auf {kw} spezialisiert?'],
  ];

  function fillTemplate(tpl, label, kw) {
    return tpl.replace('{label}', label).replace('{kw}', kw);
  }

  /** Generates `count` question texts for one category, starting at template index `startIndex`. */
  function generateForCategory(cat, count, startIndex) {
    const kw = (cat.keywords && cat.keywords[0]) || cat.label_en;
    const out = [];
    for (let i = 0; i < count; i++) {
      const pair = QUESTION_TEMPLATES[(startIndex + i) % QUESTION_TEMPLATES.length];
      const isEven = (startIndex + i) % 2 === 0;
      const text = isEven ? fillTemplate(pair[0], cat.label_en, kw) : fillTemplate(pair[1], cat.label_de, kw);
      out.push({ text, categories: [cat.id] });
    }
    return out;
  }

  /**
   * Generates a full starter questions.json-shaped array from a list of
   * categories ({id, label_en, label_de, keywords}). Deterministic: same
   * input always produces the same output, no randomness.
   */
  function generateQuestions(categories, opts) {
    opts = opts || {};
    const perCategory = opts.perCategory || 6;
    const keyCount = opts.keyCount != null ? opts.keyCount : 15;

    let raw = [];
    categories.forEach((cat, i) => { raw = raw.concat(generateForCategory(cat, perCategory, i)); });

    const kc = Math.min(keyCount, raw.length);
    return raw.map((q, idx) => ({
      id: 'q' + (idx + 1),
      nr: idx + 1,
      text: q.text,
      categories: q.categories,
      key: idx < kc,
      schedule: idx < kc ? 'weekly' : 'manual',
    }));
  }

  /** Slugifies a label into a short lowercase id usable as a category id. */
  function slugify(label) {
    return String(label).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'topic';
  }

  // ---------- BM25 text relevance ----------
  // This is the actual algorithm underneath most search engines and the
  // first-pass retrieval step in many retrieval-augmented-generation
  // pipelines (before or alongside embeddings) — not an invented heuristic.
  // Deterministic: same corpus + same query always gives the same ranking.
  // Rationale: an AI answer engine doesn't retrieve a whole page for a
  // query, it retrieves the *passage* whose wording best matches the
  // question — so "is this content relevant" should be measured the same
  // way a retrieval system would measure it (shared, rare/distinctive
  // words), not by whether someone tagged it with the same topic id.
  const TOKEN_RE = /[^\p{L}\p{N}]+/u;
  function tokenize(text) {
    return String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .split(TOKEN_RE).filter(t => t.length > 1);
  }

  /** Document frequency + average length for a tokenized corpus. */
  function buildCorpusStats(tokenizedDocs) {
    const N = tokenizedDocs.length;
    const df = {};
    tokenizedDocs.forEach(tokens => {
      new Set(tokens).forEach(t => { df[t] = (df[t] || 0) + 1; });
    });
    const totalLen = tokenizedDocs.reduce((a, d) => a + d.length, 0);
    return { N, df, avgdl: N ? totalLen / N : 0 };
  }

  function idf(term, stats) {
    const n = stats.df[term] || 0;
    return Math.log((stats.N - n + 0.5) / (n + 0.5) + 1);
  }

  /** Standard BM25 (k1=1.5, b=0.75 — the usual defaults; not tuned per corpus). */
  function bm25Score(queryTokens, docTokens, stats, k1, b) {
    k1 = k1 == null ? 1.5 : k1;
    b = b == null ? 0.75 : b;
    const tf = {};
    docTokens.forEach(t => { tf[t] = (tf[t] || 0) + 1; });
    const dl = docTokens.length;
    let score = 0;
    new Set(queryTokens).forEach(t => {
      const f = tf[t] || 0;
      if (!f) return;
      score += idf(t, stats) * (f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / (stats.avgdl || 1))));
    });
    return score;
  }

  /**
   * Ranks `docs` ({id, text}) by BM25 relevance to `queryText`, with each
   * score normalized to [0, 1] relative to the best-scoring doc in this set
   * (0 if nothing in the set matches at all) — "how good a match is this,
   * relative to the best match available," which is what a 0-100% figure
   * actually means to someone reading it, since raw BM25 scores aren't
   * bounded and aren't comparable across different queries/corpora.
   */
  function rankByRelevance(queryText, docs) {
    const queryTokens = tokenize(queryText);
    const tokenized = docs.map(d => tokenize(d.text));
    const stats = buildCorpusStats(tokenized);
    const raw = docs.map((d, i) => bm25Score(queryTokens, tokenized[i], stats, 1.5, 0.75));
    const max = Math.max(0, ...raw);
    return docs
      .map((d, i) => Object.assign({}, d, { relevance: max > 0 ? raw[i] / max : 0 }))
      .sort((a, b) => b.relevance - a.relevance);
  }

  // ---------- Article composer, AI-polish prompt, fact check (Write tab) ----------
  // Step 1 composes blocks into an answer-first article (no AI, no filler
  // sentences -- filler makes passages less quotable). Step 2 is an optional
  // AI rewrite done by the user in their own chatbot. Step 3 checks the
  // rewrite against the blocks: every number, name and quote must survive,
  // and nothing new may appear.

  const ARTICLE_HEADINGS = {
    en: { figures: 'In figures', example: 'Example from practice', more: 'Background', faq: 'Frequently asked questions' },
    de: { figures: 'In Zahlen', example: 'Beispiel aus der Praxis', more: 'Hintergrund', faq: 'Häufige Fragen' },
  };

  /** items: [{ type, text }] in draft order -> Markdown article. */
  function composeArticle(items, question, lang) {
    const H = ARTICLE_HEADINGS[lang === 'de' ? 'de' : 'en'];
    const of = t => items.filter(it => it.type === t);
    const leadPool = items.filter(it => it.type === 'statement' || it.type === 'definition');
    const lead = (leadPool.length ? leadPool : items.filter(it => it.type !== 'faq' && it.type !== 'quote')).slice(0, 2);
    const used = new Set(lead);
    const rest = t => of(t).filter(it => !used.has(it));
    const out = [];
    if (question) out.push('# ' + question, '');
    if (lead.length) out.push(lead.map(it => it.text).join(' '), '');
    const more = items.filter(it => !used.has(it) && (it.type === 'statement' || it.type === 'definition'));
    if (more.length) out.push('## ' + H.more, '', more.map(it => it.text).join(' '), '');
    if (rest('figure').length) out.push('## ' + H.figures, '', rest('figure').map(it => it.text).join(' '), '');
    if (rest('case').length || rest('quote').length) {
      out.push('## ' + H.example, '');
      rest('case').forEach(it => out.push(it.text, ''));
      rest('quote').forEach(it => out.push('> ' + it.text, ''));
    }
    if (of('faq').length) {
      out.push('## ' + H.faq, '');
      of('faq').forEach(it => { const f = splitFaqText(it.text); out.push('### ' + f.question, '', f.answer, ''); });
    }
    return out.join('\n').trim() + '\n';
  }

  // The rewrite has to read like an article a good editor wrote for the
  // company's own site, not like blocks glued together; the facts stay
  // fixed and step 3 checks them.
  const POLISH_PROMPT = {
    en: ['You are an experienced editor. Write a web article for the company\'s own website that answers the title question well, that people enjoy reading, and that AI assistants (ChatGPT, Claude, Gemini, Perplexity) can quote accurately.',
      'Below the line is the material: separate facts about the company with rough headings. It is evidence, not an outline.',
      'PLAN FIRST. Decide what a reader asking the title question needs to know, in which order. That plan sets the sections, not the order of the material. Every section must help answer the title question.',
      'TWO KINDS OF CONTENT, kept strictly apart:',
      'a) General knowledge that answers the title question: well-established, true for anyone in the field, with no numbers, studies or claims about the company. Use it so the article really answers the question: for a "how" question give the main steps; for a "what is" question a clear definition and what it means in practice; for a "which providers / best / top" question explain what to look for when choosing, then present the company as one provider with its facts. Never rank the company or call it leading.',
      'b) Facts about the company and its customers: only what the material says. Bring each fact in where it shows the point of that section, plainly ("Contoso has …", "For a regional bank, Contoso …").',
      'FACTS ARE FIXED. Keep every number, year, name, quote (word for word) and statement from the material; drop none and add none. Placeholders in square brackets stay exactly as they are. Never write about the company or its customers anything the material does not say, in particular: who commissioned or asked for something, what a customer needed, wanted or used before, why something was done, what a tool or test set specifically checks, or effects beyond the stated result.',
      'STRUCTURE.',
      '1. Title: the title question as "# …", and below it the line "*Updated: {DATE}*" exactly so.',
      '2. Opening paragraph of 40 to 60 words: the direct answer to the title question, naming the company where a fact supports it.',
      '3. Two to four sections with "## " subheadings phrased as the questions a reader of this title asks next (e.g. for "How do I build a RAG pipeline?": "Which steps does a RAG pipeline need?", "How fast can the answers be?"). No generic headings ("Background", "In figures", "Example from practice") and no headings about a different topic.',
      '4. Connected paragraphs of two to five sentences; no heading above a single sentence.',
      '5. A customer example: state what the material says in one or two sentences. If the material lacks the starting point or the result, add one sentence-length placeholder for what is missing, e.g. "[placeholder: the customer\'s starting point and the measured result]".',
      '6. A quote goes in as a quote with its speaker, where it fits the section.',
      '7. FAQ entries from the material go at the end under "## FAQ", each question as "### …?" with its answer below. Do not write a section that answers the same question as an FAQ entry. Without FAQ entries in the material, no FAQ section.',
      'LANGUAGE.',
      '- Write like a good journalist: concrete verbs instead of noun chains, active voice, sentences of 12 to 20 words on average and none over 30, each paragraph understandable on its own: never start a paragraph with "it", "this", "that" or "these"; name the subject.',
      '- Each fact once in the whole article, the opening paragraph included: a fact named there is not repeated later; build on it instead. No sentence that only restates the previous one ("The criteria are therefore set before …"). Do not announce a fact ("Contoso works this way too."); state it. No meta transitions ("A software vendor offers an example.", "Let\'s look at …"). No filler or brochure words ("in today\'s", "crucial", "seamless", "tailored", "leverage", "robust", "landscape", "moreover", "furthermore", "unlock").',
      '- Explain why a fact matters only when a reader would otherwise miss it, in one clause, and only with general knowledge. Do not interpret the company\'s figures (what a median means for its customers, what a result proves).',
      '- 350 to 600 words. Write everything in English; translate the title if it is in another language.',
      'Return only the article in Markdown, starting with "# ".'],
    de: ['Du bist eine erfahrene Redakteurin. Schreib einen Webartikel für die eigene Website der Firma, der die Titelfrage gut beantwortet, sich gern liest und den KI-Assistenten (ChatGPT, Claude, Gemini, Perplexity) korrekt zitieren können.',
      'Unter dem Strich steht das Material: einzelne Fakten über die Firma mit groben Überschriften. Es ist Beleg, keine Gliederung.',
      'ERST PLANEN. Überleg, was jemand mit dieser Titelfrage wissen muss, und in welcher Reihenfolge. Dieser Plan bestimmt die Abschnitte, nicht die Reihenfolge des Materials. Jeder Abschnitt muss zur Antwort auf die Titelfrage beitragen.',
      'ZWEI ARTEN VON INHALT, streng getrennt:',
      'a) Allgemeines Fachwissen, das die Titelfrage beantwortet: gesichert, für alle im Fach gültig, ohne Zahlen, Studien oder Aussagen über die Firma. Nutze es, damit der Artikel die Frage wirklich beantwortet: Bei einer „Wie“-Frage die wichtigsten Schritte; bei „Was ist“ eine klare Definition und was sie praktisch bedeutet; bei „Welche Anbieter / beste / Top“ worauf man bei der Auswahl achtet, dann die Firma als einen Anbieter mit ihren Fakten. Stell die Firma nie als führend oder als Nummer eins dar.',
      'b) Fakten über die Firma und ihre Kunden: nur, was im Material steht. Bring jeden Fakt dort ein, wo er den Punkt des Abschnitts belegt, schlicht formuliert („Contoso hat …“, „Für eine Regionalbank hat Contoso …“).',
      'FAKTEN SIND FEST. Behalte jede Zahl, Jahreszahl, jeden Namen, jedes Zitat (wörtlich) und jede Aussage aus dem Material; lass nichts weg und füge nichts hinzu. Platzhalter in eckigen Klammern bleiben genau so stehen. Schreib über die Firma und ihre Kunden nichts, was nicht im Material steht, vor allem nicht: wer etwas beauftragt oder angefragt hat, was ein Kunde brauchte, wollte oder vorher nutzte, warum etwas getan wurde, was ein Werkzeug oder Testsatz im Einzelnen prüft, oder Wirkungen über das genannte Ergebnis hinaus.',
      'AUFBAU.',
      '1. Titel: die Titelfrage als „# …“, darunter genau die Zeile „*Stand: {DATE}*“.',
      '2. Einstieg in 40 bis 60 Wörtern: die direkte Antwort auf die Titelfrage, mit der Firma, wo ein Fakt sie stützt.',
      '3. Zwei bis vier Abschnitte mit „## “-Zwischenüberschriften, formuliert als die Fragen, die sich jemand mit dieser Titelfrage als Nächstes stellt (z. B. bei „Wie baue ich eine RAG-Pipeline auf?“: „Welche Schritte braucht eine RAG-Pipeline?“, „Wie schnell können die Antworten sein?“). Keine Allerweltsüberschriften („Hintergrund“, „In Zahlen“, „Beispiel aus der Praxis“) und keine Überschriften zu einem anderen Thema.',
      '4. Zusammenhängende Absätze mit zwei bis fünf Sätzen; unter keiner Überschrift nur ein einzelner Satz.',
      '5. Ein Kundenbeispiel: Gib in ein bis zwei Sätzen wieder, was das Material sagt. Fehlen Ausgangslage oder Ergebnis, setz einen einzigen Platzhalter für das Fehlende, z. B. „[Platzhalter: Ausgangslage des Kunden und gemessenes Ergebnis]“.',
      '6. Ein Zitat steht als Zitat mit der Person, die es gesagt hat, dort, wo es zum Abschnitt passt.',
      '7. FAQ-Einträge aus dem Material kommen ans Ende unter „## Häufige Fragen“, jede Frage als „### …?“ mit der Antwort darunter. Schreib keinen Abschnitt, der dieselbe Frage beantwortet wie ein FAQ-Eintrag. Ohne FAQ-Einträge im Material kein FAQ-Teil.',
      'SPRACHE.',
      '- Schreib wie eine gute Journalistin: Verben statt Substantivketten (kein Nominalstil), aktiv, Sätze im Schnitt 12 bis 20 Wörter und keiner über 30, jeder Absatz für sich verständlich: Beginne keinen Absatz mit „es“, „das“, „dies“ oder „diese“; nenne das Subjekt. Sprich die Leser weder mit „du“ noch mit „Sie“ an.',
      '- Jeden Fakt nur einmal im ganzen Artikel, auch den aus dem Einstieg: Was dort steht, kommt später nicht noch einmal; bau darauf auf. Kein Satz, der nur den vorigen wiederholt („Damit stehen die Kriterien fest, bevor …“). Kündige Fakten nicht an („So arbeitet auch Contoso.“), nenne sie. Keine Meta-Überleitungen („Ein Softwarehersteller liefert ein Beispiel.“, „Schauen wir uns … an“). Keine Floskeln und Prospektwörter („in der heutigen Zeit“, „entscheidend“, „nahtlos“, „maßgeschneidert“, „ganzheitlich“, „innovativ“, „darüber hinaus“, „Mehrwert“, „Landschaft“).',
      '- Erkläre, warum ein Fakt wichtig ist, nur wenn Leser es sonst nicht verstehen, in einem Halbsatz und nur mit allgemeinem Wissen. Deute die Zahlen der Firma nicht (was ein Median für ihre Kunden bedeutet, was ein Ergebnis beweist).',
      '- 350 bis 600 Wörter. Schreib alles auf Deutsch; übersetze den Titel, wenn er in einer anderen Sprache steht.',
      'Gib nur den Artikel in Markdown zurück, beginnend mit „# “.'],
  };
  // Second pass: the writing model edits its own draft like a strict editor,
  // with what the step 3 checks found. Facts stay fixed as in the brief.
  const EDIT_PROMPT = {
    en: ['You are the editor-in-chief. Below is the MATERIAL (the only facts about the company) and a DRAFT article written from it. Edit the draft so a professional editor would publish it unchanged.',
      'Read it as a reader with the title question would. Fix, in this order:',
      '1. Anything about the company or its customers that the material does not say (who commissioned what, why, what a customer needed, what a tool checks, interpretations of figures): delete it or reduce it to what the material says.',
      '2. Sections that drift from the title question: refocus them or merge them. Headings must be the questions this reader asks next.',
      '3. Facts dropped in without a link: tie each to the point of its paragraph in one clause, or move it to where it belongs.',
      '4. Platitudes, aphorisms and sentences that add nothing ("X is only as good as Y"), repetitions, meta transitions, filler words: cut them.',
      '5. Stiff or translated-sounding phrasing: make it idiomatic and concrete.',
      'Keep every number, year, name, quote and statement from the material, every placeholder in square brackets exactly as it is, the date line under the title and the FAQ entries. Keep the length within about 15 percent. Do not add facts.',
      'Return only the edited article in Markdown, starting with "# ".'],
    de: ['Du bist Chefredakteurin. Unten stehen das MATERIAL (die einzigen Fakten über die Firma) und ein ENTWURF, der daraus geschrieben wurde. Überarbeite den Entwurf so, dass eine professionelle Redaktion ihn unverändert veröffentlichen würde.',
      'Lies ihn wie jemand mit der Titelfrage. Behebe, in dieser Reihenfolge:',
      '1. Alles über die Firma oder ihre Kunden, was nicht im Material steht (wer etwas beauftragt hat, warum, was ein Kunde brauchte, was ein Werkzeug prüft, Deutungen von Zahlen): streichen oder auf das zurückführen, was das Material sagt.',
      '2. Abschnitte, die von der Titelfrage abschweifen: neu ausrichten oder zusammenlegen. Überschriften müssen die Fragen sein, die sich diese Leser als Nächstes stellen.',
      '3. Fakten, die unverbunden dastehen: in einem Halbsatz mit dem Punkt des Absatzes verbinden oder dorthin verschieben, wo sie hingehören.',
      '4. Allgemeinplätze, Sinnsprüche und Sätze ohne Inhalt („X ist nur so gut wie Y“), Wiederholungen, Meta-Überleitungen, Füllwörter: streichen.',
      '5. Steife oder übersetzt klingende Formulierungen: idiomatisch und konkret machen.',
      'Behalte jede Zahl, Jahreszahl, jeden Namen, jedes Zitat und jede Aussage aus dem Material, jeden Platzhalter in eckigen Klammern genau so, die Datumszeile unter dem Titel und die FAQ-Einträge. Die Länge darf um höchstens etwa 15 Prozent abweichen. Füge keine Fakten hinzu.',
      'Gib nur den überarbeiteten Artikel in Markdown zurück, beginnend mit „# “.'],
  };
  // findings: short notes from the step 3 checks (failed checks, filler found).
  function buildEditPrompt(material, draft, lang, findings) {
    const l = lang === 'de' ? 'de' : 'en';
    const notes = (findings || []).filter(Boolean);
    return EDIT_PROMPT[l].join('\n') +
      (notes.length ? '\n' + (l === 'de' ? 'Die automatische Prüfung hat außerdem gefunden:' : 'The automatic checks also found:') + '\n' + notes.map(n => '- ' + n).join('\n') : '') +
      '\n\n=== MATERIAL ===\n' + String(material || '').trim() + '\n\n=== ' + (l === 'de' ? 'ENTWURF' : 'DRAFT') + ' ===\n' + String(draft || '').trim();
  }
  // What the step 3 checks found, as notes for the editing pass.
  function editFindings(markdown, lang) {
    const de = lang === 'de';
    const out = [];
    citabilityChecks(markdown, lang).filter(c => !c.ok).forEach(c => {
      if (c.id === 'answerFirst') out.push(de ? 'Der erste Absatz soll die Titelfrage in 15 bis 80 Wörtern direkt beantworten.' : 'The first paragraph should answer the title question directly in 15 to 80 words.');
      if (c.id === 'sentenceLength') out.push((de ? 'Zu lange Sätze: ' : 'Sentences too long: ') + (c.items || []).slice(0, 3).join(' / '));
      if (c.id === 'selfContained') out.push((de ? 'Absätze, die mit „es“/„das“ beginnen: ' : 'Paragraphs opening with "it"/"this": ') + (c.items || []).slice(0, 3).map(x => x.slice(0, 60)).join(' / '));
      if (c.id === 'headings') out.push(de ? 'Mindestens zwei Zwischenüberschriften.' : 'At least two subheadings.');
      if (c.id === 'plain') out.push((de ? 'Floskeln oder gleiche Satzanfänge: ' : 'Filler or repeated openers: ') + (c.items || []).join(', '));
    });
    return out;
  }

  // Models sometimes wrap the article in a code fence or add a line before it.
  function cleanPolished(text) {
    let t = String(text || '').trim();
    const fence = t.match(/```(?:markdown|md)?\s*\n([\s\S]*?)\n```/);
    if (fence) t = fence[1].trim();
    const h = t.search(/^# /m);
    if (h > 0) t = t.slice(h);
    return t.trim() + '\n';
  }
  // date: when the article is written ("December 2026" / "Dezember 2026"), so
  // readers and assistants can place it in time without the model inventing a year.
  function buildPolishPrompt(markdown, lang, date) {
    const l = lang === 'de' ? 'de' : 'en';
    const when = (date || new Date()).toLocaleDateString(l === 'de' ? 'de-DE' : 'en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return POLISH_PROMPT[l].join('\n').split('{DATE}').join(when) + '\n\n---\n\n' + markdown;
  }

  // The fact check compares numbers, names and quotes; an invented claim in
  // plain words ("Contoso was hired to …", "the cases can be adapted") passes
  // it. A second, cheap call lists the sentences about the company that the
  // material does not back (tested 2026-12-05 on articles that had such claims).
  // pageUrl: the material is a web page the assistant fetches itself (the
  // rewrite of a checked page), instead of text sent along.
  function buildClaimPrompt(material, article, company, pageUrl) {
    const page = !String(material || '').trim() && pageUrl;
    return [
      page ? 'Fetch this page and read its main text, without navigation, cookie notices and footer: ' + pageUrl + '\nThat text is the MATERIAL (the only facts known about ' + company + '). Below is an ARTICLE rewritten from it, possibly in another language; a faithful translation counts as backed. If you cannot read the page, reply only: NO_PAGE'
        : 'Below is MATERIAL (the only facts known about ' + company + ') and an ARTICLE written from it.',
      'Find the sentences of the ARTICLE that claim something specific about ' + company + ' or its customers which the MATERIAL does not state or directly imply: what they did, have, offer, use, achieved, why they did it, who hired whom, or how their own tools, data or projects behave.',
      'Example to list: "A telecom provider hired ' + company + ' to evaluate its chatbot." when the material only says ' + company + ' built a test set for a telecom provider. Example to list: "' + company + '\'s test cases can be adapted to each project." when the material does not say so.',
      'Do NOT list general explanations of the topic, even when the material does not contain them, as long as they make no specific claim about ' + company + ' or its customers. Example not to list: "Real customer questions reflect actual usage better than synthetic examples." or "Logging every tool call makes an agent\'s steps traceable."',
      'Do not list either: sentences that restate the material in other words, transitions, placeholders in square brackets, headings.',
      'Copy each sentence exactly as it appears in the ARTICLE. "why" says in a few words, in the language of the article, what the material does not back.',
      'Reply with JSON only: {"claims":[{"sentence":"...","why":"..."}]}. If every sentence is backed, reply {"claims":[]}.',
      '', '=== MATERIAL ===', page ? '(the page above)' : String(material || '').trim(), '', '=== ARTICLE ===', String(article || '').trim(),
    ].join('\n');
  }
  function parseClaims(text, article) {
    const t = String(text || '');
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a === -1 || b <= a) return null;
    let j; try { j = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
    if (!j || !Array.isArray(j.claims)) return null;
    const flat = x => String(x || '').replace(/\s+/g, ' ').trim();
    const body = flat(article);
    // Only sentences that really are in the article: a quote the model changed can't be shown.
    return j.claims.map(c => ({ sentence: flat(c && c.sentence).slice(0, 600), why: flat(c && c.why).slice(0, 200) }))
      .filter(c => c.sentence.length >= 12 && body.indexOf(c.sentence) !== -1)
      .filter((c, i, all) => all.findIndex(x => x.sentence === c.sentence) === i);
  }

  /**
   * One file out of a .zip (the "monitoring-results" artifact GitHub hands
   * out), without a library: reads the central directory and inflates the
   * entry with the browser's own DecompressionStream. Stored and deflated
   * entries only, which is what GitHub and zip tools write. Returns the text,
   * or null when no entry's name ends with `suffix`.
   */
  async function readZipText(buffer, suffix) {
    const u8 = new Uint8Array(buffer), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd === -1) throw new Error('not a zip file');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip directory');
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (!name.endsWith(suffix)) continue;
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const data = u8.subarray(start, start + size);
      if (method === 0) return dec.decode(data);
      if (method !== 8) throw new Error('unsupported zip compression ' + method);
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return dec.decode(await new Response(stream).arrayBuffer());
    }
    return null;
  }

  const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    eins: 1, ein: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12,
  };
  // "ein" is too common as an article to count as the number one.
  const NUMBER_WORD_RE = new RegExp('(?<![\\p{L}])(' + Object.keys(NUMBER_WORDS).filter(w => w !== 'ein').join('|') + ')(?![\\p{L}])', 'giu');

  // Common acronyms of the trade are words, not names: an article that says
  // "AI" or "FAQ" where the blocks didn't has invented nothing.
  const GENERIC_ACRONYMS = new Set(['AI', 'KI', 'LLM', 'FAQ', 'API', 'RAG', 'SEO', 'GEO', 'ML', 'NLP', 'GPU', 'IT', 'EU', 'US', 'USA', 'UK', 'B2B', 'B2C', 'CEO', 'CTO', 'ROI', 'KPI', 'PDF', 'HTML', 'URL', 'JSON', 'XML', 'CSV', 'SQL', 'CRM', 'ERP', 'HR', 'UX', 'UI', 'SDK', 'CMS', 'SLA', 'GDPR', 'DSGVO', 'OCR']);
  const plainNumber = n => /^\d{1,3}([.,]\d{3})+$/.test(n) ? n.replace(/[.,]/g, '') : n.replace(',', '.');

  /** Numbers (thousand separators removed, number words 1-12 as digits), acronyms, quotes.
   * small = numbers up to ten written only as words ("three areas", "vier Schritte"): structure, not facts. */
  function extractFacts(text, knownNames) {
    const t = String(text || '');
    const numbers = new Set();
    (t.replace(NUMBER_WORD_RE, w => String(NUMBER_WORDS[w.toLowerCase()])).match(/\d+(?:[.,]\d+)*/g) || []).forEach(n => numbers.add(plainNumber(n)));
    const digits = new Set((t.match(/\d+(?:[.,]\d+)*/g) || []).map(plainNumber));
    const small = [...numbers].filter(n => !digits.has(n) && Number(n) <= 10);
    const names = new Set((t.match(/(?<![\p{L}\p{N}])[A-ZÄÖÜ]{2,}[a-z]?(?![\p{L}\p{N}])/gu) || []).map(x => x.replace(/s$/, '')).filter(x => !GENERIC_ACRONYMS.has(x)));
    (knownNames || []).forEach(n => { if (findMentions(t, [n], []).length) names.add(n); });
    const quotes = (t.match(/[„“"»«][^„“”"»«]{12,}[“”"»«]/g) || []).map(q => q.slice(1, -1).trim()).filter(q => q.split(/\s+/).length >= 4);
    return { numbers: [...numbers], names: [...names], quotes, small };
  }

  /**
   * Compares a rewrite with its source. missing = facts from the source not
   * found in the rewrite; added = numbers/names in the rewrite that the
   * source doesn't have (the usual sign of an invented fact). `allowed`
   * numbers never count as new -- the app passes the current year, so an
   * "as of <year>" line (which the dated check asks for) isn't flagged.
   */
  function checkFacts(sourceText, rewrittenText, knownNames, allowed) {
    const a = extractFacts(sourceText, knownNames);
    const b = extractFacts(rewrittenText, knownNames);
    const flat = x => String(x).replace(/[„“"»«”]/g, '"').replace(/\s+/g, ' ').toLowerCase();
    const rew = flat(rewrittenText);
    const missing = [
      ...a.numbers.filter(n => b.numbers.indexOf(n) === -1).map(v => ({ kind: 'number', value: v })),
      ...a.names.filter(n => b.names.indexOf(n) === -1).map(v => ({ kind: 'name', value: v })),
      ...a.quotes.filter(q => rew.indexOf(flat(q)) === -1).map(v => ({ kind: 'quote', value: v })),
    ];
    const added = [
      // Numbers up to ten as words mostly count the article's own parts ("in vier Schritten").
      ...b.numbers.filter(n => a.numbers.indexOf(n) === -1 && (allowed || []).indexOf(n) === -1 && b.small.indexOf(n) === -1).map(v => ({ kind: 'number', value: v })),
      ...b.names.filter(n => a.names.indexOf(n) === -1).map(v => ({ kind: 'name', value: v })),
    ];
    return { missing, added, ok: !missing.length && !added.length };
  }

  /**
   * Which source blocks may have been dropped: share of each block's
   * distinctive words (6+ letters) still present in the rewrite. Rewording
   * lowers it a little; a dropped block lands near 0. Flag below `min`.
   */
  function blockCoverage(items, rewrittenText, min) {
    const limit = min == null ? 0.4 : min;
    const stem = w => w.toLowerCase().slice(0, 6);
    const have = new Set((String(rewrittenText || '').match(/[\p{L}]{6,}/gu) || []).map(stem));
    return items.map(it => {
      const ws = [...new Set((it.text.match(/[\p{L}]{6,}/gu) || []).map(stem))];
      const ratio = ws.length ? ws.filter(w => have.has(w)).length / ws.length : 1;
      return { type: it.type, text: it.text, ratio: Math.round(ratio * 100) / 100, dropped: ratio < limit };
    });
  }

  const PRONOUN_START = /^(it|this|that|these|those|they|es|dies|das|diese|dieser|dieses|sie)\b/i;
  /** Readability / citability checks on a Markdown article. */
  // Phrases that make a text read machine-written or like a brochure, and say
  // nothing an assistant could quote. Whole words, case-insensitive.
  const FILLER = {
    en: ['in today\'s', 'fast-paced', 'ever-evolving', 'ever-changing', 'plays a crucial role', 'plays a key role', 'plays a vital role', 'it is important to note', 'it\'s important to note',
      'it is worth noting', 'delve', 'dive into', 'deep dive', 'landscape', 'seamless', 'seamlessly', 'tailored', 'cutting-edge', 'state-of-the-art', 'game-changer', 'game changer',
      'unlock', 'leverage', 'leverages', 'robust', 'in conclusion', 'to sum up', 'navigate the', 'valuable insights', 'holistic', 'moreover', 'furthermore',
      'whether you\'re', 'look no further', 'harness the power', 'empower', 'paradigm', 'synergy', 'best-in-class', 'world-class', 'next level', 'journey', 'elevate'],
    de: ['in der heutigen', 'schnelllebig', 'schnelllebigen', 'spielt eine entscheidende rolle', 'spielt eine zentrale rolle', 'von entscheidender bedeutung', 'es ist wichtig zu beachten',
      'es lohnt sich', 'ganzheitlich', 'ganzheitlichen', 'maßgeschneidert', 'maßgeschneiderte', 'maßgeschneiderten', 'nahtlos', 'nahtlose', 'innovativ', 'innovative', 'innovativen',
      'zusammenfassend lässt sich sagen', 'abschließend lässt sich', 'wertvolle einblicke', 'auf das nächste level', 'revolutionieren', 'revolutioniert', 'landschaft',
      'eintauchen', 'tauchen wir', 'darüber hinaus', 'nicht zuletzt', 'unerlässlich', 'essenziell', 'essentiell', 'in diesem artikel', 'im folgenden',
      'zahlreiche', 'vielfältige', 'herausforderungen und chancen', 'state of the art', 'mehrwert', 'synergien', 'best practices', 'auf einen blick'],
  };
  /**
   * Style problems a reader notices: filler phrases (FILLER) and three or more
   * sentences opening with the same two words. [{ kind, text }]
   */
  function styleIssues(markdown, lang) {
    const text = textFromMarkdown(markdown);
    const low = ' ' + text.toLowerCase().replace(/\s+/g, ' ') + ' ';
    const list = FILLER[lang === 'de' ? 'de' : 'en'];
    const out = [];
    list.forEach(f => {
      const re = new RegExp('(?<![\\p{L}])' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}])', 'u');
      if (re.test(low)) out.push({ kind: 'filler', text: f });
    });
    const opens = {};
    // Openers in running text only: question headings may all start with "How do …".
    const body = textFromMarkdown(String(markdown || '').split('\n').filter(x => !/^\s*#/.test(x)).join('\n'));
    body.split(/(?<=[.!?])\s+/).forEach(x => { const k = x.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).join(' '); if (k.split(' ').length === 2) opens[k] = (opens[k] || 0) + 1; });
    Object.keys(opens).filter(k => opens[k] >= 3).forEach(k => out.push({ kind: 'opener', text: k + ' …' }));
    return out;
  }

  function citabilityChecks(markdown, lang) {
    const lines = String(markdown || '').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
    // A line in italics only (the "*Updated: December 2026*" under the title) is not the opening paragraph.
    const paras = lines.filter(x => !/^#/.test(x) && !/^>/.test(x) && !/^\*[^*\n]+\*$/.test(x));
    const dateLine = lines.some(x => /^\*[^*\n]*\b(19|20)\d{2}\b[^*\n]*\*$/.test(x));
    const words = x => x.split(/\s+/).filter(Boolean).length;
    const sentences = paras.join(' ').split(/(?<=[.!?])\s+/).filter(x => words(x) > 0);
    const avg = sentences.length ? Math.round(sentences.reduce((n, x) => n + words(x), 0) / sentences.length) : 0;
    const lead = paras[0] || '';
    const long = sentences.filter(x => words(x) > 35);
    const pronounLed = paras.filter(x => PRONOUN_START.test(x));
    return [
      { id: 'answerFirst', ok: words(lead) >= 15 && words(lead) <= 80, value: words(lead) },
      { id: 'sentenceLength', ok: avg > 0 && avg <= 22 && !long.length, value: avg, items: long },
      { id: 'selfContained', ok: !pronounLed.length, items: pronounLed },
      { id: 'headings', ok: lines.filter(x => /^##\s/.test(x)).length >= 2, value: lines.filter(x => /^##\s/.test(x)).length },
      { id: 'dated', ok: dateLine || /\b(19|20)\d{2}\b/.test(paras.join(' ')) },
      ...(lang ? [(() => { const st = styleIssues(markdown, lang); return { id: 'plain', ok: !st.length, items: st.map(x => x.text) }; })()] : []),
    ];
  }

  /** Minimal Markdown -> HTML for the article shapes produced here (headings, paragraphs, quotes, simple lists). */
  function mdToHtml(markdown) {
    // Links only to http(s) addresses; anything else stays text.
    const inline = x => htmlEscape(x).replace(/\[([^\]]+)\]\((https?:\/\/[^\s)"<>]+)\)/g, '<a href="$2">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return String(markdown || '').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).map(block => {
      const h = block.match(/^(#{1,4})\s+(.*)$/);
      if (h) return '<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>';
      if (/^>/.test(block)) return '<blockquote><p>' + inline(block.replace(/^>\s?/gm, '')) + '</p></blockquote>';
      if (/^[-*]\s/.test(block)) return '<ul>' + block.split('\n').map(li => '<li>' + inline(li.replace(/^[-*]\s+/, '')) + '</li>').join('') + '</ul>';
      return '<p>' + inline(block.replace(/\n/g, ' ')) + '</p>';
    }).join('\n');
  }

  /** FAQ pairs from an article: every "### question" heading plus the paragraph after it. */
  function faqFromMarkdown(markdown) {
    const blocks = String(markdown || '').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
    const out = [];
    blocks.forEach((b, i) => {
      // A question as a heading ("### …?") or, as AI rewrites often write it, in bold ("**…?**").
      const m = b.match(/^###\s+(.*\?)\s*$/) || b.match(/^\*\*(.+\?)\*\*$/);
      const next = blocks[i + 1];
      if (m && next && !/^#/.test(next)) out.push({ question: m[1].trim(), answer: next.replace(/\s+/g, ' ') });
    });
    return out;
  }

  /** Standalone HTML page for an article, with FAQPage JSON-LD matching the visible FAQ text. */
  function articleToHtml(markdown, lang) {
    const faqs = faqFromMarkdown(markdown);
    const title = (String(markdown || '').match(/^#\s+(.*)$/m) || [])[1] || '';
    const jsonLd = faqs.length ? {
      '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: faqs.map(f => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    } : null;
    return '<!doctype html>\n<html lang="' + (lang === 'de' ? 'de' : 'en') + '">\n<head>\n<meta charset="utf-8">\n<title>' + htmlEscape(title) + '</title>\n' +
      (jsonLd ? '<script type="application/ld+json">' + JSON.stringify(jsonLd).replace(/</g, '\\u003c') + '</script>\n' : '') +
      '</head>\n<body>\n' + mdToHtml(markdown) + '\n</body>\n</html>\n';
  }

  // ---------- Block suggestions from your own content (Library import) ----------
  // Heuristics, not an LLM: they propose candidates, a person decides. Nothing
  // is invented -- every candidate is a sentence (or Q+A pair) taken verbatim
  // from the text the user supplied.

  /** Markdown -> plain text with paragraph breaks kept. */
  function textFromMarkdown(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, '\n')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*[-*+][ \t]+/gm, '')
      .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
      .replace(/^[ \t]*>[ \t]?/gm, '')
      .replace(/(\*\*|__|\*|_|`)/g, '');
  }

  const SENTENCE_SPLIT = /(?<=[.!?])\s+(?=[A-ZÄÖÜ„"“0-9])/;
  const QUOTE_RE = /[„“"»«][^„“”"»«]{25,}[“”"»«]/;
  const DEF_RE = /^[A-ZÄÖÜ][\w\-–()\/ ]{1,60}?\s(?:is|are|means|refers to|ist|sind|bezeichnet|bedeutet)\s/;
  const CASE_RE = /\b(client|customer|project|case study|kunde|kundin|kunden|projekt|fallstudie)\w*/i;
  const RESULT_RE = /\b(reduc|increas|sav|cut|improv|grew|doubl|halv|senk|steiger|spar|verkürz|reduzier|verdoppel|halbier|verbesser)\w*/i;
  const words = t => t.split(/\s+/).filter(Boolean).length;

  /** A sentence counts as a figure if it has a number that isn't just a year. */
  function hasFigure(t) {
    const nums = t.match(/\d+(?:[.,]\d+)?\s?(?:%|percent|Prozent)?/g) || [];
    return nums.some(n => /%|percent|Prozent/.test(n) || (!/^(19|20)\d{2}\s?$/.test(n) && /\d{2,}/.test(n)));
  }

  function classifySentence(t, leadsParagraph) {
    if (QUOTE_RE.test(t)) return 'quote';
    if (DEF_RE.test(t)) return 'definition';
    if (CASE_RE.test(t) && RESULT_RE.test(t)) return 'case';
    if (hasFigure(t)) return 'figure';
    if (leadsParagraph && words(t) >= 10) return 'statement';
    return null;
  }

  /**
   * Suggests content blocks from plain text.
   * categories: [{ id, keywords }] -- topics are pre-selected by keyword match.
   * Returns [{ type, text, categories }], at most `max`, in document order.
   */
  function extractBlockCandidates(text, categories, max) {
    const limit = max || 40;
    const paras = String(text || '').replace(/\r/g, '').split(/\n\s*\n|\n(?=[A-ZÄÖÜ][^\n]{0,200}\?\s*\n)/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const out = [];
    const seen = new Set();
    // Hyphens count as spaces on both sides ("Retrieval-augmented" matches "retrieval augmented").
    const norm = x => String(x).toLowerCase().replace(/[-‐–]/g, ' ');
    const topics = t => { const lc = ' ' + norm(t) + ' '; return (categories || []).filter(c => (c.keywords || []).some(k => kwHit(lc, norm(k)))).map(c => c.id); };
    const push = (type, t) => {
      const key = t.toLowerCase().replace(/\W+/g, ' ').trim();
      if (seen.has(key) || out.length >= limit) return;
      seen.add(key); out.push({ type, text: t, categories: topics(t) });
    };
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i];
      // A short line ending in "?" followed by a paragraph = FAQ pair, stored
      // as "Question – Answer" (the format splitFaqText/toFaqJsonLd expect).
      if (p.endsWith('?') && p.length <= 200 && i + 1 < paras.length && !paras[i + 1].endsWith('?')) {
        const answer = paras[i + 1].split(SENTENCE_SPLIT).slice(0, 2).join(' ');
        if (words(answer) >= 5) { push('faq', p + ' – ' + answer.slice(0, 500)); i++; continue; }
      }
      p.split(SENTENCE_SPLIT).forEach((sent, j) => {
        const t = sent.trim();
        if (t.length < 40 || t.length > 400) return;
        const type = classifySentence(t, j === 0);
        if (type) push(type, t);
      });
    }
    return out;
  }

  // ---------- Answer viewer + share of voice (TASKS.md D1/D2) ----------
  // Name matching mirrors monitoring/mention_detection.py: case-insensitive,
  // hyphen and whitespace treated alike, whole words only.
  function nameRegex(name) {
    const parts = String(name).trim().split(/[\s\-]+/).filter(Boolean).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!parts.length) return null;
    return new RegExp('(?<![\\p{L}\\p{N}_])' + parts.join('[\\s\\-]+') + '(?![\\p{L}\\p{N}_])', 'giu');
  }

  /** All [start, end, kind, name] mention spans, longest match wins on overlap. */
  function findMentions(text, brandAliases, competitors) {
    const spans = [];
    const add = (names, kind) => (names || []).forEach(n => {
      const re = nameRegex(n); if (!re) return;
      let m; while ((m = re.exec(text))) spans.push([m.index, m.index + m[0].length, kind, n]);
    });
    add(brandAliases, 'brand'); add(competitors, 'competitor');
    spans.sort((a, b) => a[0] - b[0] || (b[1] - b[0]) - (a[1] - a[0]));
    const out = []; let end = -1;
    for (const s of spans) if (s[0] >= end) { out.push(s); end = s[1]; }
    return out;
  }

  /** Escaped HTML with brand mentions in <mark class="m-brand"> and competitors in <mark class="m-comp">. */
  function highlightMentions(text, brandAliases, competitors) {
    const t = String(text == null ? '' : text);
    let html = '', i = 0;
    for (const [start, end, kind] of findMentions(t, brandAliases, competitors)) {
      html += htmlEscape(t.slice(i, start)) + '<mark class="' + (kind === 'brand' ? 'm-brand' : 'm-comp') + '">' + htmlEscape(t.slice(start, end)) + '</mark>';
      i = end;
    }
    return html + htmlEscape(t.slice(i));
  }

  /**
   * Share of voice per topic: of all answers to that topic's questions, how
   * often the brand vs. each competitor is named (once per answer at most).
   * share = brand / (brand + all competitor mentions), null with no mentions.
   * answers: { questionId: [{ text }] }, questions: [{ id, tags }].
   */
  function shareOfVoice(answers, questions, categoryIds, brandAliases, competitors) {
    return categoryIds.map(cat => {
      const counts = { brand: 0 }; (competitors || []).forEach(c => { counts[c] = 0; });
      let n = 0;
      questions.filter(q => (q.tags || []).includes(cat)).forEach(q => (answers[q.id] || []).forEach(a => {
        n++;
        const seen = new Set(findMentions(a.text, brandAliases, competitors).map(s => s[2] === 'brand' ? 'brand' : s[3]));
        seen.forEach(k => { counts[k]++; });
      }));
      const total = Object.values(counts).reduce((x, y) => x + y, 0);
      const top = (competitors || []).map(name => ({ name, count: counts[name] })).filter(c => c.count > 0).sort((a, b) => b.count - a.count);
      return { cat, answers: n, brand: counts.brand, total, share: total ? Math.round(100 * counts.brand / total) : null, top };
    });
  }

  /** True when two 95% intervals overlap, i.e. the change may be noise (D3). */
  const intervalsOverlap = (a, b) => !!a && !!b && a.lo <= b.hi && b.lo <= a.hi;
  // Per assistant: the latest week against the one before it (trend_engines from
  // export_monitoring.py). clear is true only when the 95 % ranges do not overlap.
  // An assistant with fewer than two weeks is left out.
  const engineChanges = (trendEngines, order) => Object.keys(trendEngines || {})
    .filter(e => Array.isArray(trendEngines[e]) && trendEngines[e].length > 1)
    .sort((a, b) => ((order || []).indexOf(a) + 1 || 9) - ((order || []).indexOf(b) + 1 || 9))
    .map(e => { const w = trendEngines[e]; const prev = w[w.length - 2], now = w[w.length - 1]; return { engine: e, prev, now, clear: !intervalsOverlap(prev, now) }; });

  // ---------- Question Radar (monitoring/radar.py, docs/QUESTION_RADAR.md) ----------
  const RADAR_OPEN_AT = 70;
  const isCommunity = o => o !== 'engine' && o !== 'event';
  const RADAR_FILTERS = {
    all: () => true,
    open: c => (c.parts && c.parts.open) >= RADAR_OPEN_AT,
    community: c => (c.origins || []).some(isCommunity),
    engine: c => (c.origins || []).includes('engine'),
    now: c => radarHorizon(c) === 'now',
    next: c => radarHorizon(c) === 'next',
    later: c => radarHorizon(c) === 'later',
  };

  /**
   * Foresight horizon of a candidate (the three rings of the trend radar):
   * now = already asked a lot, answer it today; next = rising, prepare for it;
   * later = an early, weak signal to watch. An AI scan states the horizon;
   * measured candidates get it from their demand and momentum parts.
   */
  const RADAR_HORIZONS = ['now', 'next', 'later'];
  function radarHorizon(c) {
    if (c && RADAR_HORIZONS.includes(c.horizon)) return c.horizon;
    const p = (c && c.parts) || {};
    if ((p.demand || 0) >= 60) return 'now';
    if ((p.momentum || 0) >= 60) return 'next';
    return 'later';
  }
  // Best first: horizon (now before later), then score, then the scan's confidence.
  const CONF_RANK = { high: 3, medium: 2, low: 1 };
  const radarOrder = (a, b) => RADAR_HORIZONS.indexOf(radarHorizon(a)) - RADAR_HORIZONS.indexOf(radarHorizon(b)) ||
    (b.score == null ? -1 : b.score) - (a.score == null ? -1 : a.score) ||
    (CONF_RANK[b.confidence] || 0) - (CONF_RANK[a.confidence] || 0) || String(a.query).localeCompare(String(b.query));

  /**
   * Radar candidates for display: new ones only (tracked ones are listed
   * apart), minus the ones the user dismissed, filtered and best first.
   * Counts per filter are over the non-dismissed new candidates.
   */
  function radarList(candidates, opts) {
    const o = Object.assign({ filter: 'all', hidden: {}, showHidden: false }, opts);
    const fresh = (candidates || []).filter(c => c.new !== false);
    const visible = fresh.filter(c => o.showHidden || !o.hidden[c.id]);
    const test = RADAR_FILTERS[o.filter] || RADAR_FILTERS.all;
    const counts = {};
    Object.keys(RADAR_FILTERS).forEach(k => { counts[k] = fresh.filter(c => !o.hidden[c.id] && RADAR_FILTERS[k](c)).length; });
    return {
      list: visible.filter(test).sort(radarOrder),
      counts,
      hidden: fresh.filter(c => o.hidden[c.id]).length,
      tracked: (candidates || []).filter(c => c.new === false).sort(radarOrder),
    };
  }

  /**
   * "How this was measured": per assistant the models, first and last answer
   * date, number of answers and how many cite at least one source (the proxy
   * for "with web search"). `answersByQuestion` is { questionId: [answer] }.
   * Answers without `model` are ignored; no model at all gives [].
   */
  function methodFacts(answersByQuestion, order) {
    const by = {};
    Object.keys(answersByQuestion || {}).forEach(qid => (answersByQuestion[qid] || []).forEach(a => {
      if (!a || !a.engine || !a.model) return;
      const e = by[a.engine] || (by[a.engine] = { engine: a.engine, models: [], first: '', last: '', answers: 0, withSources: 0 });
      if (e.models.indexOf(a.model) === -1) e.models.push(a.model);
      if (a.date) {
        if (!e.first || a.date < e.first) e.first = a.date;
        if (!e.last || a.date > e.last) e.last = a.date;
      }
      e.answers++;
      if (Array.isArray(a.cited) && a.cited.length > 0) e.withSources++;
    }));
    const rank = id => { const i = (order || []).indexOf(id); return i === -1 ? 99 : i; };
    return Object.keys(by).map(k => {
      const e = by[k];
      e.models.sort();
      e.noSources = e.withSources < e.answers;
      return e;
    }).sort((a, b) => rank(a.engine) - rank(b.engine) || a.engine.localeCompare(b.engine));
  }

  // ---------- Files for assistants: Organization JSON-LD and llms.txt ----------
  // Built only from what the app knows about the company; whatever it doesn't
  // know becomes a [placeholder] to fill in, never a guess.
  const PH_TEXT = {
    en: { name: 'company name', url: 'website', logo: 'logo URL', logoAt: u => 'logo URL, e.g. ' + u + '/logo.png', desc: 'one sentence: what the company does and for whom', profile: 'LinkedIn or other profile URL', page: 'page title, URL' },
    de: { name: 'Firmenname', url: 'Website', logo: 'Logo-URL', logoAt: u => 'Logo-URL, z. B. ' + u + '/logo.png', desc: 'ein Satz: was die Firma macht und für wen', profile: 'LinkedIn- oder anderes Profil (URL)', page: 'Seitentitel, URL' },
  };
  const placeholders = lang => {
    const t = PH_TEXT[lang === 'de' ? 'de' : 'en']; const w = lang === 'de' ? 'Platzhalter' : 'placeholder';
    const ph = x => '[' + w + ': ' + x + ']';
    return Object.assign(k => ph(t[k]), { logoAt: u => ph(t.logoAt(u)) });
  };
  const pageUrl = d => { const s = String(d || '').trim(); return !s ? '' : /^https?:\/\//i.test(s) ? s : 'https://' + s; };
  const siteUrl = d => { const s = String(d || '').trim().replace(/\/+$/, ''); return !s ? '' : /^https?:\/\//i.test(s) ? s : 'https://' + s; };
  function buildOrgJsonLd(o, lang) {
    const ph = placeholders(lang);
    const url = siteUrl(o.url);
    const org = {
      '@context': 'https://schema.org', '@type': 'Organization',
      name: o.name || ph('name'),
      url: url || ph('url'),
      logo: url ? ph.logoAt(url) : ph('logo'),
      description: o.description || ph('desc'),
    };
    if (o.where) org.address = { '@type': 'PostalAddress', addressLocality: o.where };
    if (o.topics && o.topics.length) org.knowsAbout = o.topics.slice(0, 12);
    org.sameAs = (o.profiles && o.profiles.length) ? o.profiles.slice() : [ph('profile')];
    return '<script type="application/ld+json">\n' + JSON.stringify(org, null, 2).replace(/</g, '\\u003c') + '\n</script>';
  }
  // llms.txt as proposed on llmstxt.org: title, a one-line summary in a quote,
  // then sections of links. A convention, not a standard.
  function buildLlmsTxt(o, lang) {
    const ph = placeholders(lang);
    const H = lang === 'de' ? { products: 'Produkte und Themen', pages: 'Wichtige Seiten' } : { products: 'Products and topics', pages: 'Key pages' };
    const url = siteUrl(o.url);
    const clean = t => String(t || '').replace(/[[\]\n]/g, ' ').replace(/\s+/g, ' ').trim();
    const link = (title, href, note) => '- [' + clean(title) + '](' + href + ')' + (note ? ': ' + clean(note) : '');
    const seen = new Set();
    // Duplicates are found without the trailing slash; links keep the URL as given.
    const uniq = list => (list || []).filter(x => x && x.url && !seen.has(siteUrl(x.url)) && seen.add(siteUrl(x.url)));
    const products = uniq(o.products);
    const pages = uniq(o.pages).slice(0, 10);
    const out = ['# ' + (clean(o.name) || ph('name')), '', '> ' + (clean(o.description) || ph('desc'))];
    if (products.length) out.push('', '## ' + H.products, '', ...products.map(p => link(p.title, pageUrl(p.url), p.note)));
    out.push('', '## ' + H.pages, '');
    if (pages.length) out.push(...pages.map(p => link(p.title, pageUrl(p.url), p.note)));
    else out.push('- ' + ph('page'));
    return out.join('\n') + '\n';
  }

  // ---------- Proof mode: work group vs. comparison group ----------
  // The key questions are split in two groups. We work on one ("work") and
  // leave the other alone ("hold"). If only the work group rises, our work
  // probably did it; if both rise, the assistants changed.
  const DAY_MS = 86400000;
  const dayNum = d => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / DAY_MS);
  const dayStr = n => new Date(n * DAY_MS).toISOString().slice(0, 10);
  /** Monday of the week a date falls in, as YYYY-MM-DD. */
  const weekStart = d => { const n = dayNum(d); return dayStr(n - ((n + 3) % 7)); };
  const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

  /** Small seeded random generator (mulberry32); same seed, same sequence. */
  function seededRandom(seed) {
    const s = String(seed);
    let h = 1779033703 ^ s.length;
    for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
    let a = h >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Share of answers that name the brand per question (0..1), over the rows before `before` (a date) if given. */
  function baselineRates(rows, before) {
    const acc = {};
    (rows || []).forEach(r => {
      if (r.variant) return;
      if (before && String(r.timestamp).slice(0, 10) >= before) return;
      const a = acc[r.question_id] = acc[r.question_id] || [0, 0];
      a[0] += r.mentioned ? 1 : 0; a[1]++;
    });
    const out = {};
    Object.keys(acc).forEach(id => { out[id] = acc[id][0] / acc[id][1]; });
    return out;
  }

  /**
   * Splits questions ({id, tags}) into "work" and "hold": deterministic for a
   * seed, balanced by baseline visibility (opts.rates: question id -> 0..1)
   * and topic. Questions are sorted by topic, then baseline;
   * each neighbouring pair (same topic, similar baseline) is split, and a seeded coin decides which one
   * works. With an odd number, the last question goes to "work".
   */
  function splitGroups(questions, opts) {
    const o = opts || {};
    const rates = o.rates || {};
    const rate = q => rates[q.id] || 0;
    const topic = q => (q.tags && q.tags[0]) || '';
    const cmp = (x, y) => x < y ? -1 : x > y ? 1 : 0;
    const sorted = (questions || []).slice().sort((a, b) => cmp(topic(a), topic(b)) || rate(b) - rate(a) || cmp(a.id, b.id));
    const out = {};
    const rnd = seededRandom(o.seed == null ? 'geo-engine' : o.seed);
    for (let i = 0; i < sorted.length; i += 2) {
      if (i + 1 >= sorted.length) { out[sorted[i].id] = 'work'; break; }
      const first = rnd() < 0.5;
      out[sorted[i].id] = first ? 'work' : 'hold';
      out[sorted[i + 1].id] = first ? 'hold' : 'work';
    }
    return out;
  }

  /**
   * One-sided permutation test over questions: how likely is a difference
   * (mean of `a` minus mean of `b`) at least this large when the group labels
   * are random? Exact when there are at most 5000 ways to pick the groups,
   * otherwise 2000 seeded shuffles.
   */
  function permutationTest(a, b, opts) {
    const all = a.concat(b), n = all.length, k = a.length;
    if (!k || k === n) return { p: 1, observed: 0, exact: true, tests: 0 };
    const total = all.reduce((x, y) => x + y, 0);
    const stat = sumA => sumA / k - (total - sumA) / (n - k);
    const observed = stat(a.reduce((x, y) => x + y, 0));
    const eps = 1e-9;
    let ways = 1;
    for (let i = 1; i <= Math.min(k, n - k) && ways <= 5000; i++) ways = ways * (n - i + 1) / i;
    let hits = 0, tests = 0;
    if (ways <= 5000) {
      const walk = (start, left, sum) => {
        if (!left) { tests++; if (stat(sum) >= observed - eps) hits++; return; }
        for (let i = start; i <= n - left; i++) walk(i + 1, left - 1, sum + all[i]);
      };
      walk(0, k, 0);
      return { p: hits / tests, observed, exact: true, tests };
    }
    const rnd = seededRandom(opts && opts.seed != null ? opts.seed : 'geo-engine'), N = 2000, idx = all.map((_, i) => i);
    for (let t = 0; t < N; t++) {
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const x = idx[i]; idx[i] = idx[j]; idx[j] = x; }
      let sum = 0;
      for (let i = 0; i < k; i++) sum += all[idx[i]];
      if (stat(sum) >= observed - eps) hits++;
    }
    return { p: (hits + 1) / (N + 1), observed, exact: false, tests: N };
  }

  const PROOF_MIN_DAYS = 14, PROOF_MIN_QUESTIONS = 3, PROOF_MOVE = 0.05, PROOF_ALPHA = 0.1;
  /**
   * Compares the groups from the answer history. `groups`: question id ->
   * "work" | "hold"; `rows`: {question_id, engine, timestamp, mentioned,
   * variant?}; `start`: first day of the work (YYYY-MM-DD). Per question the
   * change is the mention rate in the newest two weeks minus the rate before
   * the start. Verdict: "likely" (work rose, hold did not, permutation
   * p < 0.1), "outside" (both moved the same way by a similar amount) or
   * "unclear" (anything else, under 2 weeks, under 3 questions per group).
   * `difference` is meant to be shown only when the verdict is not "unclear".
   */
  function proofCompare(groups, rows, start, opts) {
    const ids = Object.keys(groups || {}).filter(id => groups[id] === 'work' || groups[id] === 'hold');
    const mine = (rows || []).filter(r => !r.variant && ids.indexOf(r.question_id) !== -1);
    const newest = mine.reduce((m, r) => { const d = String(r.timestamp).slice(0, 10); return d > m ? d : m; }, '');
    const base = {}, late = {};
    const lateFrom = newest ? dayStr(dayNum(newest) - 13) : '';
    mine.forEach(r => {
      const d = String(r.timestamp).slice(0, 10);
      const side = d < start ? base : d >= lateFrom ? late : null;
      if (!side) return;
      const a = side[r.question_id] = side[r.question_id] || [0, 0];
      a[0] += r.mentioned ? 1 : 0; a[1]++;
    });
    const changes = { work: [], hold: [] };
    ids.forEach(id => { if (base[id] && late[id]) changes[groups[id]].push(late[id][0] / late[id][1] - base[id][0] / base[id][1]); });
    // Weekly lines: share of answers naming the brand per week and group.
    const wk = { work: {}, hold: {} };
    mine.forEach(r => {
      const w = weekStart(r.timestamp), a = wk[groups[r.question_id]][w] = wk[groups[r.question_id]][w] || [0, 0];
      a[0] += r.mentioned ? 1 : 0; a[1]++;
    });
    const weeks = [...new Set(Object.keys(wk.work).concat(Object.keys(wk.hold)))].sort();
    const line = g => weeks.map(w => wk[g][w] ? Math.round(100 * wk[g][w][0] / wk[g][w][1]) : null);
    const days = newest && start ? dayNum(newest) - dayNum(start) : 0;
    const res = { verdict: 'unclear', reason: '', n: { work: changes.work.length, hold: changes.hold.length }, workChange: mean(changes.work), holdChange: mean(changes.hold), difference: 0, p: null, exact: true, days, start, series: { weeks, work: line('work'), hold: line('hold') } };
    res.difference = res.workChange - res.holdChange;
    if (days < PROOF_MIN_DAYS) { res.reason = 'weeks'; return res; }
    if (res.n.work < PROOF_MIN_QUESTIONS || res.n.hold < PROOF_MIN_QUESTIONS) { res.reason = 'questions'; return res; }
    const t = permutationTest(changes.work, changes.hold, opts);
    res.p = t.p; res.exact = t.exact;
    const w = res.workChange, h = res.holdChange;
    if (w >= PROOF_MOVE && h < PROOF_MOVE && t.p < PROOF_ALPHA) res.verdict = 'likely';
    else if ((w >= PROOF_MOVE && h >= PROOF_MOVE || w <= -PROOF_MOVE && h <= -PROOF_MOVE) && Math.abs(w - h) <= Math.max(PROOF_MOVE, 0.5 * Math.max(Math.abs(w), Math.abs(h)))) res.verdict = 'outside';
    else res.reason = 'mixed';
    return res;
  }

  // ---------- Seasonal questions (mirrors monitoring/seasons.py) ----------
  // A question may carry season {occasion, from?, to?}: month-day windows,
  // inclusive, may wrap the year end. Without from/to the window of the
  // occasion in data/occasions.json is used (Easter: offsets from Easter Sunday).
  const utcDay = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
  const addDays = (dt, n) => new Date(dt.getTime() + n * 86400000);
  const isoDay = dt => dt.toISOString().slice(0, 10);

  /** Easter Sunday of `year` as a UTC Date (Gregorian, anonymous algorithm). */
  function easter(year) {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const t = h + l - 7 * m + 114;
    return utcDay(year, Math.floor(t / 31), (t % 31) + 1);
  }

  const mdOf = (v, year) => { const p = v.split('-'); return utcDay(year, +p[0], +p[1]); };

  /** Asking windows [start, end] (UTC Dates) of a season that touch calendar year `year`. */
  function seasonWindows(season, year, occasions) {
    const occ = (occasions || []).find(o => o.id === season.occasion);
    let from, to;
    if (season.from && season.to) { from = season.from; to = season.to; }
    else if (occ && occ.easter_offset) { const e = easter(year); return [[addDays(e, occ.easter_offset.from), addDays(e, occ.easter_offset.to)]]; }
    else if (occ && occ.from) { from = occ.from; to = occ.to; }
    else throw new Error('season ' + JSON.stringify(season) + ': unknown occasion and no from/to');
    const s = mdOf(from, year), e = mdOf(to, year);
    return s <= e ? [[s, e]] : [[utcDay(year, 1, 1), e], [s, utcDay(year, 12, 31)]];
  }

  const asDay = d => typeof d === 'string' ? utcDay(+d.slice(0, 4), +d.slice(5, 7), +d.slice(8, 10)) : utcDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());

  /** True when the question has no season, or `today` (ISO string or Date) lies in its window. */
  function inSeason(q, today, occasions) {
    if (!q || !q.season) return true;
    const t = asDay(today);
    return seasonWindows(q.season, t.getUTCFullYear(), occasions).some(w => w[0] <= t && t <= w[1]);
  }

  /** First day on or after `today` the window is open, as an ISO string. */
  function seasonNextStart(season, today, occasions) {
    const t = asDay(today);
    for (const y of [t.getUTCFullYear(), t.getUTCFullYear() + 1]) {
      for (const w of seasonWindows(season, y, occasions)) if (w[1] >= t) return isoDay(w[0] > t ? w[0] : t);
    }
    throw new Error('season never opens');
  }

  /** Start and end (ISO strings) of the window that is open on `today` or, when closed, the next one. */
  function seasonSpan(season, today, occasions) {
    const t = asDay(today);
    const y = t.getUTCFullYear();
    const ws = seasonWindows(season, y - 1, occasions).concat(seasonWindows(season, y, occasions), seasonWindows(season, y + 1, occasions));
    // Join a wrapping window's pieces (Dec 31 / Jan 1) into one span.
    const spans = [];
    ws.forEach(w => {
      const last = spans[spans.length - 1];
      if (last && addDays(last[1], 1).getTime() === w[0].getTime()) last[1] = w[1]; else spans.push([w[0], w[1]]);
    });
    const hit = spans.find(w => w[1] >= t);
    return { from: isoDay(hit[0]), to: isoDay(hit[1]), open: hit[0] <= t };
  }

  const filterInSeason = (qs, today, occasions) => qs.filter(q => inSeason(q, today, occasions));

  /** Seasonal questions that started or paused in the last `days` days: {started, paused}. */
  function seasonChanges(qs, today, occasions, days) {
    const before = addDays(asDay(today), -(days || 7));
    const started = [], paused = [];
    qs.forEach(q => {
      if (!q.season) return;
      const was = inSeason(q, before, occasions), now = inSeason(q, today, occasions);
      if (now && !was) started.push(q); else if (was && !now) paused.push(q);
    });
    return { started, paused };
  }

  // ---------- Comparable weeks (TASKS.md: warn when two weeks are not comparable) ----------
  // weeks = the export's week_cells: [{week, models: {engine: [model]}, cells: {question: {engine: [mentioned, answers]}}}].
  // A carried answer (settled, #99) is a cell like any other, so it counts as present. A seasonal
  // question (#77) outside its season in a week is exempt from added / removed there.

  /** Monday (ISO date) of an ISO week such as "2026-W49", or null. */
  function isoWeekMonday(week) {
    const m = /^(\d{4})-W(\d{2})$/.exec(String(week || ''));
    if (!m) return null;
    const jan4 = utcDay(+m[1], 1, 4);
    return isoDay(addDays(jan4, -((jan4.getUTCDay() + 6) % 7) + (+m[2] - 1) * 7));
  }

  /** Question ids of the week that need no check: seasonal and closed on some day of it. */
  function exemptQuestions(week, opts) {
    const mon = isoWeekMonday(week);
    const out = new Set();
    if (!mon || !opts) return out;
    (opts.questions || []).forEach(q => {
      if (!q.season) return;
      try {
        for (let i = 0; i < 7; i++) if (!inSeason(q, addDays(asDay(mon), i), opts.occasions)) { out.add(q.id); break; }
      } catch (e) { /* unknown occasion: no exemption */ }
    });
    return out;
  }

  const enginesOf = w => { const s = new Set(); Object.values(w.cells || {}).forEach(e => Object.keys(e).forEach(k => s.add(k))); return s; };
  const sameList = (a, b) => (a || []).slice().sort().join('\u0000') === (b || []).slice().sort().join('\u0000');

  /**
   * Changes between each week and the one before: [{index, week, addedQuestions, removedQuestions,
   * addedEngines, missingEngines, modelChanges: [{engine, from, to}], changed}], one per pair.
   * opts = { questions: [{id, season?}], occasions }.
   */
  function weekChanges(weeks, opts) {
    const out = [];
    for (let i = 1; i < (weeks || []).length; i++) {
      const a = weeks[i - 1], b = weeks[i];
      const skip = new Set([...exemptQuestions(a.week, opts), ...exemptQuestions(b.week, opts)]);
      const qa = Object.keys(a.cells || {}).filter(q => !skip.has(q)), qb = Object.keys(b.cells || {}).filter(q => !skip.has(q));
      const ea = enginesOf(a), eb = enginesOf(b);
      const modelChanges = [];
      [...ea].filter(e => eb.has(e)).sort().forEach(e => {
        const from = (a.models || {})[e], to = (b.models || {})[e];
        if (from && from.length && to && to.length && !sameList(from, to)) modelChanges.push({ engine: e, from: from.slice().sort(), to: to.slice().sort() });
      });
      const c = {
        index: i, week: b.week,
        addedQuestions: qb.filter(q => !(q in a.cells)).sort(), removedQuestions: qa.filter(q => !(q in b.cells)).sort(),
        addedEngines: [...eb].filter(e => !ea.has(e)).sort(), missingEngines: [...ea].filter(e => !eb.has(e)).sort(), modelChanges,
      };
      c.changed = !!(c.addedQuestions.length || c.removedQuestions.length || c.addedEngines.length || c.missingEngines.length || modelChanges.length);
      out.push(c);
    }
    return out;
  }

  /** The newest changed pair with the counts the note shows, or null when every pair is comparable. */
  function latestChange(changes) {
    const c = (changes || []).filter(x => x.changed).pop();
    return c ? {
      index: c.index, week: c.week, questions: c.addedQuestions.length + c.removedQuestions.length,
      engines: c.addedEngines.length + c.missingEngines.length, models: c.modelChanges.length,
    } : null;
  }

  /**
   * The weekly series on the questions and assistants every week has in common (a seasonal question only
   * where it is in season): [{week, k, n}] plus the sets used. wilson(k, n) -> [lo, hi] adds the range.
   * null when there is no overlap, so the caller shows everything.
   */
  function comparableTrend(weeks, opts, wilson) {
    if (!weeks || !weeks.length) return null;
    const exempt = weeks.map(w => exemptQuestions(w.week, opts));
    const all = new Set();
    weeks.forEach(w => Object.keys(w.cells || {}).forEach(q => all.add(q)));
    const qs = new Set([...all].filter(q => weeks.every((w, i) => (w.cells || {})[q] || exempt[i].has(q))));
    let es = null;
    weeks.forEach(w => { const e = enginesOf(w); es = es ? new Set([...es].filter(x => e.has(x))) : e; });
    if (!qs.size || !es.size) return null;
    const series = weeks.map(w => {
      let k = 0, n = 0;
      qs.forEach(q => es.forEach(e => { const c = ((w.cells || {})[q] || {})[e]; if (c) { k += c[0]; n += c[1]; } }));
      const [lo, hi] = n ? wilson(k, n) : [0, 0];
      return { week: w.week, n, k, rate: n ? Math.round(100 * k / n) : 0, lo: Math.round(100 * lo), hi: Math.round(100 * hi) };
    });
    if (series.some(x => !x.n)) return null;
    return { series, questions: [...qs].sort(), engines: [...es].sort() };
  }

  /** Direction of a topic: momentum 0..1 (0.5 = steady), null = no data. */
  const radarTrend = m => m == null ? 'none' : m >= 0.6 ? 'up' : m <= 0.4 ? 'down' : 'flat';

  // ---------- Website check: before / after ----------
  // Mirrored in scripts/audit_compare.py (shared cases: tests/fixtures/audit_compare_cases.json).
  /** Changes of up to this many points (score or rule share) count as noise, not as a change. */
  const AUDIT_TOLERANCE = 3;
  const AUDIT_RULES = ['def', 'nums', 'qh', 'faq', 'words', 'h1', 'case'];

  const auditVerdict = (delta, tol) => Math.abs(delta) <= tol ? 'same' : delta > 0 ? 'better' : 'worse';

  /**
   * Compares two website audits ({pages: [{path, en, de, score, missing}], findings: [{id, priority, en, de}]}).
   * Pages are matched by path. Returns the overall average score, every page in both
   * audits, pages that are new or gone, the share of pages meeting each rule, and
   * high-priority findings that appeared or disappeared. Verdict: better | worse | same.
   */
  function compareAudits(before, after, tolerance) {
    const tol = tolerance == null ? AUDIT_TOLERANCE : tolerance;
    const bp = (before && before.pages) || [], ap = (after && after.pages) || [];
    const bf = (before && before.findings) || [], af = (after && after.findings) || [];
    const avg = ps => ps.length ? Math.round(ps.reduce((n, p) => n + p.score, 0) / ps.length) : 0;
    const share = (ps, r) => ps.length ? Math.round(100 * ps.filter(p => !(p.missing || []).includes(r)).length / ps.length) : 0;
    const change = (b, a) => ({ before: b, after: a, delta: a - b, verdict: auditVerdict(a - b, tol) });
    const byPath = new Map(bp.map(p => [p.path, p]));
    const nowPaths = new Set(ap.map(p => p.path));
    const pages = ap.filter(p => byPath.has(p.path)).map(p => {
      const b = byPath.get(p.path);
      return Object.assign({ path: p.path, en: p.en, de: p.de }, change(b.score, p.score));
    }).sort((x, y) => x.delta - y.delta || (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
    const critical = fs => new Set(fs.filter(f => f.priority === 'high').map(f => f.id));
    const bc = critical(bf), ac = critical(af);
    return {
      tolerance: tol,
      overall: change(avg(bp), avg(ap)),
      pages,
      added: ap.filter(p => !byPath.has(p.path)).map(p => ({ path: p.path, en: p.en, de: p.de, score: p.score })),
      removed: bp.filter(p => !nowPaths.has(p.path)).map(p => ({ path: p.path, en: p.en, de: p.de, score: p.score })),
      rules: AUDIT_RULES.map(r => Object.assign({ rule: r }, change(share(bp, r), share(ap, r)))),
      newCritical: af.filter(f => f.priority === 'high' && !bc.has(f.id)).map(f => ({ id: f.id, en: f.en, de: f.de })),
      resolvedCritical: bf.filter(f => f.priority === 'high' && !ac.has(f.id)).map(f => ({ id: f.id, en: f.en, de: f.de })),
    };
  }

  return {
    compareAudits, AUDIT_TOLERANCE, AUDIT_RULES,
    easter, seasonWindows, inSeason, seasonNextStart, seasonSpan, filterInSeason, seasonChanges,
    isoWeekMonday, weekChanges, latestChange, comparableTrend,
    seededRandom, baselineRates, splitGroups, permutationTest, proofCompare, weekStart, PROOF_MIN_DAYS, PROOF_MIN_QUESTIONS,
    methodFacts, radarList, radarTrend, radarHorizon, RADAR_HORIZONS, RADAR_OPEN_AT,
    findMentions, highlightMentions, shareOfVoice, intervalsOverlap, engineChanges, textFromMarkdown, extractBlockCandidates,
    composeArticle, buildPolishPrompt, buildEditPrompt, editFindings, cleanPolished, buildClaimPrompt, parseClaims, readZipText, styleIssues, extractFacts, checkFacts, blockCoverage, citabilityChecks, mdToHtml, faqFromMarkdown, articleToHtml,
    parseResult, pct, overlaps, kwHit, scoreDraft, splitFaqText, toFaqJsonLd, toMarkdown, toHtml, htmlEscape,
    QUESTION_TEMPLATES, generateForCategory, generateQuestions, slugify,
    tokenize, buildCorpusStats, idf, bm25Score, rankByRelevance, buildOrgJsonLd, buildLlmsTxt,
  };
});
