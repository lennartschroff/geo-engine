// Unit tests for app/charts.js (SVG builders). Run: node --test tests/charts.test.js
'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const CH = require('../app/charts.js');

describe('niceMax', () => {
  test('rounds up to a clean step and never exceeds 100', () => {
    assert.equal(CH.niceMax([42, 37]), 50);
    assert.equal(CH.niceMax([13]), 15);
    assert.equal(CH.niceMax([97]), 100);
    assert.equal(CH.niceMax([0, 0]), 10);
  });
  test('respects a floor', () => assert.equal(CH.niceMax([4], 30), 30));
});

describe('scalePoints', () => {
  test('first and last points span the width, value maps to height', () => {
    const p = CH.scalePoints([0, 50, 100], 100, 50, 100);
    assert.deepEqual(p, [[0, 50], [50, 25], [100, 0]]);
  });
  test('a single point sits in the middle', () => {
    assert.deepEqual(CH.scalePoints([10], 80, 40, 20), [[40, 20]]);
  });
});

describe('lineChart', () => {
  const svg = CH.lineChart({ values: [27, 30, 42], labels: ['W1', 'W2', 'W3'], markers: { 1: 'A' }, alt: 'Trend <test>' });
  test('one hover column per point, with tooltip text', () => {
    assert.equal((svg.match(/class="hx"/g) || []).length, 3);
    assert.match(svg, /data-tt="W3: 42%"/);
  });
  test('draws event markers and escapes the label', () => {
    assert.match(svg, /class="evmark"/);
    assert.match(svg, /aria-label="Trend &lt;test&gt;"/);
  });
  test('empty data gives empty output', () => assert.equal(CH.lineChart({ values: [] }), ''));
  test('a confidence band is drawn only when it matches the values', () => {
    assert.match(CH.lineChart({ values: [1, 2], ci: [{ lo: 0, hi: 3 }, { lo: 1, hi: 4 }] }), /opacity=".12"/);
    assert.doesNotMatch(CH.lineChart({ values: [1, 2], ci: [{ lo: 0, hi: 3 }] }), /opacity=".12"/);
  });
});

describe('ring / sparkline / bars', () => {
  test('ring clamps and shows a dash for missing data', () => {
    assert.match(CH.ring(140), />100%</);
    assert.match(CH.ring(null), />–</);
  });
  test('sparkline needs at least two values', () => {
    assert.equal(CH.sparkline([5]), '');
    assert.match(CH.sparkline([1, 2, 3]), /<svg class="spark"/);
  });
  test('stackBar skips zero parts and reports shares', () => {
    const html = CH.stackBar([{ value: 3, color: 'a', label: 'Cited' }, { value: 0, color: 'b', label: 'X' }, { value: 1, color: 'c', label: 'Absent' }]);
    assert.equal((html.match(/data-tt=/g) || []).length, 2);
    assert.match(html, /Cited: 3 \(75%\)/);
  });
  test('histogram buckets 0-100 scores, 100 goes in the last bucket', () => {
    const html = CH.histogram([5, 15, 99, 100], { tip: (lo, hi, n) => lo + '-' + hi + '=' + n });
    assert.match(html, /0-20=2/);
    assert.match(html, /80-100=2/);
  });
});

describe('radarChart', () => {
  const items = [
    { ring: 0, sector: 0, n: 1, tt: 'A <b>', tracked: true, attrs: 'data-x="1"' },
    { ring: 0, sector: 0, n: 2 },
    { ring: 2, sector: 1, n: 3 },
  ];
  const svg = CH.radarChart(items, ['Repair', 'E-bikes'], { rings: ['Now', 'Next', 'Later'], alt: 'Trend radar' });
  test('three rings, one dot per item, labels escaped', () => {
    assert.equal((svg.match(/class="tradar-d"/g) || []).length, 3);
    assert.match(svg, /aria-label="Trend radar"/);
    assert.match(svg, />Repair</); assert.match(svg, />Later</);
    assert.match(svg, /data-tt="A &lt;b&gt;"/);
    assert.match(svg, /data-x="1"/);
    assert.match(svg, /var\(--signal\)/);
  });
  test('dots in the same cell do not share a position', () => {
    const pos = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="10"/g)].map(m => m[1] + ',' + m[2]);
    assert.equal(new Set(pos).size, 3);
  });
  test('inner ring dots sit closer to the centre than outer ones', () => {
    const d = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="10"/g)].map(m => Math.hypot(m[1] - 200, m[2] - 200));
    assert.ok(d[0] < 50 && d[1] < 50 && d[2] > 100);
  });
  test('no items, no sectors: still a valid empty radar', () => {
    assert.match(CH.radarChart([], []), /^<svg[\s\S]*<\/svg>$/);
  });
});

describe('compareChart', () => {
  const data = { labels: ['10-05', '10-12', '10-19'], series: [{ name: 'Work', color: 'red', values: [10, 40, 60] }, { name: 'Hold', color: 'blue', values: [10, null, 12] }], mark: 1, tips: ['a', 'b', 'c'], alt: 'alt text' };
  test('draws both lines, the start marker and a hover column per week', () => {
    const svg = CH.compareChart(data, { w: 600, h: 200 });
    assert.equal((svg.match(/<path /g) || []).length, 2);
    assert.ok(svg.includes('class="evline"'));
    assert.equal((svg.match(/class="hx"/g) || []).length, 3);
    assert.ok(svg.includes('aria-label="alt text"'));
  });
  test('a gap in a series breaks the line instead of drawing to zero', () => {
    const svg = CH.compareChart(data);
    assert.equal((svg.match(/M/g) || []).length, 3);
  });
  test('empty data gives an empty string', () => {
    assert.equal(CH.compareChart({ labels: [], series: [] }), '');
  });
});
