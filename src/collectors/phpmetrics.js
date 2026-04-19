import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * PhpMetrics collector.
 *
 * Runs the bundled `vendor/bin/phpmetrics` (or any binary available on PATH
 * via cfg.tools.phpmetrics.binary) against the configured scan root and flags
 * outliers in class- and function-level metrics.
 *
 * Support is primarily procedural PHP, so function-level data is loc-only
 * (phpmetrics does not compute CC for standalone functions). For classes we
 * get ccnMethodMax, length, wmc, mi, etc.
 *
 * Config (cfg.tools.phpmetrics):
 *   enabled           boolean
 *   binary            absolute path to phpmetrics binary (default: vendor/bin/phpmetrics)
 *   paths             list of directories to scan (defaults to [scan.rootPath])
 *   classCcMax        default 15; class flagged if ccnMethodMax > this
 *   classLengthMax    default 350; class flagged if length (stmt count) > this
 *   functionLocMax    default 80; standalone function flagged if loc > this
 *   timeoutSec        default 180
 */

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function resolveBinary(toolCfg) {
  const explicit = toolCfg?.binary;
  if (explicit) return explicit;
  const bundled = path.join(PROJECT_ROOT, 'vendor', 'bin', 'phpmetrics');
  if (fs.existsSync(bundled)) return bundled;
  // Fallback: rely on PATH.
  return 'phpmetrics';
}

function binaryExists(bin) {
  if (path.isAbsolute(bin)) return fs.existsSync(bin);
  const check = spawnSync('command', ['-v', bin], { encoding: 'utf8', shell: '/bin/bash' });
  return check.status === 0;
}

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qg-pm-'));
}

export async function runPhpMetrics(cfg) {
  const toolCfg = cfg.tools?.phpmetrics;
  if (!toolCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };

  const bin = resolveBinary(toolCfg);
  if (!binaryExists(bin)) {
    return {
      findings: [],
      meta: { skipped: `phpmetrics binary not found: ${bin}` },
    };
  }

  const paths = (toolCfg.paths && toolCfg.paths.length ? toolCfg.paths : [cfg.scan.rootPath]).filter((p) =>
    fs.existsSync(p)
  );
  if (!paths.length) {
    return { findings: [], meta: { skipped: 'no phpmetrics paths exist' } };
  }

  const classCcMax = toolCfg.classCcMax ?? 15;
  const classLengthMax = toolCfg.classLengthMax ?? 350;
  const functionLocMax = toolCfg.functionLocMax ?? 80;
  const timeoutMs = (toolCfg.timeoutSec ?? 180) * 1000;

  const tmp = makeTmpDir();
  const jsonPath = path.join(tmp, 'report.json');

  try {
    const args = [`--report-json=${jsonPath}`, '--exclude=vendor,node_modules,data', ...paths];
    const proc = spawnSync(bin, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 128 * 1024 * 1024,
    });
    if (proc.error) {
      return { findings: [], meta: { error: String(proc.error.message || proc.error) } };
    }

    if (!fs.existsSync(jsonPath)) {
      return {
        findings: [],
        meta: {
          error: 'phpmetrics did not produce report.json',
          stderr: (proc.stderr || '').slice(0, 400),
        },
      };
    }

    let data;
    try {
      data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch (e) {
      return { findings: [], meta: { error: 'phpmetrics report.json parse error: ' + e.message } };
    }

    const findings = [];
    let classes = 0, functions = 0, flaggedClasses = 0, flaggedFunctions = 0;

    for (const [key, v] of Object.entries(data)) {
      if (!v || typeof v !== 'object') continue;
      const t = v._type || '';
      if (t.endsWith('\\ClassMetric') || t === 'Hal\\Metric\\ClassMetric') {
        classes++;
        const ccnMax = Number(v.ccnMethodMax) || 0;
        const length = Number(v.length) || 0;
        const loc = Number(v.loc) || 0;
        const mi = Number(v.mi) || 0;
        if (ccnMax > classCcMax) {
          flaggedClasses++;
          findings.push({
            tool: 'phpmetrics',
            rule_id: 'class-ccn-method-max',
            severity: 'warning',
            category: 'complexity',
            file: `class:${key}`,
            line: null,
            message: `Class ${key} has method with CC=${ccnMax} (>${classCcMax}); wmc=${v.wmc ?? '?'}, mi=${mi.toFixed ? mi.toFixed(1) : mi}`,
          });
        }
        if (length > classLengthMax) {
          findings.push({
            tool: 'phpmetrics',
            rule_id: 'class-length-max',
            severity: 'info',
            category: 'complexity',
            file: `class:${key}`,
            line: null,
            message: `Class ${key} has ${length} statements / ${loc} loc (>${classLengthMax}); split candidate`,
          });
        }
      } else if (t.endsWith('\\FunctionMetric') || t === 'Hal\\Metric\\FunctionMetric') {
        functions++;
        const loc = Number(v.loc) || 0;
        if (loc > functionLocMax) {
          flaggedFunctions++;
          findings.push({
            tool: 'phpmetrics',
            rule_id: 'function-loc-max',
            severity: 'info',
            category: 'complexity',
            file: `function:${key}`,
            line: null,
            message: `Function ${key} is ${loc} loc (>${functionLocMax}); refactor candidate`,
          });
        }
      }
    }

    return {
      findings,
      meta: {
        paths,
        classes,
        functions,
        flaggedClasses,
        flaggedFunctions,
        thresholds: { classCcMax, classLengthMax, functionLocMax },
      },
    };
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
}
