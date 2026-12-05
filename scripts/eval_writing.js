// Measures how well the app writes articles from blocks, so a change to the
// brief or the model can be judged by numbers instead of by one example.
//
// For each case (a demo question and the blocks picked for it, in English and
// German) it composes the raw draft, has the writing model turn it into an
// article with the app's own brief, and scores the result:
//   - facts:    numbers, names and quotes kept, nothing added (CORE.checkFacts)
//   - dropped:  blocks that vanished (CORE.blockCoverage)
//   - checks:   the five citability checks of step 3 (CORE.citabilityChecks)
//   - style:    trade phrases and filler (CORE.styleIssues), sentence lengths
//   - claims:   sentences about the company the blocks don't back (judge call)
//   - judge:    1-5 ratings for language, flow, usefulness, concision, headings
//               with the concrete problems the judge saw
//
// Costs real money. It prints an estimate and sends nothing without --yes;
// --max-usd (default 1) stops it. Defaults keep it cheap: 2 cases (4 articles),
// Sonnet writing, about $0.10. Run from the project root with ANTHROPIC_API_KEY
// in .env:
//   node scripts/eval_writing.js --yes                     # 4 articles, Sonnet
//   node scripts/eval_writing.js --cases 5 --opus --yes    # all 10 with Opus, about $0.70
//   node scripts/eval_writing.js --cases 2 --lang de --yes
//   node scripts/eval_writing.js --brief path/to/brief.js   # exports { en: [...], de: [...] }
//   node scripts/eval_writing.js --edit         # plus the editing pass
//   node scripts/eval_writing.js --rejudge output/eval-writing-<time>.json   # same articles, scored again
// Results: output/eval-writing-<time>.json (git-ignored) and a table on stdout.
'use strict';
const fs = require('fs');
const path = require('path');
global.window = {};
const ROOT = path.resolve(__dirname, '..');
const CORE = require(path.join(ROOT, 'app/core.js'));
const M = require(path.join(ROOT, 'app/monitor.js'));

// Demo questions with blocks a user would pick for them (data/blocks.json).
const CASES = [
  { q: 'q8', blocks: ['k4', 'k10', 'k7', 'k5', 'k6', 'k15'] },
  { q: 'q2', blocks: ['k1', 'k2', 'k9', 'p1', 'k3'] },
  { q: 'q4', blocks: ['k8', 'k7', 'k16', 'p2', 'k12'] },
  { q: 'q13', blocks: ['k10', 'k12', 'k9', 'k16', 'p3'] },
  { q: 'q10', blocks: ['k13', 'k14', 'p6', 'k5', 'k15'] },
];
// Cheap by default: Sonnet writes while a brief is being tried out; --opus for
// the final check with the model the app uses. Measured 2026-12-05: about
// 7 cents per article with Opus writing and Sonnet judging.
const OPUS = { model: 'claude-opus-5-5', thinking: 'adaptive', max_tokens: 16000, max_searches: 0 };
const SONNET = { model: 'claude-sonnet-5', max_tokens: 4000, max_searches: 0 };
const WRITER = process.argv.includes('--opus') ? OPUS : SONNET;
// Rough cost per article (writing, statement check, judge) to show before a run.
const PER_ARTICLE = { 'claude-opus-5-5': 0.07, 'claude-sonnet-5': 0.025 };
const JUDGE = { model: 'claude-sonnet-5', max_tokens: 2500, max_searches: 0 };

