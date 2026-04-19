import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Knip collector — wraps `npx knip --reporter json` in the configured scan root.
 *
 * Knip finds unused files, exports, dependencies, and configuration for JS/TS projects.
 * We only invoke it if:
 *   - tools.knip.enabled === true
 *   - scan.rootPath has a package.json (knip needs a Node project to reason about)
 * Otherwise we return an empty finding set with a soft note in metadata.
 *
 * Output is mapped into our unified violation shape:
 *   { tool, rule_id, severity, category, file, line, message }
 */
export async function runKnip(cfg) {
  const toolCfg = cfg.tools?.knip;
  if (!toolCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };

  const root = cfg.scan.rootPath;
  if (!fs.existsSync(path.join(root, 'package.json'))) {
    return { findings: [], meta: { skipped: 'no package.json at scan root' } };
  }

  const timeoutMs = (toolCfg.timeoutSec ?? 90) * 1000;
  const proc = spawnSync('npx', ['--yes', 'knip', '--reporter', 'json', '--no-exit-code'], {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (proc.error) {
    return { findings: [], meta: { error: String(proc.error.message || proc.error) } };
  }

  let data;
  try {
    data = JSON.parse(proc.stdout || '{}');
  } catch {
    return { findings: [], meta: { error: 'knip output is not valid JSON', stderr: (proc.stderr || '').slice(0, 400) } };
  }

  const findings = [];
  const push = (ruleId, severity, file, line, message) =>
    findings.push({
      tool: 'knip',
      rule_id: ruleId,
      severity,
      category: 'dead_code',
      file,
      line: line ?? null,
      message,
    });

  // Knip 5.x JSON shape: { files: [...], issues: { <file>: { [type]: [{name, line, col}] } } }
  for (const file of data.files || []) {
    push('knip-unused-file', 'warning', file, null, 'Unused file (no imports detected)');
  }

  const issueMap = data.issues && typeof data.issues === 'object' ? data.issues : {};
  const TYPE_RULES = {
    dependencies: ['knip-unused-dependency', 'Unused dependency'],
    devDependencies: ['knip-unused-dev-dependency', 'Unused devDependency'],
    unlisted: ['knip-unlisted-dependency', 'Unlisted dependency used in code'],
    binaries: ['knip-unused-binary', 'Unused binary'],
    unresolved: ['knip-unresolved-import', 'Unresolved import'],
    exports: ['knip-unused-export', 'Unused export'],
    types: ['knip-unused-type', 'Unused TypeScript type'],
    enumMembers: ['knip-unused-enum-member', 'Unused enum member'],
    classMembers: ['knip-unused-class-member', 'Unused class member'],
    duplicates: ['knip-duplicate-export', 'Duplicate export'],
  };

  for (const [file, buckets] of Object.entries(issueMap)) {
    if (!buckets || typeof buckets !== 'object') continue;
    for (const [type, items] of Object.entries(buckets)) {
      const rule = TYPE_RULES[type];
      if (!rule) continue;
      if (!Array.isArray(items)) continue;
      for (const it of items) {
        const name = typeof it === 'string' ? it : (it?.name ?? String(it));
        const line = typeof it === 'object' ? (it?.line ?? null) : null;
        push(rule[0], 'warning', file, line, `${rule[1]}: ${name}`);
      }
    }
  }

  return { findings, meta: { filesReported: (data.files || []).length, issueFiles: Object.keys(issueMap).length } };
}
