import Database from 'better-sqlite3';
import fs from 'node:fs';
import { execSync } from 'node:child_process';

/**
 * Dead DB columns detector.
 *
 * Config:
 *   customDetectors.deadDbColumns.enabled
 *   customDetectors.deadDbColumns.dbPath
 *   customDetectors.deadDbColumns.excludeTables — array of table names to skip
 *   customDetectors.deadDbColumns.minColumnLength — default 4 to avoid false positives on 'id', 'ts', etc.
 *
 * Strategy:
 *   1. Enumerate tables from sqlite_master.
 *   2. PRAGMA table_info(table) to get column list.
 *   3. For each column (length >= minColumnLength, not in common whitelist), grep scan root.
 *      "Used" = appears at least once outside migrations/schema.
 *   4. Report columns that appear 0 times in code as dead.
 *
 * Limitations:
 *   - Does NOT parse raw SQL with aliases (table.col). Grep sees column names as words.
 *   - Columns only referenced inside CREATE TABLE / ALTER TABLE migrations are flagged — this is by design (unused schema).
 */

const COMMON_COLUMN_WORDS = new Set([
  'id', 'name', 'type', 'status', 'data', 'meta', 'config', 'role', 'value', 'key',
  'url', 'text', 'body', 'time', 'date', 'user', 'flag', 'mode', 'code',
]);

export async function runDeadDbColumns(cfg) {
  const dCfg = cfg.customDetectors?.deadDbColumns;
  if (!dCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };
  if (!dCfg.dbPath || !fs.existsSync(dCfg.dbPath)) {
    return { findings: [], meta: { skipped: 'db not found: ' + dCfg.dbPath } };
  }

  const minLen = dCfg.minColumnLength ?? 4;
  const excludeTables = new Set([...(dCfg.excludeTables || []), 'sqlite_sequence']);

  const db = new Database(dCfg.dbPath, { readonly: true });
  let tables = [];
  try {
    tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
      .all()
      .map((r) => r.name)
      .filter((n) => !excludeTables.has(n));
  } catch (e) {
    db.close();
    return { findings: [], meta: { error: String(e.message || e) } };
  }

  const findings = [];
  const root = cfg.scan.rootPath;
  const excludes = cfg.scan.excludeGlobs || [];
  // Exclude migrations / schema files from "usage" — presence only there = dead.
  const schemaExcludes = ['**/db-migrations.php', '**/migrations/**', '**/*.sql', '**/db.php'];
  const combinedExcludes = [...excludes, ...schemaExcludes];

  let checked = 0, dead = 0;

  for (const t of tables) {
    // Defensive: table names in this project are all [a-zA-Z0-9_], so direct interpolation is safe.
    // better-sqlite3 doesn't bind parameters into PRAGMA, so we must interpolate.
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(t)) continue;
    let cols = [];
    try {
      cols = db.prepare(`PRAGMA table_info("${t}")`).all();
    } catch {
      continue;
    }
    for (const c of cols) {
      const col = c.name;
      if (col.length < minLen) continue;
      if (COMMON_COLUMN_WORDS.has(col.toLowerCase())) continue;
      checked++;

      // Word-boundary grep to avoid substring false-positives.
      const pattern = `\\b${col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`;
      const excludeArgs = combinedExcludes.map((g) => `--glob '!${g}'`).join(' ');
      let found = false;
      try {
        execSync(
          `command -v rg >/dev/null 2>&1 && rg --count-matches --max-count 1 --quiet ${excludeArgs} -e ${JSON.stringify(pattern)} ${JSON.stringify(root)}`,
          { timeout: 5000, stdio: 'ignore', shell: '/bin/bash' }
        );
        found = true;
      } catch {
        found = false;
      }
      if (!found) {
        dead++;
        findings.push({
          tool: 'dead-db-columns',
          rule_id: 'dead-db-column',
          severity: 'warning',
          category: 'dead_code',
          file: `schema:${t}`,
          line: null,
          message: `Table "${t}" has column "${col}" (${c.type}) that is never referenced outside migrations/schema`,
        });
      }
    }
  }

  db.close();
  return { findings, meta: { tables: tables.length, columnsChecked: checked, dead } };
}
