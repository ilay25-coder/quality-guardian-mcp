import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS quality_runs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at      TEXT,
  trigger          TEXT NOT NULL DEFAULT 'manual',
  scan_scope       TEXT,
  violations_count INTEGER NOT NULL DEFAULT 0,
  new_count        INTEGER NOT NULL DEFAULT 0,
  fixed_count      INTEGER NOT NULL DEFAULT 0,
  metadata_json    TEXT
);

CREATE TABLE IF NOT EXISTS quality_violations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER NOT NULL REFERENCES quality_runs(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  rule_id     TEXT NOT NULL,
  tool        TEXT NOT NULL,
  severity    TEXT NOT NULL,
  category    TEXT NOT NULL,
  file        TEXT NOT NULL,
  line        INTEGER,
  message     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  status      TEXT NOT NULL DEFAULT 'open',
  nosem       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quality_baseline (
  fingerprint   TEXT PRIMARY KEY,
  rule_id       TEXT NOT NULL,
  tool          TEXT NOT NULL,
  file          TEXT NOT NULL,
  line          INTEGER,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ack_note      TEXT
);

CREATE TABLE IF NOT EXISTS quality_trends (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  tool       TEXT NOT NULL,
  category   TEXT NOT NULL,
  count      INTEGER NOT NULL DEFAULT 0,
  new_count  INTEGER NOT NULL DEFAULT 0,
  fixed_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_qv_run         ON quality_violations(run_id);
CREATE INDEX IF NOT EXISTS idx_qv_fingerprint ON quality_violations(fingerprint);
CREATE INDEX IF NOT EXISTS idx_qv_status      ON quality_violations(status);
CREATE INDEX IF NOT EXISTS idx_qv_severity    ON quality_violations(severity);
CREATE INDEX IF NOT EXISTS idx_qv_file        ON quality_violations(file);
CREATE INDEX IF NOT EXISTS idx_qt_date_tool   ON quality_trends(date, tool);
`;

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export function fingerprintOf({ tool, rule_id, file, line, message }) {
  const normalizedMsg = (message || '').slice(0, 120);
  return crypto
    .createHash('sha256')
    .update(`${tool}|${rule_id}|${file}|${line ?? ''}|${normalizedMsg}`)
    .digest('hex')
    .slice(0, 32);
}

export function startRun(db, { trigger = 'manual', scope = 'full' } = {}) {
  const info = db
    .prepare(`INSERT INTO quality_runs (trigger, scan_scope) VALUES (?, ?)`)
    .run(trigger, scope);
  return info.lastInsertRowid;
}

export function finishRun(db, runId, { violations_count, new_count, fixed_count, metadata }) {
  db.prepare(
    `UPDATE quality_runs
     SET finished_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'),
         violations_count = ?, new_count = ?, fixed_count = ?, metadata_json = ?
     WHERE id = ?`
  ).run(violations_count, new_count, fixed_count, JSON.stringify(metadata ?? {}), runId);
}

export function isInBaseline(db, fingerprint) {
  return !!db.prepare(`SELECT 1 FROM quality_baseline WHERE fingerprint = ?`).get(fingerprint);
}

export function writeViolation(db, runId, v) {
  const fp = v.fingerprint || fingerprintOf(v);
  const status = isInBaseline(db, fp) ? 'baseline' : 'open';
  db.prepare(
    `INSERT INTO quality_violations
     (run_id, fingerprint, rule_id, tool, severity, category, file, line, message, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(runId, fp, v.rule_id, v.tool, v.severity, v.category, v.file, v.line ?? null, v.message, status);
  return { fingerprint: fp, status };
}

export function seedBaselineFromRun(db, runId, note = 'auto-seeded on first run') {
  const rows = db
    .prepare(
      `SELECT fingerprint, rule_id, tool, file, line
       FROM quality_violations WHERE run_id = ?`
    )
    .all(runId);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO quality_baseline (fingerprint, rule_id, tool, file, line, ack_note) VALUES (?, ?, ?, ?, ?, ?)`
  );
  const markBaseline = db.prepare(
    `UPDATE quality_violations SET status = 'baseline' WHERE run_id = ? AND fingerprint = ?`
  );
  const tx = db.transaction((items) => {
    for (const r of items) {
      insert.run(r.fingerprint, r.rule_id, r.tool, r.file, r.line, note);
      markBaseline.run(runId, r.fingerprint);
    }
  });
  tx(rows);
  return rows.length;
}

export function lastRunSummary(db) {
  const run = db
    .prepare(`SELECT * FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`)
    .get();
  if (!run) return null;
  const newOpen = db
    .prepare(
      `SELECT severity, category, tool, COUNT(*) as cnt
       FROM quality_violations
       WHERE run_id = ? AND status = 'open'
       GROUP BY severity, category, tool`
    )
    .all(run.id);
  return { run, newOpen };
}

export function topOpenViolations(db, { limit = 10, severity } = {}) {
  const runRow = db.prepare(`SELECT id FROM quality_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`).get();
  if (!runRow) return [];
  const sevClause = severity ? `AND severity = @sev` : '';
  return db
    .prepare(
      `SELECT rule_id, tool, severity, category, file, line, message
       FROM quality_violations
       WHERE run_id = @run AND status = 'open' ${sevClause}
       ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, file, line
       LIMIT @lim`
    )
    .all({ run: runRow.id, sev: severity ?? null, lim: limit });
}
