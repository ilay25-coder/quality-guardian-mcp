#!/usr/bin/env node
import { loadConfig } from '../core/config.js';
import { openDb, startRun, finishRun, writeViolation, seedBaselineFromRun } from '../core/baseline.js';

async function main() {
  const cfg = loadConfig();
  const db = openDb(cfg.storage.dbPath);

  const runId = startRun(db, { trigger: 'baseline-seed', scope: 'empty' });
  // W1: empty run so the DB is usable immediately; real collectors land in W2.
  finishRun(db, runId, { violations_count: 0, new_count: 0, fixed_count: 0, metadata: { note: 'W1 empty seed' } });

  const seeded = seedBaselineFromRun(db, runId);
  db.close();

  process.stdout.write(
    `Seeded quality.db at ${cfg.storage.dbPath}. run_id=${runId}, baseline entries added: ${seeded}.\n`
  );
}

main().catch((e) => {
  process.stderr.write(`baseline-seed failed: ${e.stack || e}\n`);
  process.exit(1);
});
