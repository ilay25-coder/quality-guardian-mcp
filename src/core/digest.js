import { openDb, lastRunSummary, topOpenViolations } from './baseline.js';

export function renderDigest(cfg, { format = 'text', severity, limit } = {}) {
  const db = openDb(cfg.storage.dbPath);
  const summary = lastRunSummary(db);
  const topN = limit ?? cfg.reporters?.digest?.topN ?? 10;

  if (!summary) {
    db.close();
    return format === 'json'
      ? { empty: true, message: 'No quality runs yet. Run `node src/scripts/scan.js` to seed.' }
      : 'Quality Guardian: no runs yet. Seed baseline with `npm run baseline:seed`.';
  }

  const { run, newOpen } = summary;
  const top = topOpenViolations(db, { limit: topN, severity });
  db.close();

  const buckets = newOpen.reduce((acc, r) => {
    acc[r.severity] = (acc[r.severity] || 0) + r.cnt;
    return acc;
  }, {});

  if (format === 'json') {
    return {
      run_id: run.id,
      finished_at: run.finished_at,
      total_violations: run.violations_count,
      new_violations: run.new_count,
      fixed: run.fixed_count,
      by_severity: buckets,
      top,
    };
  }

  // Currently-open count (post-seed) vs. historical "new at end of run".
  const openNow = top.length ? top.length : newOpen.reduce((a, r) => a + r.cnt, 0);

  const lines = [];
  lines.push(`Quality Guardian digest (run #${run.id}, finished ${run.finished_at ?? '—'})`);
  lines.push(
    `Total: ${run.violations_count} | Open now: ${openNow} | New at run end: ${run.new_count} | Fixed: ${run.fixed_count}`
  );
  if (Object.keys(buckets).length) {
    lines.push(`By severity: ${Object.entries(buckets).map(([s, c]) => `${s}=${c}`).join(', ')}`);
  }
  if (top.length) {
    lines.push('');
    lines.push(`Top ${top.length} open findings (not in baseline):`);
    for (const v of top) {
      lines.push(`  [${v.severity.toUpperCase()}] ${v.tool}:${v.rule_id}  ${v.file}${v.line ? ':' + v.line : ''}`);
      lines.push(`    ${v.message.slice(0, 180)}`);
    }
  } else {
    lines.push(
      run.new_count > 0
        ? `All ${run.new_count} new findings from this run have been seeded into baseline — 0 open now.`
        : 'No new findings — codebase is clean relative to baseline.'
    );
  }
  return lines.join('\n');
}
