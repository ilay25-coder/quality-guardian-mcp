import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Dead i18n keys detector.
 *
 * Config:
 *   customDetectors.deadI18nKeys.enabled
 *   customDetectors.deadI18nKeys.i18nFiles — array of absolute paths
 *   customDetectors.deadI18nKeys.usagePattern — legacy, unused (kept for back-compat)
 *   customDetectors.deadI18nKeys.dynamicPrefixMinGroupSize — min keys in prefix group to consider
 *     dynamic-prefix candidate (default 3). Groups with ≥N members whose prefix is referenced
 *     via t('prefix_' + x) / t(`prefix_${x}`) in JS are protected as a whole.
 *   customDetectors.deadI18nKeys.protectedPrefixes — explicit whitelist of prefix tokens
 *     (without trailing underscore). All keys matching these prefixes are protected
 *     regardless of runtime detection.
 *   customDetectors.deadI18nKeys.scanDataI18nAttribute — also count `data-i18n="KEY"`
 *     attribute as usage (for HTML-rendered public pages). Default true.
 *
 * For each key defined in the first i18n file (treated as the canonical key set):
 *   Phase 1: detect dynamic-prefix protection (whole-group safety) — F392 canonical.
 *   Phase 2: grep scan root for exact usage; if not protected and 0 hits -> key is dead.
 *
 * Reported as ONE finding per dead key, pointing to the file:line where the key lives
 * in the canonical i18n file.
 */

const KEY_DEFINITION_REGEX = /^\s*(['"]?)([a-zA-Z_][a-zA-Z0-9_.-]{1,120})\1\s*:\s*['"`]/;
const PREFIX_EXTRACT_REGEX = /^([a-z0-9]{2,})_/i;
const REGEX_META = /[.*+?^${}()|[\]\\]/g;

function parseKeysWithLines(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split('\n');
  const keys = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(KEY_DEFINITION_REGEX);
    if (m) {
      const key = m[2];
      if (!keys.has(key)) keys.set(key, i + 1);
    }
  }
  return keys;
}

function escapeRegex(s) {
  return s.replace(REGEX_META, '\\$&');
}

function grepAny(root, pattern, excludeGlobs, extraArgs = []) {
  const args = ['--count-matches', '--max-count', '1', '--quiet'];
  for (const g of excludeGlobs || []) args.push('--glob', `!${g}`);
  for (const a of extraArgs) args.push(a);
  args.push('-e', pattern, root);
  try {
    const res = spawnSync('rg', args, { timeout: 10000, encoding: 'utf8' });
    if (res.error || res.signal) return false;
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * F392: detect dynamic-prefix usage and return set of keys whose prefix is accessed
 * via `t('prefix_' + x)` / `t(\`prefix_${x}\`)` in JS files. If ANY such access exists
 * for a given prefix, ALL keys belonging to that prefix become protected.
 *
 * Also applies explicit whitelist from cfg.customDetectors.deadI18nKeys.protectedPrefixes.
 */
function scanDynamicPrefixes(root, keys, dCfg, combinedExcludes) {
  const minGroupSize = Number.isFinite(dCfg?.dynamicPrefixMinGroupSize)
    ? dCfg.dynamicPrefixMinGroupSize
    : 3;
  const explicitPrefixes = Array.isArray(dCfg?.protectedPrefixes) ? dCfg.protectedPrefixes : [];

  const prefixMap = new Map();
  for (const key of keys.keys()) {
    const m = key.match(PREFIX_EXTRACT_REGEX);
    if (!m) continue;
    const p = m[1];
    if (!prefixMap.has(p)) prefixMap.set(p, new Set());
    prefixMap.get(p).add(key);
  }

  const protectedKeys = new Set();

  for (const raw of explicitPrefixes) {
    const p = String(raw).replace(/_+$/, '');
    if (prefixMap.has(p)) {
      for (const k of prefixMap.get(p)) protectedKeys.add(k);
    }
  }

  const candidates = [];
  for (const [p, set] of prefixMap.entries()) {
    if (set.size >= minGroupSize) candidates.push(p);
  }

  for (const p of candidates) {
    const pe = escapeRegex(p);
    const pattern = `t\\((?:['"]${pe}_['"]\\s*\\+|\`${pe}_\\$\\{)`;
    const found = grepAny(root, pattern, combinedExcludes, ['--type', 'js']);
    if (found) {
      for (const k of prefixMap.get(p)) protectedKeys.add(k);
    }
  }

  return { protectedKeys, prefixGroupsScanned: candidates.length };
}

export async function runDeadI18nKeys(cfg) {
  const dCfg = cfg.customDetectors?.deadI18nKeys;
  if (!dCfg?.enabled) return { findings: [], meta: { skipped: 'disabled' } };
  const files = dCfg.i18nFiles || [];
  if (!files.length) return { findings: [], meta: { skipped: 'no i18nFiles configured' } };
  const canonicalFile = files.find((f) => fs.existsSync(f));
  if (!canonicalFile) return { findings: [], meta: { skipped: 'no i18n file exists on disk' } };

  const keys = parseKeysWithLines(canonicalFile);
  if (keys.size === 0) return { findings: [], meta: { skipped: 'no keys extracted from i18n file' } };

  const root = cfg.scan.rootPath;
  const excludes = cfg.scan.excludeGlobs || [];
  const i18nExcludes = files
    .map((f) => path.relative(root, f))
    .filter((r) => r && !r.startsWith('..'))
    .map((r) => `**/${r}`);
  const combinedExcludes = [...excludes, ...i18nExcludes];

  const { protectedKeys, prefixGroupsScanned } = scanDynamicPrefixes(
    root,
    keys,
    dCfg,
    combinedExcludes
  );

  const scanDataI18n = dCfg.scanDataI18nAttribute !== false;
  const findings = [];
  const canonicalRel = path.relative(root, canonicalFile) || canonicalFile;
  let checked = 0;
  let dead = 0;
  let protectedSkipped = 0;

  for (const [key, line] of keys.entries()) {
    checked++;
    if (protectedKeys.has(key)) {
      protectedSkipped++;
      continue;
    }
    const k = escapeRegex(key);
    const pattern = scanDataI18n
      ? `(?:t\\(['"]${k}['"]|data-i18n="${k}")`
      : `t\\(['"]${k}['"]`;
    const found = grepAny(root, pattern, combinedExcludes);
    if (!found) {
      dead++;
      findings.push({
        tool: 'dead-i18n-keys',
        rule_id: 'dead-i18n-key',
        severity: 'warning',
        category: 'dead_code',
        file: canonicalRel,
        line,
        message: `i18n key '${key}' is defined but never used via t('...') or data-i18n="..."`,
      });
    }
  }

  return {
    findings,
    meta: {
      canonicalFile: canonicalRel,
      checked,
      dead,
      protectedByPrefix: protectedSkipped,
      prefixGroupsScanned,
    },
  };
}
