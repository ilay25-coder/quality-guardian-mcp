#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { loadConfig } from '../core/config.js';
import {
  openDb,
  startRun,
  finishRun,
  writeViolation,
  seedBaselineFromRun,
} from '../core/baseline.js';

import { runKnip } from '../collectors/knip.js';
import { runSemgrepCustom } from '../collectors/semgrep-custom.js';
import { runPhpMetrics } from '../collectors/phpmetrics.js';
import { runDeptrac } from '../collectors/deptrac.js';
import { runDeadI18nKeys } from '../custom-detectors/dead-i18n-keys.js';
import { runDeadDbColumns } from '../custom-detectors/dead-db-columns.js';
import { runDeadCssClasses } from '../custom-detectors/dead-css-classes.js';
import { getModuleFiles, knownModules } from '../bridge/architect-reader.js';
import { writeSnapshot } from '../bridge/architect-writer.js';
import { runErrorLogReporter } from '../reporters/error-log.js';

function checkMemoryGuard(minMb = 2048) {
  try {
    const free = execSync('free -m').toString();
    const lines = free.split('\n');
    const mem = lines[1]?.split(/\s+/);
    if (mem && mem[6]) {
      const available = parseInt(mem[6], 10);
      if (available < minMb) {
        process.stderr.write(`[scan] SKIP: only ${available}MB RAM available, need ${minMb}MB\n`);
        return false;
      }
    }
  } catch {
    // Non-Linux or free(1) not found — skip guard.
  }
  return true;
}

async function main() {
  const args = process.argv.slice(2);
  const isSeed = args.includes('--seed-baseline');
  const skipRamGuard = args.includes('--no-ram-guard');
  const trigger = args.find((a) => a.startsWith('--trigger='))?.split('=')[1] || 'manual';

  const cfg = loadConfig();

  if (!skipRamGuard && !checkMemoryGuard(cfg.scan?.ramGuardMb ?? 2048)) {
    process.exit(2);
  }

  const db = openDb(cfg.storage.dbPath);
  const runId = startRun(db, { trigger, scope: 'full' });
  const startedAt = Date.now();

  const collectors = [
    { name: 'semgrep-custom', fn: runSemgrepCustom },
    { name: 'phpmetrics', fn: runPhpMetrics },
    { name: 'deptrac', fn: runDeptrac },
    { name: 'knip', fn: runKnip },
    { name: 'dead-i18n-keys', fn: runDeadI18nKeys },
    { name: 'dead-db-columns', fn: runDeadDbColumns },
    { name: 'dead-css-classes', fn: runDeadCssClasses },
  ];

  const timings = {};
  const meta = {};
  let total = 0;
  let newCount = 0;

  for (const { name, fn } of collectors) {
    const t0 = Date.now();
    try {
      const result = await fn(cfg);
      const findings = result.findings || [];
      meta[name] = result.meta || {};
      for (const f of findings) {
        const res = writeViolation(db, runId, f);
        if (res.status === 'open') newCount++;
        total++;
      }
      timings[name] = Date.now() - t0;
      process.stderr.write(
        `[scan] ${name}: ${findings.length} finding(s), ${timings[name]}ms\n`
      );
    } catch (err) {
      meta[name] = { error: String(err?.stack || err) };
      timings[name] = Date.now() - t0;
      process.stderr.write(`[scan] ${name} ERROR: ${err?.message || err}\n`);
    }
  }

  finishRun(db, runId, {
    violations_count: total,
    new_count: newCount,
    fixed_count: 0,
    metadata: { trigger, timings, collectors: meta, totalMs: Date.now() - startedAt },
  });

  let seeded = 0;
  if (isSeed) {
    seeded = seedBaselineFromRun(db, runId, `auto-seeded by ${trigger} scan`);
  }

  // W5 bridge: emit per-module snapshot to support-architect memory.
  // Include both open (new) and baseline findings — architect cares about the
  // full complexity/invariant landscape, not only post-seed regressions.
  try {
    const rows = db
      .prepare(
        `SELECT rule_id, tool, severity, category, file, line, message, status
         FROM quality_violations
         WHERE run_id = ? AND status IN ('open', 'baseline')`
      )
      .all(runId);
    const byFile = {};
    for (const r of rows) (byFile[r.file] ||= []).push(r);
    const modules = knownModules().map((m) => getModuleFiles(m, cfg));
    const snap = writeSnapshot({ cfg, modules, openFindingsByFile: byFile });
    if (snap?.path) {
      process.stderr.write(`[scan] snapshot written: ${snap.path} (${snap.modules} modules)\n`);
    } else if (snap?.skipped) {
      process.stderr.write(`[scan] snapshot skipped: ${snap.skipped}\n`);
    }
  } catch (err) {
    process.stderr.write(`[scan] snapshot write failed: ${err?.message || err}\n`);
  }

  // W6 reporter: mirror critical open findings into Support's error_log.
  try {
    const rep = runErrorLogReporter(cfg, db);
    if (rep?.skipped) {
      process.stderr.write(`[scan] reporter skipped: ${rep.skipped}\n`);
    } else {
      process.stderr.write(`[scan] reporter: ${rep.written} new row(s) mirrored to error_log\n`);
    }
  } catch (err) {
    process.stderr.write(`[scan] reporter failed: ${err?.message || err}\n`);
  }

  db.close();
  const totalMs = Date.now() - startedAt;
  process.stdout.write(
    `Scan done in ${totalMs}ms. run_id=${runId}, findings=${total}, new=${newCount}, fixed=0${isSeed ? `, seeded=${seeded}` : ''}.\n`
  );
}

main().catch((err) => {
  process.stderr.write(`[scan] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
