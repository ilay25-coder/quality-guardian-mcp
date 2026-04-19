#!/usr/bin/env node
/**
 * Smoke test for baseline.js — fingerprint stability + baseline snapshot + open diff.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  openDb,
  fingerprintOf,
  startRun,
  finishRun,
  isInBaseline,
  writeViolation,
  seedBaselineFromRun,
  lastRunSummary,
  topOpenViolations,
} from '../src/core/baseline.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-baseline-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} });

const dbPath = path.join(tmp, 'quality.db');
const db = openDb(dbPath);

const v1 = { tool: 'semgrep', rule_id: 'rule-a', severity: 'WARNING', category: 'security', file: '/a.php', line: 10, message: 'bad' };
const v2 = { tool: 'semgrep', rule_id: 'rule-a', severity: 'WARNING', category: 'security', file: '/b.php', line: 20, message: 'bad' };

const fp1a = fingerprintOf(v1);
const fp1b = fingerprintOf(v1);
const fp2 = fingerprintOf(v2);

const assertions = [
  ['fingerprint is deterministic', fp1a === fp1b],
  ['different file → different fingerprint', fp1a !== fp2],
  ['fingerprint is 32 hex chars (sha256 truncated)', /^[0-9a-f]{32}$/.test(fp1a)],
];

// Seed run
const run1 = startRun(db, { trigger: 'test', scope: 'full' });
writeViolation(db, run1, v1);
writeViolation(db, run1, v2);
finishRun(db, run1, { violations_count: 2, new_count: 2, fixed_count: 0, metadata: {} });
seedBaselineFromRun(db, run1, 'test seed');

assertions.push(['v1 in baseline after seed', isInBaseline(db, fp1a) === true]);
assertions.push(['v2 in baseline after seed', isInBaseline(db, fp2) === true]);

// Second run — same findings, no new
const run2 = startRun(db, { trigger: 'test', scope: 'full' });
writeViolation(db, run2, v1);
writeViolation(db, run2, v2);
finishRun(db, run2, { violations_count: 2, new_count: 0, fixed_count: 0, metadata: {} });

const summary = lastRunSummary(db);
assertions.push(['lastRunSummary returns object', summary && typeof summary === 'object']);

// Third run — new finding
const run3 = startRun(db, { trigger: 'test', scope: 'full' });
writeViolation(db, run3, v1);
writeViolation(db, run3, v2);
const v3 = { tool: 'phpstan', rule_id: 'rule-x', severity: 'CRITICAL', category: 'correctness', file: '/c.php', line: 5, message: 'broken' };
writeViolation(db, run3, v3);
finishRun(db, run3, { violations_count: 3, new_count: 1, fixed_count: 0, metadata: {} });

const fp3 = fingerprintOf(v3);
assertions.push(['v3 NOT in baseline (new)', isInBaseline(db, fp3) === false]);

const open = topOpenViolations(db, { limit: 10 });
assertions.push(['topOpenViolations returns array', Array.isArray(open)]);

let failed = 0;
for (const [label, ok] of assertions) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failed++;
}

db.close();

if (failed > 0) {
  console.log(`\nFAIL — ${failed} assertion(s) failed`);
  process.exit(1);
}
console.log(`\nPASS — ${assertions.length}/${assertions.length} assertions OK`);
process.exit(0);
