// Interface text: the file loads, and German covers every English string.
// Run: node --test tests/i18n.test.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

global.window = {};
require('../app/i18n.js');

test('English and German have the same keys', () => {
  const S = window.makeStrings('Acme');
  const missing = [];
  const walk = (en, de, path) => {
    Object.keys(en).forEach(k => {
      if (!(k in de)) { missing.push(path + k); return; }
      if (en[k] && typeof en[k] === 'object' && !Array.isArray(en[k])) walk(en[k], de[k], path + k + '.');
    });
  };
  walk(S.en, S.de, '');
  assert.deepEqual(missing, []);
});

test('text functions return text', () => {
  const S = window.makeStrings('Acme');
  ['en', 'de'].forEach(l => {
    assert.equal(typeof S[l].ui.site.sub('2026-12-04', 1, 'Gemini'), 'string');
    assert.equal(typeof S[l].questionsSub(5), 'string');
    assert.equal(typeof S[l].missingShort(1, 2), 'string');
  });
});

test('every explain-mode key used in the app has a text', () => {
  const S = window.makeStrings('Acme');
  const code = require('fs').readFileSync(require('path').join(__dirname, '../app/app.js'), 'utf8');
  const keys = new Set([...code.matchAll(/data-x="([\w.]+)"/g)].map(m => m[1]));
  ['overview', 'questions', 'radar', 'runs', 'sources', 'impact', 'website', 'write', 'library'].forEach(t => keys.add('tab.' + t));
  ['cited', 'mentioned', 'absent', 'notrun', 'inactive'].forEach(k => keys.add('st.' + k));
  ['statement', 'definition', 'figure', 'case', 'quote', 'faq'].forEach(t => keys.add('type.' + t));
  ['now', 'next', 'later'].forEach(h => keys.add('hz.' + h));
  ['en', 'de'].forEach(l => {
    const missing = [...keys].filter(k => !Array.isArray(S[l].x[k]) || S[l].x[k].length !== 2);
    assert.deepEqual(missing, [], l);
  });
});
