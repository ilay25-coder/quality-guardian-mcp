import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Deptrac collector.
 *
 * Runs `deptrac analyse --config-file <yaml> --formatter json --output <file>`
 * and converts layer boundary violations into QG findings.
 *
 * Deptrac is PHP-based and typically installed via `composer global require
 * deptrac/deptrac` (native 4.x, canonical). Legacy `qossmic/deptrac-shim` 1.x
 * is also supported via the file-grouped JSON branch. If neither a bundled PHAR
 * nor a PATH binary is found, this collector returns `skipped`. The open-source
 * Quality Guardian doesn't ship deptrac — users supply it themselves.
 *
 * Config (cfg.tools.deptrac):
 *   enabled     boolean
 *   binary      absolute path (default: vendor/bin/deptrac, fallback to PATH)
 *   configFile  path to deptrac.yaml (default: rules/tehprof-support/deptrac.yaml)
 *   timeoutSec  default 120
 */

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function resolveBinary(toolCfg) {
  const explicit = toolCfg?.binary;
  if (explicit) return explicit;
  const bundled = path.join(PROJECT_ROOT, 'vendor', 'bin', 'deptrac');
  if (fs.existsSync(bundled)) return bundled;
  return 'deptrac';
}

function binaryExists(bin) {
  if (path.isAbsolute(bin)) return fs.existsSync(bin);
  const check = spawnSync('command', ['-v', bin], { encoding: 'utf8', shell: '/bin/bash' });
  return check.status === 0;
}

function relFile(absPath, root) {
  if (!absPath) return '';
  const n = path.resolve(absPath);
  const r = path.resolve(root);
  if (n === r) return '';
  if (n.startsWith(r + path.sep)) return n.slice(r.length + 1);
  return absPath;
}

export async function runDeptrac(cfg) {
  const toolCfg = cfg.tools?.deptrac;
  if (!toolCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };

  const bin = resolveBinary(toolCfg);
  if (!binaryExists(bin)) {
    return { findings: [], meta: { skipped: `deptrac binary not found: ${bin}` } };
  }

  const configFile = toolCfg.configFile
    ? path.resolve(toolCfg.configFile)
    : path.join(PROJECT_ROOT, 'rules', 'tehprof-support', 'deptrac.yaml');
  if (!fs.existsSync(configFile)) {
    return { findings: [], meta: { skipped: `deptrac config not found: ${configFile}` } };
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-dt-'));
  const outPath = path.join(tmp, 'deptrac.json');
  const timeoutMs = (toolCfg.timeoutSec ?? 120) * 1000;

  // Deptrac PHAR is run via `php <phar>`. Plain binary on PATH is called directly.
  const isPhar = bin.endsWith('.phar') || /\.phar$/.test(bin);
  const cmd = isPhar ? 'php' : bin;
  const args = isPhar ? [bin, 'analyse'] : ['analyse'];
  args.push('--config-file', configFile, '--formatter', 'json', '--output', outPath, '--no-interaction');

  try {
    const proc = spawnSync(cmd, args, {
      cwd: cfg.scan.rootPath,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
    });

    if (proc.error) {
      return { findings: [], meta: { error: String(proc.error.message || proc.error) } };
    }
    if (!fs.existsSync(outPath)) {
      return {
        findings: [],
        meta: {
          error: 'deptrac did not produce JSON output',
          stderr: (proc.stderr || '').slice(0, 400),
        },
      };
    }

    let data;
    try {
      data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    } catch (e) {
      return { findings: [], meta: { error: 'deptrac JSON parse error: ' + e.message } };
    }

    const findings = [];
    // Three supported JSON shapes:
    //  deptrac 0.x flat:            { Report: { Violations: [{ file, line, class, dependency, ... }] } }
    //  deptrac 1.x/4.x file-grouped: { Report: {...}, files: { <abs-path>: { messages: [{message, line, type}], violations: N } } }
    //  deptrac 2.x/3.x experimental: { violations: [...] }
    // Note: in 4.x `Report.Violations` is a COUNT (number), not an array — `??` treats
    // numbers as non-nullish, so `flat` falls through to `data?.Violations` (undefined)
    // and we land in the `else if (data?.files ...)` branch. Correct by design.
    const flat = data?.violations ?? data?.Report?.Violations ?? data?.Violations;
    if (Array.isArray(flat)) {
      for (const v of flat) {
        const file = relFile(v.file || v.File || '', cfg.scan.rootPath);
        const line = v.line || v.Line || null;
        const from = v.class || v.dependerClass || v.depender || v.From || '';
        const to = v.dependency || v.dependentClass || v.dependent || v.To || '';
        const fromLayer = v.depender_layer || v.fromLayer || v.layer || '';
        const toLayer = v.dependent_layer || v.toLayer || '';
        findings.push({
          tool: 'deptrac',
          rule_id: 'layer-violation',
          severity: 'warning',
          category: 'architecture',
          file,
          line,
          message: `Layer violation: ${fromLayer || '?'} → ${toLayer || '?'} (${from} → ${to})`,
        });
      }
    } else if (data?.files && typeof data.files === 'object') {
      for (const [absFile, payload] of Object.entries(data.files)) {
        const rel = relFile(absFile, cfg.scan.rootPath);
        const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
        for (const m of msgs) {
          if (m?.type && m.type !== 'error' && m.type !== 'warning') continue;
          findings.push({
            tool: 'deptrac',
            rule_id: 'layer-violation',
            severity: m.type === 'warning' ? 'info' : 'warning',
            category: 'architecture',
            file: rel,
            line: m.line ?? null,
            message: String(m.message || '').slice(0, 240),
          });
        }
      }
    }

    return {
      findings,
      meta: { configFile, violationsCount: findings.length },
    };
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
}
