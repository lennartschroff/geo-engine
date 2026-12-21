#!/usr/bin/env node
// Providers the answers name that are not on the competitor list, for the
// Python side (monitoring/missed_names.py). Runs the app's own rule
// (missedCompetitors in app/monitor.js), so the app and the weekly check
// suggest the same names.
// stdin: {"rows": [...], "brand": ["Acme"], "competitors": ["Fabrikam"], "exclude": []}
// stdout: [{"name": "...", "answers": 3, "questions": ["q1"]}, ...]
'use strict';
const M = require('../app/monitor.js');
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const j = JSON.parse(input || '{}');
  const out = M.missedCompetitors(j.rows || [], j.brand || [], j.competitors || [], { exclude: j.exclude || [] });
  process.stdout.write(JSON.stringify(out) + '\n');
});
