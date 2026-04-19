#!/usr/bin/env node
/**
 * Smoke test for digest.js — text + JSON format, severity filter, empty DB handling.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openDb, startRun, finishRun, writeViolation } from '../src/core/baseline.js';
import { renderDigest } from '../src/core/digest.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-digest-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

const dbPath = path.join(tmp, 'quality.db');

// 1. Empty DB — digest returns a placeholder, not an error
const emptyCfg = { storage: { dbPath }, reporters: { digest: { topN: 10 } } };
const empty = openDb(dbPath); empty.close();     // ensure schema
const emptyText = renderDigest(emptyCfg);
const emptyJson = renderDigest(emptyCfg, { format: 'json' });

const assertions = [
  ['empty DB text has "no runs yet"', /no runs yet/i.test(emptyText)],
  ['empty DB JSON has empty:true', emptyJson && emptyJson.empty === true],
];

// 2. Seed a run with a critical + warning finding
const db = openDb(dbPath);
const runId = startRun(db, { trigger: 'test', scope: 'full' });
writeViolation(db, runId, { tool: 'semgrep', rule_id: 'r1', severity: 'CRITICAL', category: 'security', file: '/x.php', line: 1, message: 'sev-critical' });
writeViolation(db, runId, { tool: 'semgrep', rule_id: 'r2', severity: 'WARNING', category: 'style',    file: '/y.php', line: 2, message: 'sev-warning' });
finishRun(db, runId, { violations_count: 2, new_count: 2, fixed_count: 0, metadata: {} });
db.close();

// 3. Text digest contains both
const text = renderDigest(emptyCfg);
assertions.push(['text digest mentions run id', new RegExp(`#${runId}`).test(text)]);
assertions.push(['text digest mentions CRITICAL', /CRITICAL/i.test(text)]);
assertions.push(['text digest mentions WARNING', /WARNING/i.test(text)]);

// 4. JSON digest has structure
const json = renderDigest(emptyCfg, { format: 'json' });
assertions.push(['json digest has run_id', json.run_id === runId]);
assertions.push(['json digest has top array', Array.isArray(json.top)]);
assertions.push(['json digest has by_severity', json.by_severity && typeof json.by_severity === 'object']);

// 5. Severity filter works
const critical = renderDigest(emptyCfg, { format: 'json', severity: 'CRITICAL' });
assertions.push(['severity=CRITICAL filter: all top are CRITICAL',
  critical.top.every(v => v.severity === 'CRITICAL')]);
assertions.push(['severity=CRITICAL filter: at least 1 finding', critical.top.length >= 1]);

// 6. topN limit respected
const limited = renderDigest(emptyCfg, { format: 'json', limit: 1 });
assertions.push(['topN=1 returns at most 1', limited.top.length <= 1]);

let failed = 0;
for (const [label, ok] of assertions) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
}

if (failed > 0) {
  console.log(`\nFAIL — ${failed} assertion(s) failed`);
  process.exit(1);
}
console.log(`\nPASS — ${assertions.length}/${assertions.length} assertions OK`);
process.exit(0);
