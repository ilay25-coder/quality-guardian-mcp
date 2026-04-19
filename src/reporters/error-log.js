import Database from 'better-sqlite3';
import fs from 'node:fs';

/**
 * W6 reporter — mirrors CRITICAL, open findings from the current scan into
 * Support's `error_log` table so the existing Errors dashboard surfaces them
 * alongside application errors.
 *
 * Dedup contract (complementary to error-log.php::auto_resolve_errors F339+F365):
 *   - source  = 'quality'
 *   - module  = 'quality.<category>'  — protected from auto-resolve
 *   - message = '[QG] <rule_id> @ <file>:<line> — <msg>'
 *
 * Config (cfg.reporters.error_log):
 *   enabled
 *   targetDb   — path to support.db
 *   source     — default 'quality'
 *   modulePrefix — default 'quality.'
 *
 * Design: idempotent. Writes only rows not already present (same message).
 * Does NOT remove old rows — user resolves manually from the Errors UI, or
 * the W6 Snooze button promotes the QG finding to baseline (future scan won't
 * emit it again).
 */

export function runErrorLogReporter(cfg, qgDb) {
  const rpCfg = cfg.reporters?.error_log;
  if (!rpCfg?.enabled) return { skipped: 'disabled', written: 0 };
  const dbPath = rpCfg.targetDb;
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { skipped: 'target db missing: ' + dbPath, written: 0 };
  }
  const source = rpCfg.source || 'quality';
  const modulePrefix = rpCfg.modulePrefix || 'quality.';

  const latestRun = qgDb
    .prepare(`SELECT id FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`)
    .get();
  if (!latestRun) return { skipped: 'no runs yet', written: 0 };

  const rows = qgDb
    .prepare(
      `SELECT rule_id, tool, severity, category, file, line, message
       FROM quality_violations
       WHERE run_id = ? AND status = 'open' AND severity = 'critical'`
    )
    .all(latestRun.id);

  if (!rows.length) return { written: 0, run_id: latestRun.id };

  const support = new Database(dbPath, { fileMustExist: true });
  support.pragma('journal_mode = WAL');
  const findExisting = support.prepare(
    `SELECT id FROM error_log WHERE source = ? AND module = ? AND message = ? AND resolved = 0 LIMIT 1`
  );
  const insert = support.prepare(
    `INSERT INTO error_log (severity, source, module, message)
     VALUES ('error', ?, ?, ?)`
  );

  let written = 0;
  const tx = support.transaction((items) => {
    for (const r of items) {
      const module = modulePrefix + (r.category || 'unknown');
      const msg = `[QG] ${r.rule_id} @ ${r.file}${r.line ? ':' + r.line : ''} — ${(r.message || '').slice(0, 220)}`;
      if (findExisting.get(source, module, msg)) continue;
      insert.run(source, module, msg);
      written++;
    }
  });
  tx(rows);
  support.close();
  return { written, run_id: latestRun.id };
}
