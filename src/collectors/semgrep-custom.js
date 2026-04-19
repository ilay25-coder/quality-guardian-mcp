import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Semgrep (custom rules) collector.
 *
 * Spawns `semgrep --config <ruleDir1> --config <ruleDir2> --json <scan.rootPath>`
 * with the rule directories declared in `cfg.tools.semgrep.rulesDirs`.
 *
 * Severity and category come from `rule.metadata.severity` / `rule.metadata.category`
 * (authoritative). We fall back to Semgrep's own severity tag if metadata is absent.
 *
 * Output shape per finding:
 *   { tool: 'semgrep', rule_id, severity, category, file, line, message }
 */

const SEVERITY_MAP = {
  // Semgrep → QG normalization (fallback only; metadata wins).
  ERROR: 'critical',
  WARNING: 'warning',
  INFO: 'info',
};

function normaliseSeverity(meta, semgrepSeverity) {
  const metaSev = meta?.severity;
  if (metaSev && ['critical', 'warning', 'info'].includes(metaSev)) return metaSev;
  return SEVERITY_MAP[semgrepSeverity] || 'warning';
}

function normaliseCategory(meta) {
  const c = meta?.category;
  return typeof c === 'string' && c.length ? c : 'invariant';
}

function stripCheckPrefix(checkId) {
  // Semgrep returns e.g. "support.legacy-notify-function-call" when loaded from a file.
  const i = checkId.lastIndexOf('.');
  return i >= 0 ? checkId.slice(i + 1) : checkId;
}

function relativiseFile(absPath, scanRoot) {
  if (!absPath) return '';
  const norm = path.resolve(absPath);
  const root = path.resolve(scanRoot);
  if (norm === root) return '';
  if (norm.startsWith(root + path.sep)) return norm.slice(root.length + 1);
  return norm;
}

export async function runSemgrepCustom(cfg) {
  const toolCfg = cfg.tools?.semgrep;
  if (!toolCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };

  const root = cfg.scan.rootPath;
  if (!fs.existsSync(root)) {
    return { findings: [], meta: { skipped: 'scan root not found: ' + root } };
  }

  // Resolve rules dirs relative to the project root (where config.local.json lives).
  // `import.meta.url` → /srv/tools/quality-guardian-mcp/src/collectors/semgrep-custom.js
  // project root is two levels up from src/.
  const projectRoot = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    '..',
    '..'
  );
  const rulesDirs = (toolCfg.rulesDirs || []).map((p) =>
    path.isAbsolute(p) ? p : path.join(projectRoot, p)
  );

  // Collect only files that match the semgrep rules naming convention. Other
  // YAMLs (e.g. deptrac.yaml) may live in the same directory without tripping
  // up semgrep's schema validator.
  const ruleFilePattern = toolCfg.ruleFilePattern || /^(support|rules|semgrep)([-_.].*)?\.ya?ml$/i;
  const ruleFiles = [];
  for (const dir of rulesDirs) {
    if (!fs.existsSync(dir)) continue;
    const stat = fs.statSync(dir);
    if (stat.isFile()) {
      ruleFiles.push(dir);
      continue;
    }
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      try {
        if (fs.statSync(full).isFile() && ruleFilePattern.test(entry)) {
          ruleFiles.push(full);
        }
      } catch {}
    }
  }
  if (!ruleFiles.length) {
    return {
      findings: [],
      meta: { skipped: 'no semgrep rule files matched: ' + rulesDirs.join(', ') },
    };
  }

  const args = [];
  for (const file of ruleFiles) {
    args.push('--config', file);
  }
  args.push('--json', '--quiet', '--metrics=off', '--no-git-ignore', '--disable-version-check');

  // Honour exclude globs from scan config so semgrep doesn't wander into node_modules/vendor/data.
  for (const g of cfg.scan.excludeGlobs || []) {
    args.push('--exclude', g.replace(/^\*\*\//, '').replace(/\/\*\*$/, '').replace(/^\*\*/, '*'));
  }

  args.push(root);

  const timeoutMs = (toolCfg.timeoutSec ?? 120) * 1000;
  const proc = spawnSync('semgrep', args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });

  if (proc.error) {
    return { findings: [], meta: { error: String(proc.error.message || proc.error) } };
  }

  let data;
  try {
    data = JSON.parse(proc.stdout || '{}');
  } catch {
    return {
      findings: [],
      meta: {
        error: 'semgrep output is not valid JSON',
        stderr: (proc.stderr || '').slice(0, 400),
      },
    };
  }

  const findings = [];
  const results = Array.isArray(data.results) ? data.results : [];
  for (const r of results) {
    const meta = r.extra?.metadata || {};
    const severity = normaliseSeverity(meta, r.extra?.severity);
    const category = normaliseCategory(meta);
    findings.push({
      tool: 'semgrep',
      rule_id: stripCheckPrefix(r.check_id || 'unknown'),
      severity,
      category,
      file: relativiseFile(r.path, root),
      line: r.start?.line ?? null,
      message: (r.extra?.message || '').split('\n')[0].slice(0, 280),
    });
  }

  const errs = Array.isArray(data.errors) ? data.errors : [];
  return {
    findings,
    meta: {
      rulesDirs,
      ruleFiles,
      resultsCount: results.length,
      errorsCount: errs.length,
      firstError: errs[0]?.message || null,
    },
  };
}