function arg(name, fallback) { const i = process.argv.indexOf('--' + name); return i === -1 ? fallback : process.argv[i + 1]; }
function apiKey() {
  const line = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').find(l => l.startsWith('ANTHROPIC_API_KEY='));
  if (!line) throw new Error('ANTHROPIC_API_KEY missing in .env');
  return line.slice('ANTHROPIC_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
}

const JUDGE_PROMPT = (lang, question, article) => [
  'You are a demanding editor of ' + (lang === 'de' ? 'German' : 'English') + ' web articles. Rate the ARTICLE below, written for a company website to answer the question in its title.',
  'It is the company\'s own website: facts and figures about the company are wanted, not marketing. Text in square brackets is a deliberate placeholder the owner fills in later; never count placeholders as a problem.',
  'Rate each from 1 (poor) to 5 (excellent), strictly: 5 only if a professional editor would publish it unchanged (once the placeholders are filled).',
  '"language": reads like a native speaker wrote it; idiomatic, no translated-sounding or stiff phrasing, no bureaucratic nouns, varied sentences.',
  '"flow": paragraphs connect, a clear thread from question to answer, no list of facts with glue words.',
  '"useful": a reader with this question gets a real answer to it (for a "how" question: the steps); the answer comes first; every section serves the title question.',
  '"concise": no filler, no repetition of the same fact, no empty transitions, no marketing tone.',
  '"headings": subheadings are the real questions a reader has, specific to the topic, not generic.',
  'Then list up to 6 concrete problems, each with the exact words from the article that show it.',
  'Reply with JSON only: {"language":n,"flow":n,"useful":n,"concise":n,"headings":n,"problems":[{"quote":"...","issue":"..."}]}',
  '', '=== QUESTION ===', question, '', '=== ARTICLE ===', article,
].join('\n');

function jsonOut(text) {
  const t = String(text || ''); const a = t.indexOf('{'), b = t.lastIndexOf('}');
  try { return a === -1 ? null : JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
}
const sentences = t => CORE.textFromMarkdown(t).split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.split(/\s+/).length > 2);

async function main() {
  const key = apiKey();
  const langs = arg('lang') ? [arg('lang')] : ['en', 'de'];
  // Two cases (four articles) unless asked for more: enough to compare two briefs.
  const cases = CASES.slice(0, Number(arg('cases', 2)));
  const brief = arg('brief') ? require(path.resolve(arg('brief'))) : null;
  const blocks = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/blocks.json'), 'utf8'));
  const questions = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/questions.json'), 'utf8'));
  const brand = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/brand.json'), 'utf8'));
  // Estimate first, run only with --yes, and stop at --max-usd (default 1).
  const n = cases.length * langs.length;
  const estimate = arg('rejudge') ? n * 0.012 : n * (PER_ARTICLE[WRITER.model] + (process.argv.includes('--edit') ? PER_ARTICLE[WRITER.model] * 0.7 : 0));
  const cap = Number(arg('max-usd', 1));
  console.log('Estimate: ' + n + ' articles, about $' + estimate.toFixed(2) + ' (writer ' + WRITER.model + ', cap $' + cap.toFixed(2) + ')');
  if (!process.argv.includes('--yes')) { console.log('Nothing sent. Add --yes to run.'); return; }
  if (estimate > cap) throw new Error('estimate above --max-usd ' + cap);
  let usd = 0;
  const call = async (cfg, prompt) => {
    if (usd >= cap) throw new Error('stopped at the cost cap of $' + cap.toFixed(2) + ' (spent $' + usd.toFixed(2) + ')');
    const r = await M.callEngine('claude', cfg, prompt, key, { timeoutMs: 300000 });
    usd += M.callCost('claude', cfg, r.usage);
    return r.answer_text;
  };
  const results = [];
  // --rejudge <saved run>: score the same articles again (after changing the judge), no writing calls.
  const saved = arg('rejudge') ? JSON.parse(fs.readFileSync(path.resolve(arg('rejudge')), 'utf8')).results : null;
  for (const c of cases) {
    const q = questions.find(x => x.id === c.q);
    for (const lang of langs) {
      const items = c.blocks.map(id => blocks.find(b => b.id === id)).map(b => ({ type: b.type, text: lang === 'de' ? b.text_de : b.text_en }));
      const composed = CORE.composeArticle(items, q.text, lang);
      const prompt = brief ? brief[lang].join('\n') + '\n\n---\n\n' + composed : CORE.buildPolishPrompt(composed, lang);
      const prev = saved && saved.find(r => r.row.case === c.q && r.row.lang === lang);
      if (saved && !prev) continue;
      let article = prev ? prev.article : CORE.cleanPolished(await call(WRITER, prompt));
      // --edit: a second pass in which the writer edits its own draft (CORE.buildEditPrompt).
      if (process.argv.includes('--edit')) {
        const edited = CORE.cleanPolished(await call(WRITER, CORE.buildEditPrompt(composed, article, lang, CORE.editFindings(article, lang))));
        if (edited.trim().length > 200) article = edited;
      }
      const facts = CORE.checkFacts(composed, article, brand.aliases, [String(new Date().getFullYear())]);
      const dropped = CORE.blockCoverage(items, article).filter(x => x.dropped).length;
      const checks = CORE.citabilityChecks(article);
      const style = CORE.styleIssues ? CORE.styleIssues(article, lang) : [];
      const claims = CORE.parseClaims(await call(JUDGE, CORE.buildClaimPrompt(composed, article, brand.short)), article) || [];
      const judge = jsonOut(await call(JUDGE, JUDGE_PROMPT(lang, q.text, article))) || {};
      const lens = sentences(article).map(s => s.split(/\s+/).length);
      const row = {
        case: c.q, lang, words: CORE.textFromMarkdown(article).split(/\s+/).length,
        facts: facts.ok, added: facts.added.length, missing: facts.missing.length, dropped,
        checks: checks.filter(x => x.ok).length + '/' + checks.length, style: style.length, claims: claims.length,
        avgSentence: lens.length ? Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) : 0, maxSentence: Math.max(0, ...lens),
        language: judge.language, flow: judge.flow, useful: judge.useful, concise: judge.concise, headings: judge.headings,
      };
      results.push({ row, article, claims, problems: judge.problems || [], style });
      console.log(Object.values(row).join('\t'));
    }
  }
  const rows = results.map(r => r.row);
  const mean = k => (rows.reduce((a, r) => a + (Number(r[k]) || 0), 0) / rows.length).toFixed(2);
  const summary = { articles: rows.length, factsOk: rows.filter(r => r.facts).length, claims: mean('claims'), style: mean('style'),
    language: mean('language'), flow: mean('flow'), useful: mean('useful'), concise: mean('concise'), headings: mean('headings'), usd: usd.toFixed(2) };
  console.log('\nSUMMARY ' + JSON.stringify(summary));
  fs.mkdirSync(path.join(ROOT, 'output'), { recursive: true });
  const out = path.join(ROOT, 'output', 'eval-writing-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(out, JSON.stringify({ brief: (arg('rejudge') ? 'rejudge ' + arg('rejudge') : arg('brief') || 'app') + (process.argv.includes('--edit') ? ' + edit' : ''), writer: WRITER.model, summary, results }, null, 1));
  console.log('Saved ' + path.relative(ROOT, out));
}
main().catch(e => { console.error('FAILED', e.status || '', e.message); process.exit(1); });
