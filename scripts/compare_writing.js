// Head-to-head comparison of two runs of scripts/eval_writing.js: for every
// case and language, a judge reads both articles (in random order, so the
// position doesn't decide) and says which one a reader would rather get.
// Finer than the 1-5 ratings, which bunch up around 4.
//
//   node scripts/compare_writing.js output/eval-writing-A.json output/eval-writing-B.json --yes
//
// About 1.5 cents per pair with Claude Sonnet (ANTHROPIC_API_KEY in .env).
'use strict';
const fs = require('fs');
const path = require('path');
global.window = {};
const ROOT = path.resolve(__dirname, '..');
const M = require(path.join(ROOT, 'app/monitor.js'));

const JUDGE = { model: 'claude-sonnet-5', max_tokens: 800, max_searches: 0 };
const PROMPT = (lang, x, y) => [
  'Two versions of the same ' + (lang === 'de' ? 'German' : 'English') + ' article for a company website, written from the same facts. Text in square brackets is a deliberate placeholder; ignore placeholders.',
  'Which one would a reader with the title question rather read, and which would a professional editor rather publish? Judge: answers the question, clear thread, natural language, nothing invented or padded.',
  'Reply with JSON only: {"better":"X" or "Y" or "same","why":"one sentence"}',
  '', '=== X ===', x, '', '=== Y ===', y,
].join('\n');

function apiKey() {
  const line = fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n').find(l => l.startsWith('ANTHROPIC_API_KEY='));
  if (!line) throw new Error('ANTHROPIC_API_KEY missing in .env');
  return line.slice('ANTHROPIC_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
}

async function main() {
  const [fa, fb] = process.argv.slice(2).filter(x => !x.startsWith('--'));
  if (!fa || !fb) throw new Error('usage: node scripts/compare_writing.js A.json B.json');
  const A = JSON.parse(fs.readFileSync(fa, 'utf8')).results, B = JSON.parse(fs.readFileSync(fb, 'utf8')).results;
  const pairs = A.filter(a => B.some(b => b.row.case === a.row.case && b.row.lang === a.row.lang)).length;
  console.log('Estimate: ' + pairs + ' pairs, about $' + (pairs * 0.015).toFixed(2));
  if (!process.argv.includes('--yes')) { console.log('Nothing sent. Add --yes to run.'); return; }
  const key = apiKey();
  const tally = { A: 0, B: 0, same: 0 };
  let usd = 0;
  for (const a of A) {
    const b = B.find(r => r.row.case === a.row.case && r.row.lang === a.row.lang);
    if (!b) continue;
    const swap = Math.random() < 0.5;
    const [x, y] = swap ? [b.article, a.article] : [a.article, b.article];
    const r = await M.callEngine('claude', JUDGE, PROMPT(a.row.lang, x, y), key);
    usd += M.callCost('claude', JUDGE, r.usage);
    const t = r.answer_text; const i = t.indexOf('{'), j = t.lastIndexOf('}');
    let v = {}; try { v = JSON.parse(t.slice(i, j + 1)); } catch (e) { /* counted as same */ }
    const winner = v.better === 'X' ? (swap ? 'B' : 'A') : v.better === 'Y' ? (swap ? 'A' : 'B') : 'same';
    tally[winner]++;
    console.log(a.row.case + '\t' + a.row.lang + '\t' + winner + '\t' + (v.why || ''));
  }
  console.log('\nA ' + path.basename(fa) + ': ' + tally.A + '   B ' + path.basename(fb) + ': ' + tally.B + '   same: ' + tally.same + '   ($' + usd.toFixed(2) + ')');
}
main().catch(e => { console.error('FAILED', e.status || '', e.message); process.exit(1); });
