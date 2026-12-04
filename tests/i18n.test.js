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
