// A key written twice in one object of app/i18n.js silently replaces the first:
// on 2026-12-21 a new `done: 'Done'` replaced the function `done(...)` and broke
// the facts check. This scans the source for such duplicates.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// Duplicate keys per object literal, with the line of the second one.
function duplicateKeys(src) {
  const out = [];
  const stack = [];
  let i = 0, prev = '';
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c; i++;
      let depth = 0; // template literals can hold ${ ... } with braces
      while (i < n && (src[i] !== q || depth > 0)) {
        if (src[i] === '\\') { i += 2; continue; }
        if (q === '`' && src[i] === '$' && src[i + 1] === '{') { depth++; i += 2; continue; }
        if (q === '`' && depth > 0 && src[i] === '}') { depth--; }
        i++;
      }
      i++; prev = 'str'; continue;
    }
    if (c === '{') { stack.push(new Map()); prev = '{'; i++; continue; }
    if (c === '}') { stack.pop(); prev = '}'; i++; continue; }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < n && /[\w$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      let k = j;
      while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
      if ((prev === '{' || prev === ',') && src[k] === ':' && stack.length) {
        const keys = stack[stack.length - 1];
        const at = src.slice(0, i).split('\n').length;
        if (keys.has(word)) out.push(word + ' (line ' + at + ', first on line ' + keys.get(word) + ')');
        else keys.set(word, at);
      }
      prev = 'word'; i = j; continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

test('the scanner finds a duplicate and ignores nested and quoted keys', () => {
  assert.deepStrictEqual(duplicateKeys("x = { a: 1, b: { a: 2 }, s: 'a: 3', a: () => 4 };"), ['a (line 1, first on line 1)']);
  assert.deepStrictEqual(duplicateKeys('x = { a: `${ {a: 1}.a }`, b: 2 };'), []);
});

test('app/i18n.js has no key twice in one object', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'i18n.js'), 'utf8');
  assert.deepStrictEqual(duplicateKeys(src), []);
});
